<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use Doctrine\DBAL\ParameterType;
use Doctrine\DBAL\Platforms\SQLitePlatform;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Private F3-T4d1 Revision reservation, source capture and lease boundary. */
final class PublicationRevisionBuildService
{
    public const STATE_BUILDING = 'BUILDING';
    public const STATE_FAILED = 'FAILED';
    public const STATE_VALIDATED = 'VALIDATED';
    public const STATE_SEALED = 'SEALED';
    public const STATE_PUBLISHED = 'PUBLISHED';
    public const STATE_WITHDRAWN = 'WITHDRAWN';
    public const REPRESENTATION_PROFILE = 'yenda-iiif-publication-v1';
    public const LEASE_DURATION_MS = 14_400_000; // four hours; heartbeat remains mandatory at build boundaries

    private const UUID_RETRIES = 4;
    private const HEARTBEAT_INTERVAL_SECONDS = 60.0;
    private const FAILURE_REASONS = [
        'SOURCE_SNAPSHOT_FAILED',
        'MEDIA_ACQUISITION_FAILED',
        'SOURCE_CHANGED_DURING_BUILD',
        'MEDIA_CHANGED_DURING_BUILD',
        'BUILD_LEASE_EXPIRED',
        'BUILD_LEASE_LOST',
        'PROFILE_UNAVAILABLE',
        'STORAGE_UNAVAILABLE',
        'MATERIALIZATION_FAILED',
        'ARTIFACT_VALIDATION_FAILED',
        'INTEGRITY_FAILED',
        'CANDIDATE_COMMIT_FAILED',
        'BUILD_CANCELLED',
    ];

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationRevisionRegistrySchema $schema,
        private readonly PublicationDraftStore $draftStore,
        private readonly PublicationDraftAuthorization $authorization,
        private readonly PublicationDraftValidator $validator,
        private readonly PublicationRevisionSourceSnapshotReader $source,
        private readonly PublicationMediaFingerprintReader $media,
        private readonly PublicationRevisionUuidGenerator $uuidGenerator,
        private readonly PublicationRevisionClock $clock,
        private readonly PublicationArtifactRegistrySchema $artifactSchema,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $artifactsEnabled,
    ) {
    }

    public function isEnabled(): bool { return $this->enabled; }

    /**
     * The returned source model/lease token are private in-process build data,
     * not an HTTP representation. T4d2 will consume this exact handle.
     *
     * @return array<string,mixed>
     */
    public function startBuild(int $projectId, string $publicationUuid, int $expectedDraftVersion, int $actorUserId, ?callable $progress = null): array
    {
        $this->assertAvailable();
        if ($projectId < 1 || $expectedDraftVersion < 1) {
            throw PublicationRevisionException::conflict('publication_revision_input_invalid');
        }
        $initial = $this->draftStore->publication($publicationUuid, $actorUserId, true);
        if ((int) ($initial['local_project_id'] ?? 0) !== $projectId) {
            throw PublicationRevisionException::forbidden();
        }
        if ((int) $initial['draft_version'] !== $expectedDraftVersion) {
            throw PublicationRevisionException::conflict('publication_revision_draft_version_conflict');
        }
        $review = $this->validator->validateDraft($publicationUuid, $actorUserId);
        if ((int) $review['draftVersion'] !== $expectedDraftVersion) {
            throw PublicationRevisionException::conflict('publication_revision_draft_version_conflict');
        }
        if (!($review['readyForCandidate'] ?? false)
            || !($review['sourceIsMutable'] ?? false)
            || !($review['requiresT4dRevalidation'] ?? false)) {
            throw PublicationRevisionException::notReady(is_array($review['issues'] ?? null) ? $review['issues'] : []);
        }

        [$revisionUuid, $leaseToken] = $this->reserve($projectId, $publicationUuid, $expectedDraftVersion, $actorUserId);
        $this->report($progress, 'source', 0, 1, ['revisionUuid' => $revisionUuid]);
        try {
            $capture = $this->source->capture($projectId, $publicationUuid, $actorUserId, $expectedDraftVersion);
        } catch (\Throwable $exception) {
            $reason = $exception instanceof PublicationDraftException && $exception->reasonCode === 'publication_draft_version_conflict'
                ? 'SOURCE_CHANGED_DURING_BUILD' : 'SOURCE_SNAPSHOT_FAILED';
            $this->fail($revisionUuid, $leaseToken, $reason, $actorUserId);
            throw PublicationRevisionException::failed($reason, $revisionUuid);
        }
        $this->report($progress, 'source', 1, 1, ['revisionUuid' => $revisionUuid]);

        $mediaEvidence = [];
        $mediaTotal = count($capture['mediaSources']);
        $lastMediaHeartbeat = microtime(true);
        try {
            foreach ($capture['mediaSources'] as $index => $mediaSource) {
                if ($index > 0 && $index % 25 === 0) {
                    $this->renewLease($revisionUuid, $leaseToken, $actorUserId);
                }
                $mediaEvidence[] = $this->media->fingerprint($mediaSource, function () use ($revisionUuid, $leaseToken, $actorUserId, &$lastMediaHeartbeat): void {
                    $this->renewLeaseIfDue($revisionUuid, $leaseToken, $actorUserId, $lastMediaHeartbeat);
                });
                $this->report($progress, 'media-check', $index + 1, $mediaTotal, ['revisionUuid' => $revisionUuid]);
            }
        } catch (\Throwable) {
            $this->fail($revisionUuid, $leaseToken, 'MEDIA_ACQUISITION_FAILED', $actorUserId);
            throw PublicationRevisionException::failed('MEDIA_ACQUISITION_FAILED', $revisionUuid);
        }
        $mediaFingerprint = $this->media->aggregateDigest($mediaEvidence);
        $this->persistFingerprints($revisionUuid, $leaseToken, $actorUserId, (string) $capture['fingerprint'], $mediaFingerprint, $mediaEvidence);

        // With no artifact work in T4d1, this closes the initial optimistic
        // window. T4d2 must run the same verification after materialization.
        $this->verifyCurrentSource($revisionUuid, $leaseToken, $actorUserId, $mediaEvidence, $progress);

        return [
            'revision' => $this->getRevision($revisionUuid),
            'leaseToken' => $leaseToken,
            'sourceModel' => $capture['model'],
            'sourceFingerprint' => $capture['fingerprint'],
            'mediaFingerprint' => $mediaFingerprint,
            'mediaEvidence' => $mediaEvidence,
            // Private in-process acquisition inputs. They never enter HTTP,
            // integrity metadata, logs or durable operational rows.
            'mediaSources' => $capture['mediaSources'],
            'performance' => [
                'counts' => $capture['counts'],
                'queryCount' => $capture['queryCount'],
                'incrementalMemory' => $capture['incrementalMemory'],
                'mediaPassesPerView' => 4,
            ],
        ];
    }

    /** Required T4d2 end gate; mismatch terminally fails this UUID. */
    public function verifyCurrentSource(
        string $revisionUuid,
        string $leaseToken,
        int $actorUserId,
        ?array $capturedMedia = null,
        ?callable $progress = null,
    ): void {
        $row = $this->lockedRevision($revisionUuid, $leaseToken, false);
        try {
            $current = $this->source->capture(
                (int) $row['local_project_id'],
                $this->uuid($row['publication_uuid']),
                $actorUserId,
                (int) $row['source_draft_version'],
            );
        } catch (\Throwable) {
            $this->fail($revisionUuid, $leaseToken, 'SOURCE_CHANGED_DURING_BUILD', $actorUserId);
            throw PublicationRevisionException::failed('SOURCE_CHANGED_DURING_BUILD', $revisionUuid);
        }
        $expectedSource = $this->hex($row['source_fingerprint']);
        if ($expectedSource === null || !hash_equals($expectedSource, (string) $current['fingerprint'])) {
            $this->fail($revisionUuid, $leaseToken, 'SOURCE_CHANGED_DURING_BUILD', $actorUserId);
            throw PublicationRevisionException::failed('SOURCE_CHANGED_DURING_BUILD', $revisionUuid);
        }
        $expectedMedia = $capturedMedia ?? $this->mediaEvidence((int) $row['id']);
        $currentMedia = [];
        $mediaTotal = count($current['mediaSources']);
        $lastMediaHeartbeat = microtime(true);
        try {
            foreach ($current['mediaSources'] as $index => $source) {
                if ($index > 0 && $index % 25 === 0) {
                    $this->renewLease($revisionUuid, $leaseToken, $actorUserId);
                }
                $currentMedia[] = $this->media->fingerprint($source, function () use ($revisionUuid, $leaseToken, $actorUserId, &$lastMediaHeartbeat): void {
                    $this->renewLeaseIfDue($revisionUuid, $leaseToken, $actorUserId, $lastMediaHeartbeat);
                });
                $this->report($progress, 'source-verification', $index + 1, $mediaTotal, ['revisionUuid' => $revisionUuid]);
            }
        } catch (\Throwable) {
            $this->fail($revisionUuid, $leaseToken, 'MEDIA_CHANGED_DURING_BUILD', $actorUserId);
            throw PublicationRevisionException::failed('MEDIA_CHANGED_DURING_BUILD', $revisionUuid);
        }
        if (!hash_equals($this->media->aggregateDigest($expectedMedia), $this->media->aggregateDigest($currentMedia))) {
            $this->fail($revisionUuid, $leaseToken, 'MEDIA_CHANGED_DURING_BUILD', $actorUserId);
            throw PublicationRevisionException::failed('MEDIA_CHANGED_DURING_BUILD', $revisionUuid);
        }
        $this->renewLease($revisionUuid, $leaseToken, $actorUserId, 'SOURCE_REVALIDATED');
    }

    /** @return array<string,mixed> */
    public function getRevision(string $revisionUuid): array
    {
        $row = $this->revisionRow($revisionUuid, false);
        return [
            'revisionUuid' => $revisionUuid,
            'publicationUuid' => $this->uuid($row['publication_uuid']),
            'projectUuid' => $this->uuid($row['project_uuid']),
            'sourceDraftVersion' => (int) $row['source_draft_version'],
            'sourceSnapshotProfile' => (string) $row['source_snapshot_profile'],
            'representationProfile' => (string) $row['representation_profile'],
            'state' => (string) $row['lifecycle_state'],
            'createdAt' => (int) $row['created_at'],
            'createdByUserId' => is_numeric($row['created_by_user_id'] ?? null) ? (int) $row['created_by_user_id'] : null,
            'leaseExpiresAt' => is_numeric($row['lease_expires_at'] ?? null) ? (int) $row['lease_expires_at'] : null,
            'sourceFingerprint' => $this->hex($row['source_fingerprint']),
            'mediaFingerprint' => $this->hex($row['media_fingerprint']),
            'failureReason' => $row['failure_reason'] === null ? null : (string) $row['failure_reason'],
        ];
    }

    /** Reconcile at most the supplied bounded batch; never creates a UUID. */
    public function reconcileExpired(int $limit = 1000): int
    {
        $this->assertAvailable();
        // Once artifact materialization is enabled, the T4d2 reconciler must
        // inspect a possible atomically promoted candidate before any FAILED
        // decision. The T4d1-only fallback remains unchanged while gate-off.
        if ($this->artifactsEnabled) { return 0; }
        $limit = max(1, min(1000, $limit));
        $rows = $this->connection->fetchAllAssociative(
            'SELECT revision_uuid FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE lifecycle_state = :state AND lease_expires_at < :now ORDER BY lease_expires_at, id LIMIT '.$limit,
            ['state' => self::STATE_BUILDING, 'now' => $this->clock->now()],
        );
        $count = 0;
        foreach ($rows as $row) {
            $revisionUuid = $this->uuid($row['revision_uuid']);
            if ($this->failExpired($revisionUuid)) { ++$count; }
        }
        return $count;
    }

    public function heartbeat(string $revisionUuid, string $leaseToken, int $actorUserId): void
    {
        $this->renewLease($revisionUuid, $leaseToken, $actorUserId, 'MATERIALIZATION_HEARTBEAT');
    }

    public function failMaterialization(string $revisionUuid, string $leaseToken, string $reason, ?int $actorUserId): void
    {
        $this->fail($revisionUuid, $leaseToken, $reason, $actorUserId);
    }

    /** @param null|callable(string,int,int,array<string,mixed>):void $progress */
    private function report(?callable $progress, string $phase, int $completed, int $total, array $context = []): void
    {
        if ($progress !== null) { $progress($phase, $completed, max(1, $total), $context); }
    }

    /** @param array{revisionDigest:string,artifactCount:int,mediaCount:int,validatedAt:int} $evidence */
    public function commitValidated(string $revisionUuid, string $leaseToken, int $actorUserId, array $evidence): void
    {
        $this->artifactSchema->assertCompatible();
        $this->connection->beginTransaction();
        try {
            $row = $this->lockedRevision($revisionUuid, $leaseToken, true);
            $this->insertIntegrityRow((int) $row['id'], $evidence);
            $this->connection->update(PublicationRevisionRegistrySchema::REVISION, [
                'lifecycle_state' => self::STATE_VALIDATED,
                'lease_owner_hash' => null,
                'lease_expires_at' => null,
            ], ['id' => (int) $row['id']]);
            $this->audit((int) $row['id'], $actorUserId, 'CANDIDATE_VALIDATED', self::STATE_BUILDING, self::STATE_VALIDATED, null);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    /** Recovery is allowed only after T4d2 has fully verified the candidate. */
    public function recoverValidated(string $revisionUuid, array $evidence): bool
    {
        $this->artifactSchema->assertCompatible();
        $this->connection->beginTransaction();
        try {
            $row = $this->revisionRow($revisionUuid, true);
            if ((string) $row['lifecycle_state'] === self::STATE_VALIDATED) {
                $this->connection->commit();
                return true;
            }
            if ((string) $row['lifecycle_state'] !== self::STATE_BUILDING) {
                $this->connection->commit();
                return false;
            }
            $this->insertIntegrityRow((int) $row['id'], $evidence);
            $this->connection->update(PublicationRevisionRegistrySchema::REVISION, [
                'lifecycle_state' => self::STATE_VALIDATED, 'lease_owner_hash' => null, 'lease_expires_at' => null,
            ], ['id' => (int) $row['id']]);
            $this->audit((int) $row['id'], null, 'CANDIDATE_RECOVERED', self::STATE_BUILDING, self::STATE_VALIDATED, null);
            $this->connection->commit();
            return true;
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    /** @return list<array{revisionUuid:string,leaseExpiresAt:int}> */
    public function buildingAttempts(int $limit = 1000): array
    {
        $limit = max(1, min(1000, $limit));
        return array_map(fn (array $row): array => ['revisionUuid' => $this->uuid($row['revision_uuid']), 'leaseExpiresAt' => (int) ($row['lease_expires_at'] ?? 0)], $this->connection->fetchAllAssociative(
            'SELECT revision_uuid, lease_expires_at FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE lifecycle_state = :state ORDER BY id LIMIT '.$limit,
            ['state' => self::STATE_BUILDING],
        ));
    }

    public function failExpiredReconciled(string $revisionUuid, string $reason = 'BUILD_LEASE_EXPIRED'): bool
    {
        $this->connection->beginTransaction();
        try {
            $row = $this->revisionRow($revisionUuid, true);
            if ((string) $row['lifecycle_state'] !== self::STATE_BUILDING || (int) ($row['lease_expires_at'] ?? 0) >= $this->clock->now()) {
                $this->connection->commit(); return false;
            }
            $this->failRow((int) $row['id'], in_array($reason, self::FAILURE_REASONS, true) ? $reason : 'PROFILE_UNAVAILABLE', null);
            $this->connection->commit(); return true;
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function assertAvailable(): void
    {
        if (!$this->enabled) { throw PublicationRevisionException::disabled(); }
        $this->draftStore->assertAvailable();
        $this->schema->assertCompatible();
    }

    private function renewLeaseIfDue(string $revisionUuid, string $leaseToken, int $actorUserId, float &$lastHeartbeat): void
    {
        $now = microtime(true);
        if (($now - $lastHeartbeat) < self::HEARTBEAT_INTERVAL_SECONDS) { return; }
        $this->renewLease($revisionUuid, $leaseToken, $actorUserId, 'MEDIA_HEARTBEAT');
        $lastHeartbeat = $now;
    }

    /** @return array{string,string} */
    private function reserve(int $projectId, string $publicationUuid, int $draftVersion, int $actorUserId): array
    {
        $this->connection->beginTransaction();
        try {
            $publication = $this->draftStore->load($publicationUuid, true);
            $this->authorization->assertCanEdit($projectId, $actorUserId);
            if ((int) $publication['local_project_id'] !== $projectId
                || (int) $publication['draft_version'] !== $draftVersion
                || (string) $publication['lifecycle_state'] !== 'ACTIVE'
                || (string) $publication['project_lifecycle_state'] !== ProjectIdentityRegistry::STATE_ACTIVE) {
                throw PublicationRevisionException::conflict('publication_revision_source_changed');
            }
            $currentReview = $this->validator->validateDraft($publicationUuid, $actorUserId);
            if ((int) $currentReview['draftVersion'] !== $draftVersion || !($currentReview['readyForCandidate'] ?? false)) {
                throw PublicationRevisionException::notReady(is_array($currentReview['issues'] ?? null) ? $currentReview['issues'] : []);
            }
            $activeSql = 'SELECT id, revision_uuid, lease_expires_at FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE publication_id = :publication AND lifecycle_state = :state ORDER BY id';
            if (!$this->connection->getDatabasePlatform() instanceof SQLitePlatform) { $activeSql .= ' FOR UPDATE'; }
            foreach ($this->connection->fetchAllAssociative($activeSql, ['publication' => (int) $publication['id'], 'state' => self::STATE_BUILDING]) as $active) {
                if ((int) ($active['lease_expires_at'] ?? 0) < $this->clock->now()) {
                    $this->failRow((int) $active['id'], 'BUILD_LEASE_EXPIRED', null);
                    continue;
                }
                throw PublicationRevisionException::conflict('publication_revision_build_already_active');
            }
            $leaseToken = bin2hex(random_bytes(32));
            $revisionUuid = null;
            for ($attempt = 0; $attempt < self::UUID_RETRIES; ++$attempt) {
                $candidate = strtolower($this->uuidGenerator->generate());
                if (!Uuid::isValid($candidate) || Uuid::fromString($candidate)->getVersion() !== 4 || Uuid::fromString($candidate)->toString() !== $candidate) {
                    throw new \LogicException('Revision UUID generator returned a non-canonical UUID v4.');
                }
                try {
                    $this->connection->insert(PublicationRevisionRegistrySchema::REVISION, [
                        'schema_version' => PublicationRevisionRegistrySchema::VERSION,
                        'revision_uuid' => Uuid::fromString($candidate)->getBytes(),
                        'publication_id' => (int) $publication['id'],
                        'project_uuid' => $this->binary($publication['project_uuid']),
                        'source_draft_version' => $draftVersion,
                        'source_snapshot_profile' => PublicationSourceFingerprint::PROFILE,
                        'representation_profile' => self::REPRESENTATION_PROFILE,
                        'lifecycle_state' => self::STATE_BUILDING,
                        'created_at' => $this->clock->now(),
                        'created_by_user_id' => $actorUserId,
                        'lease_owner_hash' => hash('sha256', $leaseToken, true),
                        'lease_expires_at' => $this->clock->now() + self::LEASE_DURATION_MS,
                        'source_fingerprint' => null,
                        'media_fingerprint' => null,
                        'failure_reason' => null,
                        'failed_at' => null,
                    ], ['revision_uuid' => ParameterType::BINARY, 'project_uuid' => ParameterType::BINARY, 'lease_owner_hash' => ParameterType::BINARY]);
                    $revisionUuid = $candidate;
                    break;
                } catch (UniqueConstraintViolationException) {
                }
            }
            if ($revisionUuid === null) { throw new \RuntimeException('Unable to allocate a unique Revision UUID after bounded retries.'); }
            $revisionId = (int) $this->connection->lastInsertId();
            $this->audit($revisionId, $actorUserId, 'BUILD_RESERVED', null, self::STATE_BUILDING, null);
            $this->connection->commit();
            return [$revisionUuid, $leaseToken];
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function persistFingerprints(string $uuid, string $token, int $actor, string $sourceDigest, string $mediaDigest, array $mediaEvidence): void
    {
        $this->connection->beginTransaction();
        try {
            $row = $this->lockedRevision($uuid, $token, true);
            $this->connection->delete(PublicationRevisionRegistrySchema::MEDIA, ['revision_id' => (int) $row['id']]);
            foreach ($mediaEvidence as $item) {
                $this->connection->insert(PublicationRevisionRegistrySchema::MEDIA, [
                    'revision_id' => (int) $row['id'],
                    'view_uuid' => Uuid::fromString((string) $item['viewUuid'])->getBytes(),
                    'sha256' => hex2bin((string) $item['sha256']),
                    'byte_length' => (int) $item['byteLength'],
                    'media_type' => (string) $item['mediaType'],
                    'pixel_width' => (int) $item['width'],
                    'pixel_height' => (int) $item['height'],
                ], ['view_uuid' => ParameterType::BINARY, 'sha256' => ParameterType::BINARY]);
            }
            $this->connection->update(PublicationRevisionRegistrySchema::REVISION, [
                'source_fingerprint' => hex2bin($sourceDigest),
                'media_fingerprint' => hex2bin($mediaDigest),
                'lease_expires_at' => $this->clock->now() + self::LEASE_DURATION_MS,
            ], ['id' => (int) $row['id']], ['source_fingerprint' => ParameterType::BINARY, 'media_fingerprint' => ParameterType::BINARY]);
            $this->audit((int) $row['id'], $actor, 'SOURCE_CAPTURED', self::STATE_BUILDING, self::STATE_BUILDING, null);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function renewLease(string $uuid, string $token, int $actor, string $action = 'LEASE_RENEWED'): void
    {
        $this->connection->beginTransaction();
        try {
            $row = $this->lockedRevision($uuid, $token, true);
            $this->connection->update(PublicationRevisionRegistrySchema::REVISION, ['lease_expires_at' => $this->clock->now() + self::LEASE_DURATION_MS], ['id' => (int) $row['id']]);
            $this->audit((int) $row['id'], $actor, $action, self::STATE_BUILDING, self::STATE_BUILDING, null);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function fail(string $uuid, string $token, string $reason, ?int $actor): void
    {
        if (!in_array($reason, self::FAILURE_REASONS, true)) { $reason = 'PROFILE_UNAVAILABLE'; }
        $this->connection->beginTransaction();
        try {
            $row = $this->lockedRevision($uuid, $token, true, true);
            if ((string) $row['lifecycle_state'] === self::STATE_BUILDING) { $this->failRow((int) $row['id'], $reason, $actor); }
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function failExpired(string $uuid): bool
    {
        $this->connection->beginTransaction();
        try {
            $row = $this->revisionRow($uuid, true);
            if ((string) $row['lifecycle_state'] !== self::STATE_BUILDING || (int) $row['lease_expires_at'] >= $this->clock->now()) {
                $this->connection->commit();
                return false;
            }
            $this->failRow((int) $row['id'], 'BUILD_LEASE_EXPIRED', null);
            $this->connection->commit();
            return true;
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function failRow(int $revisionId, string $reason, ?int $actor): void
    {
        $this->connection->update(PublicationRevisionRegistrySchema::REVISION, [
            'lifecycle_state' => self::STATE_FAILED,
            'lease_owner_hash' => null,
            'lease_expires_at' => null,
            'failure_reason' => $reason,
            'failed_at' => $this->clock->now(),
        ], ['id' => $revisionId]);
        $this->audit($revisionId, $actor, 'BUILD_FAILED', self::STATE_BUILDING, self::STATE_FAILED, $reason);
    }

    private function lockedRevision(string $uuid, string $token, bool $forUpdate, bool $allowExpired = false): array
    {
        $row = $this->revisionRow($uuid, $forUpdate);
        if ((string) $row['lifecycle_state'] !== self::STATE_BUILDING) { throw PublicationRevisionException::conflict('publication_revision_not_building'); }
        $stored = $this->binary($row['lease_owner_hash']);
        if (strlen($token) !== 64 || !ctype_xdigit($token) || !hash_equals($stored, hash('sha256', strtolower($token), true))) {
            throw PublicationRevisionException::conflict('publication_revision_lease_lost');
        }
        if (!$allowExpired && (int) ($row['lease_expires_at'] ?? 0) < $this->clock->now()) {
            throw PublicationRevisionException::conflict('publication_revision_lease_expired');
        }
        return $row;
    }

    private function revisionRow(string $uuid, bool $forUpdate): array
    {
        if ($uuid !== strtolower($uuid) || !Uuid::isValid($uuid) || Uuid::fromString($uuid)->getVersion() !== 4) { throw PublicationRevisionException::conflict('publication_revision_not_found'); }
        $sql = 'SELECT r.*, p.publication_uuid, i.local_project_id FROM '.PublicationRevisionRegistrySchema::REVISION.' r INNER JOIN '.PublicationDraftRegistrySchema::PUBLICATION.' p ON p.id = r.publication_id INNER JOIN '.ProjectIdentityRegistrySchema::TABLE.' i ON i.id = p.project_identity_id WHERE r.revision_uuid = :uuid';
        if ($forUpdate && !$this->connection->getDatabasePlatform() instanceof SQLitePlatform) { $sql .= ' FOR UPDATE'; }
        $rows = $this->connection->fetchAllAssociative($sql, ['uuid' => Uuid::fromString($uuid)->getBytes()], ['uuid' => ParameterType::BINARY]);
        if (count($rows) !== 1) { throw PublicationRevisionException::conflict('publication_revision_not_found'); }
        return $rows[0];
    }

    /** @return list<array<string,mixed>> */
    private function mediaEvidence(int $revisionId): array
    {
        return array_map(fn (array $row): array => [
            'viewUuid' => $this->uuid($row['view_uuid']),
            'sha256' => bin2hex($this->binary($row['sha256'])),
            'byteLength' => (int) $row['byte_length'],
            'mediaType' => (string) $row['media_type'],
            'width' => (int) $row['pixel_width'],
            'height' => (int) $row['pixel_height'],
        ], $this->connection->fetchAllAssociative('SELECT * FROM '.PublicationRevisionRegistrySchema::MEDIA.' WHERE revision_id = :revision ORDER BY view_uuid, id', ['revision' => $revisionId]));
    }

    private function audit(int $id, ?int $actor, string $action, ?string $before, string $after, ?string $reason): void
    {
        $this->connection->insert(PublicationRevisionRegistrySchema::AUDIT, ['revision_id' => $id, 'occurred_at' => $this->clock->now(), 'actor_user_id' => $actor, 'action_code' => $action, 'state_before' => $before, 'state_after' => $after, 'reason_code' => $reason]);
    }

    /** @param array{revisionDigest:string,artifactCount:int,mediaCount:int,validatedAt:int} $evidence */
    private function insertIntegrityRow(int $revisionId, array $evidence): void
    {
        $digest = strtolower((string) ($evidence['revisionDigest'] ?? ''));
        if (preg_match('/\A[0-9a-f]{64}\z/D', $digest) !== 1 || (int) ($evidence['artifactCount'] ?? 0) < 1 || (int) ($evidence['mediaCount'] ?? -1) < 0 || (int) ($evidence['validatedAt'] ?? 0) < 1) {
            throw new \InvalidArgumentException('Invalid Publication candidate integrity evidence.');
        }
        $existing = $this->connection->fetchAssociative('SELECT revision_digest, artifact_count, media_count, validated_at FROM '.PublicationArtifactRegistrySchema::TABLE.' WHERE revision_id = :revision', ['revision' => $revisionId]);
        if (is_array($existing)) {
            $stored = $this->binary($existing['revision_digest']);
            if (strlen($stored) !== 32 || !hash_equals(bin2hex($stored), $digest)
                || (int) $existing['artifact_count'] !== (int) $evidence['artifactCount']
                || (int) $existing['media_count'] !== (int) $evidence['mediaCount']
                || (int) $existing['validated_at'] !== (int) $evidence['validatedAt']) {
                throw new \RuntimeException('Publication integrity registry conflict.');
            }
            return;
        }
        $this->connection->insert(PublicationArtifactRegistrySchema::TABLE, [
            'schema_version' => PublicationArtifactRegistrySchema::VERSION,
            'revision_id' => $revisionId,
            'integrity_profile' => PublicationRevisionIntegrity::PROFILE,
            'representation_profile' => PublicationDeterministicJson::PROFILE,
            'revision_digest' => hex2bin($digest),
            'artifact_count' => (int) $evidence['artifactCount'],
            'media_count' => (int) $evidence['mediaCount'],
            'validated_at' => (int) $evidence['validatedAt'],
        ], ['revision_digest' => ParameterType::BINARY]);
    }

    private function uuid(mixed $value): string { return strtolower(Uuid::fromBytes($this->binary($value))->toString()); }
    private function binary(mixed $value): string { if (is_resource($value)) { $value = stream_get_contents($value); } return is_string($value) ? $value : ''; }
    private function hex(mixed $value): ?string { $binary = $this->binary($value); return strlen($binary) === 32 ? bin2hex($binary) : null; }
}
