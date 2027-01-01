<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Authenticated resolver for immutable VALIDATED/SEALED representations.
 * It authorizes registry lineage before opening any candidate or CAS path.
 */
final class PublicationRevisionAccessService
{
    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationArtifactRegistryReadiness $readiness,
        private readonly PublicationDraftAuthorization $authorization,
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationRevisionArtifactValidator $validator,
        private readonly PublicationMediaCas $cas,
        private readonly PublicationOrigin $origin,
        #[Autowire('%env(bool:YENDA_PUBLIC_IIIF_ENABLED)%')] private readonly bool $publicIiifEnabled,
    ) {}

    /** @return array{bytes:string,mediaType:string,state:string,revisionDigest:string} */
    public function json(string $publicationUuid, string $revisionUuid, ?int $actorUserId, string $relativePath, string $kind): array
    {
        $context = $this->context($publicationUuid, $revisionUuid, $actorUserId);
        $entry = $this->entry($context, $relativePath, $kind);
        if (($entry['mediaType'] ?? null) !== 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"') {
            throw PublicationRevisionException::notFound();
        }
        $file = $context['root'].DIRECTORY_SEPARATOR.str_replace('/', DIRECTORY_SEPARATOR, $relativePath);
        if (!is_file($file) || is_link($file) || ((@fileperms($file) & 0777) !== 0400)) {
            throw PublicationRevisionException::unavailable();
        }
        $bytes = @file_get_contents($file);
        if (!is_string($bytes)
            || strlen($bytes) !== (int) $entry['byteLength']
            || !hash_equals((string) $entry['sha256'], hash('sha256', $bytes))) {
            throw PublicationRevisionException::unavailable();
        }

        return ['bytes' => $bytes, 'mediaType' => (string) $entry['mediaType'], 'state' => $context['state'], 'revisionDigest' => $context['revisionDigest'], 'public' => $context['public']];
    }

    /** @return array{bytes:string,mediaType:string,state:string,revisionDigest:string,public:bool} */
    public function graph(string $publicationUuid, string $revisionUuid, ?int $actorUserId): array
    {
        $context = $this->context($publicationUuid, $revisionUuid, $actorUserId);
        $entry = $this->entry($context, 'graph.jsonld', 'research-graph');
        $expected = 'application/ld+json;profile="'.rtrim((string) $context['document']['publicationOrigin'], '/').'/profiles/yenda-research-graph/1"';
        if (($entry['mediaType'] ?? null) !== $expected) { throw PublicationRevisionException::notFound(); }
        $file = $context['root'].DIRECTORY_SEPARATOR.'graph.jsonld';
        if (!is_file($file) || is_link($file) || ((@fileperms($file) & 0777) !== 0400)) { throw PublicationRevisionException::unavailable(); }
        $bytes = @file_get_contents($file);
        if (!is_string($bytes) || strlen($bytes) !== (int) $entry['byteLength'] || !hash_equals((string) $entry['sha256'], hash('sha256', $bytes))) {
            throw PublicationRevisionException::unavailable();
        }
        return ['bytes' => $bytes, 'mediaType' => $expected, 'state' => $context['state'], 'revisionDigest' => $context['revisionDigest'], 'public' => $context['public']];
    }

    /** @return array{path:string,mediaType:string,byteLength:int,state:string,revisionDigest:string} */
    public function image(string $publicationUuid, string $revisionUuid, ?int $actorUserId, string $viewUuid): array
    {
        $viewUuid = $this->uuid($viewUuid);
        $context = $this->context($publicationUuid, $revisionUuid, $actorUserId);
        $entry = $this->entry($context, 'view/'.$viewUuid.'/image/full.jpg', 'image');
        if (($entry['mediaType'] ?? null) !== 'image/jpeg') {
            throw PublicationRevisionException::notFound();
        }
        try {
            $path = $this->storage->casPath((string) $entry['sha256']);
            $this->cas->verify($path, [
                'sha256' => (string) $entry['sha256'],
                'byteLength' => (int) $entry['byteLength'],
                'mediaType' => 'image/jpeg',
                'width' => (int) ($entry['width'] ?? 0),
                'height' => (int) ($entry['height'] ?? 0),
            ], true);
        } catch (\Throwable) {
            throw PublicationRevisionException::unavailable();
        }

        return ['path' => $path, 'mediaType' => 'image/jpeg', 'byteLength' => (int) $entry['byteLength'], 'state' => $context['state'], 'revisionDigest' => $context['revisionDigest'], 'public' => $context['public'], 'sha256' => (string) $entry['sha256']];
    }

    /** @return array<string,mixed> */
    public function summary(int $projectId, string $publicationUuid, string $revisionUuid, int $actorUserId): array
    {
        $context = $this->context($publicationUuid, $revisionUuid, $actorUserId);
        if ($context['projectId'] !== $projectId) {
            throw PublicationRevisionException::notFound();
        }
        try {
            $evidence = $this->validator->validate($context['root'], $context['revisionUuid'], true);
            $this->assertRegistryEvidence($context['row'], $evidence);
        } catch (PublicationRevisionException $exception) {
            throw $exception;
        } catch (\Throwable) {
            throw PublicationRevisionException::unavailable();
        }
        $kinds = [];
        $mediaBytes = 0;
        foreach ($context['artifacts'] as $entry) {
            $kind = (string) $entry['kind'];
            $kinds[$kind] = ($kinds[$kind] ?? 0) + 1;
            if ($kind === 'image') { $mediaBytes += (int) $entry['byteLength']; }
        }
        $selection = is_array($context['document']['selection'] ?? null) ? $context['document']['selection'] : [];
        $manifestId = null;
        foreach ($context['artifacts'] as $entry) {
            if (($entry['kind'] ?? null) !== 'manifest') { continue; }
            if (preg_match('#\Aobject/([0-9a-f-]{36})/manifest\.json\z#D', (string) ($entry['path'] ?? ''), $matches) === 1) {
                $manifestId = (string) ($context['document']['publicationOrigin'] ?? '').'/iiif/3/publication/'.$context['publicationUuid'].'/revision/'.$context['revisionUuid'].'/object/'.$matches[1].'/manifest';
            }
            break;
        }

        return [
            'publicationUuid' => $context['publicationUuid'],
            'revisionUuid' => $context['revisionUuid'],
            'state' => $context['state'],
            'createdAt' => (int) $context['row']['created_at'],
            'validatedAt' => (int) $context['row']['validated_at'],
            'revisionDigest' => $context['revisionDigest'],
            'representationProfile' => (string) ($context['document']['representationProfile'] ?? ''),
            'integrityProfile' => PublicationRevisionIntegrity::PROFILE,
            'researchGraphProfile' => isset($context['artifacts']['graph.jsonld']) ? PublicationResearchGraphProfile::PROFILE : null,
            'integrityState' => 'VERIFIED',
            'counts' => [
                'objects' => (int) ($selection['objects'] ?? ($kinds['manifest'] ?? 0)),
                'views' => (int) ($selection['views'] ?? ($kinds['canvas'] ?? 0)),
                'layers' => (int) ($selection['layers'] ?? ($kinds['layer-annotation'] ?? 0)),
                'annotations' => (int) ($selection['annotations'] ?? (($kinds['painting-annotation'] ?? 0) + ($kinds['layer-annotation'] ?? 0) + ($kinds['link-annotation'] ?? 0) + ($kinds['tag-annotation'] ?? 0))),
                'artifacts' => count($context['artifacts']),
                'media' => (int) $context['row']['media_count'],
                'mediaBytes' => $mediaBytes,
            ],
            'collectionId' => (string) ($context['document']['publicationOrigin'] ?? '').'/iiif/3/publication/'.$context['publicationUuid'].'/revision/'.$context['revisionUuid'].'/collection',
            'manifestId' => $manifestId,
            'researchGraphId' => isset($context['artifacts']['graph.jsonld'])
                ? (string) ($context['document']['publicationOrigin'] ?? '').'/iiif/3/publication/'.$context['publicationUuid'].'/revision/'.$context['revisionUuid'].'/graph'
                : null,
            'authorityLinks' => (int) ($context['document']['interoperability']['authorityLinks'] ?? 0),
            'publiclyAvailable' => $context['public'],
        ];
    }

    /** @return array{items:list<array<string,mixed>>,publicIiifEnabled:bool} */
    public function history(int $projectId, string $publicationUuid, int $actorUserId): array
    {
        if (!$this->readiness->isServingEnabled()) { throw PublicationRevisionException::unavailable(); }
        $publicationUuid = $this->uuid($publicationUuid);
        try { $this->authorization->assertCanEdit($projectId, $actorUserId); }
        catch (PublicationDraftException) { throw PublicationRevisionException::forbidden(); }
        $rows = $this->connection->fetchAllAssociative(
            'SELECT r.revision_uuid, r.lifecycle_state, r.created_at, integrity.revision_digest, integrity.validated_at, '
            .'(SELECT a.occurred_at FROM '.PublicationRevisionRegistrySchema::AUDIT.' a WHERE a.revision_id = r.id AND a.action_code = :publish ORDER BY a.id DESC LIMIT 1) AS published_at, '
            .'(SELECT a.occurred_at FROM '.PublicationRevisionRegistrySchema::AUDIT.' a WHERE a.revision_id = r.id AND a.action_code = :withdraw ORDER BY a.id DESC LIMIT 1) AS withdrawn_at '
            .'FROM '.PublicationRevisionRegistrySchema::REVISION.' r '
            .'INNER JOIN '.PublicationDraftRegistrySchema::PUBLICATION.' p ON p.id = r.publication_id '
            .'INNER JOIN '.ProjectIdentityRegistrySchema::TABLE.' identity ON identity.id = p.project_identity_id '
            .'INNER JOIN '.PublicationArtifactRegistrySchema::TABLE.' integrity ON integrity.revision_id = r.id '
            .'WHERE p.publication_uuid = :publication AND identity.local_project_id = :project '
            .'AND r.lifecycle_state IN (:validated, :sealed, :published, :withdrawn) ORDER BY r.id',
            [
                'publication' => Uuid::fromString($publicationUuid)->getBytes(), 'project' => $projectId,
                'publish' => 'REVISION_PUBLISHED', 'withdraw' => 'REVISION_WITHDRAWN',
                'validated' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed' => PublicationRevisionBuildService::STATE_SEALED,
                'published' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN,
            ],
            ['publication' => ParameterType::BINARY],
        );
        $items = []; $ordinal = 0;
        foreach ($rows as $row) {
            ++$ordinal;
            $revisionUuid = $this->uuidFromBinary($row['revision_uuid']);
            $items[] = [
                'ordinal' => $ordinal, 'revisionUuid' => $revisionUuid, 'state' => (string) $row['lifecycle_state'],
                'createdAt' => (int) $row['created_at'], 'validatedAt' => (int) $row['validated_at'],
                'publishedAt' => is_numeric($row['published_at'] ?? null) ? (int) $row['published_at'] : null,
                'withdrawnAt' => is_numeric($row['withdrawn_at'] ?? null) ? (int) $row['withdrawn_at'] : null,
                'revisionDigest' => bin2hex($this->binary($row['revision_digest'])),
                'collectionId' => $this->origin->get().'/iiif/3/publication/'.$publicationUuid.'/revision/'.$revisionUuid.'/collection',
                'openable' => (string) $row['lifecycle_state'] !== PublicationRevisionBuildService::STATE_WITHDRAWN,
            ];
        }
        return ['items' => $items, 'publicIiifEnabled' => $this->publicIiifEnabled];
    }

    /**
     * Internal state-aware resolution evidence. The returned root is never
     * serialized and is available only after exact-project authorization.
     *
     * @return array<string,mixed>
     */
    public function context(string $publicationUuid, string $revisionUuid, ?int $actorUserId, bool $requireEdit = false): array
    {
        // Per-resource serving performs exact registry, integrity and requested
        // byte/CAS checks below. Full global schema/tree scans remain build and
        // operator preflights and must not run for every viewer subrequest.
        if (!$this->readiness->isServingEnabled()) { throw PublicationRevisionException::unavailable(); }
        $publicationUuid = $this->uuid($publicationUuid);
        $revisionUuid = $this->uuid($revisionUuid);
        try {
            $rows = $this->connection->fetchAllAssociative(
                'SELECT r.id AS revision_id, r.schema_version AS revision_schema_version, r.revision_uuid, r.project_uuid, r.source_fingerprint, r.source_snapshot_profile, r.representation_profile, r.lifecycle_state, r.created_at, '
                .'p.schema_version AS publication_schema_version, p.publication_uuid, p.lifecycle_state AS publication_state, identity.schema_version AS identity_schema_version, identity.project_uuid AS identity_project_uuid, identity.local_project_id, identity.lifecycle_state AS project_identity_state, '
                .'integrity.schema_version AS integrity_schema_version, integrity.integrity_profile, integrity.representation_profile AS integrity_representation_profile, integrity.revision_digest, integrity.artifact_count, integrity.media_count, integrity.validated_at, '
                .'(SELECT a.occurred_at FROM '.PublicationRevisionRegistrySchema::AUDIT.' a WHERE a.revision_id = r.id AND a.action_code = :withdrawn_action ORDER BY a.id DESC LIMIT 1) AS withdrawn_at, '
                .'(SELECT a.reason_code FROM '.PublicationRevisionRegistrySchema::AUDIT.' a WHERE a.revision_id = r.id AND a.action_code = :withdrawn_reason_action ORDER BY a.id DESC LIMIT 1) AS withdrawal_category '
                .'FROM '.PublicationRevisionRegistrySchema::REVISION.' r '
                .'INNER JOIN '.PublicationDraftRegistrySchema::PUBLICATION.' p ON p.id = r.publication_id '
                .'INNER JOIN '.ProjectIdentityRegistrySchema::TABLE.' identity ON identity.id = p.project_identity_id '
                .'INNER JOIN ylproject project ON project.id = identity.local_project_id '
                .'INNER JOIN '.PublicationArtifactRegistrySchema::TABLE.' integrity ON integrity.revision_id = r.id '
                .'WHERE p.publication_uuid = :publication AND r.revision_uuid = :revision',
                ['publication' => Uuid::fromString($publicationUuid)->getBytes(), 'revision' => Uuid::fromString($revisionUuid)->getBytes(), 'withdrawn_action' => 'REVISION_WITHDRAWN', 'withdrawn_reason_action' => 'REVISION_WITHDRAWN'],
                ['publication' => ParameterType::BINARY, 'revision' => ParameterType::BINARY],
            );
        } catch (\Throwable) {
            throw PublicationRevisionException::unavailable();
        }
        if (count($rows) !== 1) { throw PublicationRevisionException::notFound(); }
        $row = $rows[0];
        $projectId = is_numeric($row['local_project_id'] ?? null) ? (int) $row['local_project_id'] : 0;
        if ($projectId < 1 || (string) ($row['project_identity_state'] ?? '') !== ProjectIdentityRegistry::STATE_ACTIVE) {
            throw PublicationRevisionException::notFound();
        }
        if ((string) ($row['publication_state'] ?? '') !== 'ACTIVE') {
            throw PublicationRevisionException::notFound();
        }
        $state = (string) ($row['lifecycle_state'] ?? '');
        $isPublic = $state === PublicationRevisionBuildService::STATE_PUBLISHED && $this->publicIiifEnabled;
        $isPublicTombstone = $state === PublicationRevisionBuildService::STATE_WITHDRAWN && $this->publicIiifEnabled;
        // Public delivery is read-only. Publishing and withdrawal must always
        // retain the authenticated project-administrator check, even after a
        // Revision has become anonymously dereferenceable.
        if ($requireEdit || (!$isPublic && !$isPublicTombstone)) {
            if ($actorUserId === null) { throw PublicationRevisionException::notFound(); }
            try {
                if ($requireEdit) { $this->authorization->assertCanEdit($projectId, $actorUserId); }
                else { $this->authorization->assertCanView($projectId, $actorUserId); }
            } catch (PublicationDraftException) {
                if ($requireEdit) { throw PublicationRevisionException::forbidden(); }
                throw PublicationRevisionException::notFound();
            }
        }
        if ($state === PublicationRevisionBuildService::STATE_WITHDRAWN && !$requireEdit) {
            throw PublicationRevisionException::withdrawn($revisionUuid, (int) ($row['withdrawn_at'] ?? 0), is_string($row['withdrawal_category'] ?? null) ? $row['withdrawal_category'] : null, $isPublicTombstone);
        }
        if (!in_array($state, [PublicationRevisionBuildService::STATE_VALIDATED, PublicationRevisionBuildService::STATE_SEALED, PublicationRevisionBuildService::STATE_PUBLISHED, PublicationRevisionBuildService::STATE_WITHDRAWN], true)) {
            throw PublicationRevisionException::notFound();
        }
        if (!hash_equals($publicationUuid, $this->uuidFromBinary($row['publication_uuid']))
            || !hash_equals($revisionUuid, $this->uuidFromBinary($row['revision_uuid']))
            || !hash_equals($this->uuidFromBinary($row['project_uuid']), $this->uuidFromBinary($row['identity_project_uuid']))) {
            throw PublicationRevisionException::unavailable();
        }
        $root = $state === PublicationRevisionBuildService::STATE_VALIDATED
            ? $this->storage->validatedPath($revisionUuid)
            : $this->storage->sealedPath($revisionUuid);
        try {
            $document = $this->validator->inspectIntegrity($root, $revisionUuid, true);
            $artifacts = $this->artifactIndex($document);
            $this->assertRegistryDocument($row, $document, $publicationUuid, $revisionUuid, count($artifacts));
        } catch (PublicationRevisionException $exception) {
            throw $exception;
        } catch (\Throwable) {
            throw PublicationRevisionException::unavailable();
        }

        return [
            'row' => $row, 'root' => $root, 'document' => $document, 'artifacts' => $artifacts,
            'projectId' => $projectId, 'publicationUuid' => $publicationUuid, 'revisionUuid' => $revisionUuid,
            'state' => $state, 'revisionDigest' => bin2hex($this->binary($row['revision_digest'])), 'public' => $isPublic,
        ];
    }

    public function isPublicIiifEnabled(): bool { return $this->publicIiifEnabled; }

    /** @param array<string,mixed> $context @return array<string,mixed> */
    private function entry(array $context, string $relativePath, string $kind): array
    {
        try { $relativePath = $this->storage->relativePath($relativePath); }
        catch (\Throwable) { throw PublicationRevisionException::notFound(); }
        $entry = $context['artifacts'][$relativePath] ?? null;
        if (!is_array($entry) || ($entry['kind'] ?? null) !== $kind) { throw PublicationRevisionException::notFound(); }
        return $entry;
    }

    /** @return array<string,array<string,mixed>> */
    private function artifactIndex(array $document): array
    {
        $entries = $document['artifacts'] ?? null;
        if (!is_array($entries) || $entries === [] || !array_is_list($entries)) { throw new \RuntimeException('Candidate artifact evidence is missing.'); }
        $index = []; $previous = null;
        foreach ($entries as $entry) {
            if (!is_array($entry)) { throw new \RuntimeException('Candidate artifact evidence is invalid.'); }
            $path = $this->storage->relativePath((string) ($entry['path'] ?? ''));
            $digest = strtolower((string) ($entry['sha256'] ?? ''));
            if (isset($index[$path]) || ($previous !== null && strcmp($previous, $path) >= 0)
                || preg_match('/\A[0-9a-f]{64}\z/D', $digest) !== 1
                || (int) ($entry['byteLength'] ?? 0) < 1 || !is_string($entry['kind'] ?? null) || !is_string($entry['mediaType'] ?? null)) {
                throw new \RuntimeException('Candidate artifact evidence is invalid.');
            }
            $entry['path'] = $path; $entry['sha256'] = $digest; $index[$path] = $entry; $previous = $path;
        }
        return $index;
    }

    private function assertRegistryDocument(array $row, array $document, string $publicationUuid, string $revisionUuid, int $artifactCount): void
    {
        $digest = bin2hex($this->binary($row['revision_digest']));
        $source = bin2hex($this->binary($row['source_fingerprint']));
        $documentMedia = count(array_filter((array) ($document['artifacts'] ?? []), static fn (mixed $entry): bool => is_array($entry) && ($entry['kind'] ?? null) === 'image'));
        if (strlen($digest) !== 64 || strlen($source) !== 64
            || !hash_equals($digest, strtolower((string) ($document['revisionDigest'] ?? '')))
            || !hash_equals($source, strtolower((string) ($document['source']['fingerprint'] ?? '')))
            || !hash_equals($publicationUuid, strtolower((string) ($document['publicationUuid'] ?? '')))
            || !hash_equals($revisionUuid, strtolower((string) ($document['revisionUuid'] ?? '')))
            || !hash_equals($this->uuidFromBinary($row['project_uuid']), strtolower((string) ($document['projectUuid'] ?? '')))
            || !hash_equals($this->origin->get(), rtrim((string) ($document['publicationOrigin'] ?? ''), '/'))
            || (int) ($row['identity_schema_version'] ?? -1) !== ProjectIdentityRegistrySchema::VERSION
            || (int) ($row['publication_schema_version'] ?? -1) !== PublicationDraftRegistrySchema::VERSION
            || (int) ($row['revision_schema_version'] ?? -1) !== PublicationRevisionRegistrySchema::VERSION
            || (int) ($row['integrity_schema_version'] ?? -1) !== PublicationArtifactRegistrySchema::VERSION
            || ($row['integrity_profile'] ?? null) !== PublicationRevisionIntegrity::PROFILE
            || ($row['integrity_representation_profile'] ?? null) !== ($document['representationProfile'] ?? null)
            || ($row['representation_profile'] ?? null) !== ($document['representationProfile'] ?? null)
            || !in_array((string) ($row['representation_profile'] ?? ''), [PublicationRevisionBuildService::REPRESENTATION_PROFILE], true)
            || ($row['source_snapshot_profile'] ?? null) !== ($document['source']['profile'] ?? null)
            || !PublicationSourceFingerprint::supports((string) ($row['source_snapshot_profile'] ?? ''))
            || (int) ($row['artifact_count'] ?? -1) !== $artifactCount
            || (int) ($row['media_count'] ?? -1) !== $documentMedia
            || (int) ($row['validated_at'] ?? -1) !== $this->timestamp((string) ($document['createdAt'] ?? ''))) {
            throw new \RuntimeException('Candidate registry and integrity evidence disagree.');
        }
    }

    private function assertRegistryEvidence(array $row, array $evidence): void
    {
        $digest = bin2hex($this->binary($row['revision_digest']));
        if (!hash_equals($digest, (string) $evidence['revisionDigest'])
            || (int) $row['artifact_count'] !== (int) $evidence['artifactCount']
            || (int) $row['media_count'] !== (int) $evidence['mediaCount']
            || (int) $row['validated_at'] !== (int) $evidence['validatedAt']) {
            throw new \RuntimeException('Candidate validation evidence disagrees with its registry.');
        }
    }

    private function uuid(string $value): string
    {
        $value = strtolower(trim($value));
        if (!Uuid::isValid($value) || Uuid::fromString($value)->getVersion() !== 4 || Uuid::fromString($value)->toString() !== $value) {
            throw PublicationRevisionException::notFound();
        }
        return $value;
    }

    private function uuidFromBinary(mixed $value): string
    {
        $binary = $this->binary($value);
        if (strlen($binary) !== 16) { throw new \RuntimeException('Registry UUID is invalid.'); }
        return strtolower(Uuid::fromBytes($binary)->toString());
    }

    private function binary(mixed $value): string
    {
        if (is_resource($value)) { $value = stream_get_contents($value); }
        return is_string($value) ? $value : '';
    }

    private function timestamp(string $value): int
    {
        $parsed = \DateTimeImmutable::createFromFormat('!Y-m-d\TH:i:s.v\Z', $value, new \DateTimeZone('UTC'));
        if (!$parsed instanceof \DateTimeImmutable || $parsed->format('Y-m-d\TH:i:s.v\Z') !== $value) { throw new \RuntimeException('Candidate timestamp is invalid.'); }
        return ((int) $parsed->format('U')) * 1000 + (int) $parsed->format('v');
    }
}
