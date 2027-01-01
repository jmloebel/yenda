<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\SQLitePlatform;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Lock\LockFactory;

/** Deliberate, atomic VALIDATED -> SEALED transition and crash recovery. */
final class PublicationRevisionSealService
{
    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationRevisionAccessService $access,
        private readonly PublicationRevisionArtifactValidator $validator,
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationRevisionClock $clock,
        private readonly LockFactory $lockFactory,
    ) {}

    /**
     * @param null|callable(string,array<string,mixed>):void $failureInjector test-only crash injection
     * @return array<string,mixed>
     */
    public function seal(int $projectId, string $publicationUuid, string $revisionUuid, string $expectedDigest, int $actorUserId, ?callable $failureInjector = null): array
    {
        if (preg_match('/\A[0-9a-f]{64}\z/D', $expectedDigest) !== 1) {
            throw PublicationRevisionException::malformed('expected_revision_digest_invalid');
        }
        $lock = $this->lockFactory->createLock($this->lockName($revisionUuid), 300.0, false);
        if (!$lock->acquire()) { throw PublicationRevisionException::conflict('publication_revision_seal_in_progress'); }
        try {
            $context = $this->access->context($publicationUuid, $revisionUuid, $actorUserId, true);
            if ($context['projectId'] !== $projectId) { throw PublicationRevisionException::notFound(); }
            if (!hash_equals($context['revisionDigest'], $expectedDigest)) { throw PublicationRevisionException::conflict('publication_revision_digest_conflict'); }
            $this->checkpoint($failureInjector, 'before_seal_verification', []);
            if ($context['state'] === PublicationRevisionBuildService::STATE_SEALED) {
                $evidence = $this->validator->validate($context['root'], $revisionUuid, true);
                $this->assertEvidence($context['row'], $evidence);
                if (is_dir($this->storage->validatedPath($revisionUuid))) { throw PublicationRevisionException::unavailable(); }
                return $this->result($context, true);
            }
            if ($context['state'] !== PublicationRevisionBuildService::STATE_VALIDATED
                || is_dir($this->storage->sealedPath($revisionUuid))) {
                throw PublicationRevisionException::conflict('publication_revision_not_validated');
            }
            $evidence = $this->validator->validate($context['root'], $revisionUuid, true);
            $this->assertEvidence($context['row'], $evidence);
            $this->checkpoint($failureInjector, 'after_seal_verification_before_rename', []);
            $sealed = $this->storage->promoteToSealed($revisionUuid);
            $this->checkpoint($failureInjector, 'after_seal_rename_before_database', []);
            $sealedEvidence = $this->validator->validate($sealed, $revisionUuid, true);
            $this->assertEvidence($context['row'], $sealedEvidence);
            $this->checkpoint($failureInjector, 'before_sealed_database_commit', []);
            $this->transition((int) $context['row']['revision_id'], PublicationRevisionBuildService::STATE_VALIDATED, PublicationRevisionBuildService::STATE_SEALED, $actorUserId, 'REVISION_SEALED', null);
            $this->checkpoint($failureInjector, 'after_sealed_database_commit', []);
            $context['state'] = PublicationRevisionBuildService::STATE_SEALED;
            return $this->result($context, false);
        } catch (PublicationRevisionException $exception) {
            throw $exception;
        } catch (\Throwable) {
            throw PublicationRevisionException::unavailable();
        } finally {
            $lock->release();
        }
    }

    /** Deliberate user-facing publish action; sealing remains an internal step. */
    public function publish(int $projectId, string $publicationUuid, string $revisionUuid, string $expectedDigest, int $actorUserId): array
    {
        if (preg_match('/\A[0-9a-f]{64}\z/D', $expectedDigest) !== 1) {
            throw PublicationRevisionException::malformed('expected_revision_digest_invalid');
        }
        $context = $this->access->context($publicationUuid, $revisionUuid, $actorUserId, true);
        if ($context['projectId'] !== $projectId || !hash_equals($context['revisionDigest'], $expectedDigest)) {
            throw PublicationRevisionException::conflict('publication_revision_digest_conflict');
        }
        if ($context['state'] === PublicationRevisionBuildService::STATE_VALIDATED) {
            $this->seal($projectId, $publicationUuid, $revisionUuid, $expectedDigest, $actorUserId);
        }
        $lock = $this->lockFactory->createLock($this->lockName($revisionUuid), 300.0, false);
        if (!$lock->acquire()) { throw PublicationRevisionException::conflict('publication_revision_publish_in_progress'); }
        try {
            $context = $this->access->context($publicationUuid, $revisionUuid, $actorUserId, true);
            if ($context['projectId'] !== $projectId || !hash_equals($context['revisionDigest'], $expectedDigest)) {
                throw PublicationRevisionException::conflict('publication_revision_digest_conflict');
            }
            $this->assertEvidence($context['row'], $this->validator->validate($context['root'], $revisionUuid, true));
            if ($context['state'] === PublicationRevisionBuildService::STATE_PUBLISHED) {
                return $this->lifecycleResult($context, true);
            }
            if ($context['state'] !== PublicationRevisionBuildService::STATE_SEALED) {
                throw PublicationRevisionException::conflict('publication_revision_not_ready_to_publish');
            }
            $this->transition((int) $context['row']['revision_id'], PublicationRevisionBuildService::STATE_SEALED, PublicationRevisionBuildService::STATE_PUBLISHED, $actorUserId, 'REVISION_PUBLISHED', null);
            $context['state'] = PublicationRevisionBuildService::STATE_PUBLISHED;
            return $this->lifecycleResult($context, false);
        } finally { $lock->release(); }
    }

    /** @param string $reasonCategory one of the bounded public-safe categories */
    public function withdraw(int $projectId, string $publicationUuid, string $revisionUuid, string $expectedDigest, string $reasonCategory, int $actorUserId): array
    {
        if (preg_match('/\A[0-9a-f]{64}\z/D', $expectedDigest) !== 1) {
            throw PublicationRevisionException::malformed('expected_revision_digest_invalid');
        }
        $reasonCategory = strtoupper(trim($reasonCategory));
        if (!in_array($reasonCategory, ['EDITORIAL', 'LEGAL', 'PRIVACY', 'OTHER'], true)) {
            throw PublicationRevisionException::malformed('publication_withdrawal_category_invalid');
        }
        $lock = $this->lockFactory->createLock($this->lockName($revisionUuid), 300.0, false);
        if (!$lock->acquire()) { throw PublicationRevisionException::conflict('publication_revision_withdrawal_in_progress'); }
        try {
            $context = $this->access->context($publicationUuid, $revisionUuid, $actorUserId, true);
            if ($context['projectId'] !== $projectId || !hash_equals($context['revisionDigest'], $expectedDigest)) {
                throw PublicationRevisionException::conflict('publication_revision_digest_conflict');
            }
            $this->assertEvidence($context['row'], $this->validator->validate($context['root'], $revisionUuid, true));
            if ($context['state'] === PublicationRevisionBuildService::STATE_WITHDRAWN) {
                return $this->lifecycleResult($context, true);
            }
            if ($context['state'] !== PublicationRevisionBuildService::STATE_PUBLISHED) {
                throw PublicationRevisionException::conflict('publication_revision_not_published');
            }
            $this->transition((int) $context['row']['revision_id'], PublicationRevisionBuildService::STATE_PUBLISHED, PublicationRevisionBuildService::STATE_WITHDRAWN, $actorUserId, 'REVISION_WITHDRAWN', $reasonCategory);
            $context['state'] = PublicationRevisionBuildService::STATE_WITHDRAWN;
            return $this->lifecycleResult($context, false);
        } finally { $lock->release(); }
    }

    /**
     * Read-only by default. Applying a rename-before-DB repair requires the
     * operator command's separate confirmation.
     *
     * @return array{inspected:int,valid:int,recoverable:int,recovered:int,busy:int,invalid:int}
     */
    public function reconcile(int $limit = 100, bool $apply = false): array
    {
        $limit = max(1, min(1000, $limit));
        $rows = $this->connection->fetchAllAssociative(
            'SELECT r.id AS revision_id, r.revision_uuid, r.project_uuid, r.source_fingerprint, r.lifecycle_state, p.publication_uuid, integrity.revision_digest, integrity.artifact_count, integrity.media_count, integrity.validated_at '
            .'FROM '.PublicationRevisionRegistrySchema::REVISION.' r INNER JOIN '.PublicationDraftRegistrySchema::PUBLICATION.' p ON p.id = r.publication_id '
            .'INNER JOIN '.PublicationArtifactRegistrySchema::TABLE.' integrity ON integrity.revision_id = r.id '
            .'WHERE r.lifecycle_state IN (:validated, :sealed, :published, :withdrawn) ORDER BY r.id LIMIT '.$limit,
            ['validated' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed' => PublicationRevisionBuildService::STATE_SEALED, 'published' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN],
        );
        $result = ['inspected' => 0, 'valid' => 0, 'recoverable' => 0, 'recovered' => 0, 'busy' => 0, 'invalid' => 0];
        foreach ($rows as $row) {
            ++$result['inspected'];
            $uuid = null;
            $lock = null;
            try {
                $uuid = $this->uuidFromBinary($row['revision_uuid']);
                $lock = $this->lockFactory->createLock($this->lockName($uuid), 300.0, false);
                if (!$lock->acquire()) { ++$result['busy']; continue; }
                $validated = $this->storage->validatedPath($uuid); $sealed = $this->storage->sealedPath($uuid);
                $hasValidated = is_dir($validated) && !is_link($validated); $hasSealed = is_dir($sealed) && !is_link($sealed);
                if ((string) $row['lifecycle_state'] === PublicationRevisionBuildService::STATE_VALIDATED && $hasValidated && !$hasSealed) {
                    $this->assertEvidence($row, $this->validator->validate($validated, $uuid, true)); ++$result['valid']; continue;
                }
                if ((string) $row['lifecycle_state'] === PublicationRevisionBuildService::STATE_VALIDATED && !$hasValidated && $hasSealed) {
                    $this->assertEvidence($row, $this->validator->validate($sealed, $uuid, true)); ++$result['recoverable'];
                    if ($apply) { $this->transition((int) $row['revision_id'], PublicationRevisionBuildService::STATE_VALIDATED, PublicationRevisionBuildService::STATE_SEALED, null, 'REVISION_SEAL_RECOVERED', null); ++$result['recovered']; }
                    continue;
                }
                if (in_array((string) $row['lifecycle_state'], [PublicationRevisionBuildService::STATE_SEALED, PublicationRevisionBuildService::STATE_PUBLISHED, PublicationRevisionBuildService::STATE_WITHDRAWN], true) && !$hasValidated && $hasSealed) {
                    $this->assertEvidence($row, $this->validator->validate($sealed, $uuid, true)); ++$result['valid']; continue;
                }
                ++$result['invalid'];
            } catch (\Throwable) { ++$result['invalid']; }
            finally { if ($lock !== null && $lock->isAcquired()) { $lock->release(); } }
        }
        return $result;
    }

    private function transition(int $revisionId, string $expectedState, string $targetState, ?int $actorUserId, string $action, ?string $reason): void
    {
        $this->connection->beginTransaction();
        try {
            $sql = 'SELECT lifecycle_state FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE id = :id';
            if (!$this->connection->getDatabasePlatform() instanceof SQLitePlatform) { $sql .= ' FOR UPDATE'; }
            $state = $this->connection->fetchOne($sql, ['id' => $revisionId]);
            if ($state !== $expectedState) { throw PublicationRevisionException::conflict('publication_revision_state_conflict'); }
            if ($this->connection->update(PublicationRevisionRegistrySchema::REVISION, ['lifecycle_state' => $targetState], ['id' => $revisionId, 'lifecycle_state' => $expectedState]) !== 1) {
                throw PublicationRevisionException::conflict('publication_revision_state_conflict');
            }
            $this->connection->insert(PublicationRevisionRegistrySchema::AUDIT, [
                'revision_id' => $revisionId, 'occurred_at' => $this->clock->now(), 'actor_user_id' => $actorUserId,
                'action_code' => $action, 'state_before' => $expectedState, 'state_after' => $targetState, 'reason_code' => $reason,
            ]);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception;
        }
    }

    private function assertEvidence(array $row, array $evidence): void
    {
        $digest = bin2hex($this->binary($row['revision_digest']));
        if (!hash_equals($digest, (string) ($evidence['revisionDigest'] ?? ''))
            || !hash_equals($this->uuidFromBinary($row['revision_uuid']), (string) ($evidence['revisionUuid'] ?? ''))
            || !hash_equals($this->uuidFromBinary($row['publication_uuid']), (string) ($evidence['publicationUuid'] ?? ''))
            || !hash_equals($this->uuidFromBinary($row['project_uuid']), (string) ($evidence['projectUuid'] ?? ''))
            || !hash_equals(bin2hex($this->binary($row['source_fingerprint'])), (string) ($evidence['sourceFingerprint'] ?? ''))
            || (int) $row['artifact_count'] !== (int) ($evidence['artifactCount'] ?? -1)
            || (int) $row['media_count'] !== (int) ($evidence['mediaCount'] ?? -1)
            || (int) $row['validated_at'] !== (int) ($evidence['validatedAt'] ?? -1)) {
            throw new \RuntimeException('Revision integrity evidence and registry disagree.');
        }
    }

    /** @return array<string,mixed> */
    private function result(array $context, bool $alreadySealed): array
    {
        return [
            'publicationUuid' => $context['publicationUuid'], 'revisionUuid' => $context['revisionUuid'],
            'state' => PublicationRevisionBuildService::STATE_SEALED, 'revisionDigest' => $context['revisionDigest'],
            'alreadySealed' => $alreadySealed,
        ];
    }

    private function lifecycleResult(array $context, bool $alreadyInState): array
    {
        return [
            'publicationUuid' => $context['publicationUuid'], 'revisionUuid' => $context['revisionUuid'],
            'state' => $context['state'], 'revisionDigest' => $context['revisionDigest'],
            'alreadyInState' => $alreadyInState,
        ];
    }

    private function checkpoint(?callable $injector, string $stage, array $context): void { if ($injector !== null) { $injector($stage, $context); } }
    private function lockName(string $revisionUuid): string { return 'publication-revision-seal-'.hash('sha256', strtolower($revisionUuid)); }
    private function binary(mixed $value): string { if (is_resource($value)) { $value = stream_get_contents($value); } return is_string($value) ? $value : ''; }
    private function uuidFromBinary(mixed $value): string { $binary = $this->binary($value); if (strlen($binary) !== 16) { throw new \RuntimeException('Revision registry UUID is invalid.'); } return strtolower(Uuid::fromBytes($binary)->toString()); }
}
