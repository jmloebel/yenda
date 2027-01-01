<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class PublicationRevisionRegistryReadiness
{
    public function __construct(
        private readonly PublicationRevisionRegistrySchema $schema,
        private readonly PublicationDraftRegistryReadiness $draftReadiness,
        private readonly Connection $connection,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
    ) {
    }

    public function isEnabled(): bool { return $this->enabled; }
    public function isServingEnabled(): bool { return $this->enabled && $this->draftReadiness->isServingEnabled(); }

    /** @return array{ok:bool,enabled:bool,message:string} */
    public function check(): array
    {
        if (!$this->enabled) { return ['ok' => true, 'enabled' => false, 'message' => 'disabled; additive Revision schema is not required']; }
        $draft = $this->draftReadiness->check();
        if (!$draft['enabled'] || !$draft['ok']) { return ['ok' => false, 'enabled' => true, 'message' => 'Private Publication drafts must be enabled and healthy first.']; }
        $status = $this->schema->status();
        if (!$status['compatible']) { return ['ok' => false, 'enabled' => true, 'message' => implode(' ', $status['errors'])]; }
        try {
            $invalid = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationRevisionRegistrySchema::REVISION.' r LEFT JOIN '.PublicationDraftRegistrySchema::PUBLICATION.' p ON p.id = r.publication_id LEFT JOIN '.ProjectIdentityRegistrySchema::TABLE.' i ON i.id = p.project_identity_id WHERE r.schema_version <> :version OR p.id IS NULL OR i.id IS NULL OR r.project_uuid <> i.project_uuid OR LENGTH(r.revision_uuid) <> 16 OR LENGTH(r.project_uuid) <> 16 OR r.source_draft_version < 1 OR r.source_snapshot_profile NOT IN (:source_v1, :source_v2) OR r.representation_profile <> :representation OR r.lifecycle_state NOT IN (:building, :failed, :validated, :sealed, :published, :withdrawn) OR (r.lifecycle_state = :building AND (r.lease_owner_hash IS NULL OR LENGTH(r.lease_owner_hash) <> 32 OR r.lease_expires_at IS NULL OR r.failure_reason IS NOT NULL OR r.failed_at IS NOT NULL)) OR (r.lifecycle_state = :failed AND (r.lease_owner_hash IS NOT NULL OR r.lease_expires_at IS NOT NULL OR r.failure_reason NOT IN (:source_failed, :media_failed, :source_changed, :media_changed, :lease_expired, :lease_lost, :profile_failed, :storage_failed, :materialization_failed, :artifact_failed, :integrity_failed, :commit_failed, :cancelled) OR r.failed_at IS NULL)) OR (r.lifecycle_state IN (:validated_terminal, :sealed_terminal, :published_terminal, :withdrawn_terminal) AND (r.lease_owner_hash IS NOT NULL OR r.lease_expires_at IS NOT NULL OR r.failure_reason IS NOT NULL OR r.failed_at IS NOT NULL OR r.source_fingerprint IS NULL OR r.media_fingerprint IS NULL)) OR (r.source_fingerprint IS NULL AND r.media_fingerprint IS NOT NULL) OR (r.source_fingerprint IS NOT NULL AND r.media_fingerprint IS NULL) OR (r.source_fingerprint IS NOT NULL AND LENGTH(r.source_fingerprint) <> 32) OR (r.media_fingerprint IS NOT NULL AND LENGTH(r.media_fingerprint) <> 32)',
                [
                    'version' => PublicationRevisionRegistrySchema::VERSION,
                    'source_v1' => PublicationSourceFingerprint::LEGACY_PROFILE,
                    'source_v2' => PublicationSourceFingerprint::PROFILE,
                    'representation' => PublicationRevisionBuildService::REPRESENTATION_PROFILE,
                    'building' => PublicationRevisionBuildService::STATE_BUILDING,
                    'failed' => PublicationRevisionBuildService::STATE_FAILED,
                    'validated' => PublicationRevisionBuildService::STATE_VALIDATED,
                    'sealed' => PublicationRevisionBuildService::STATE_SEALED,
                    'published' => PublicationRevisionBuildService::STATE_PUBLISHED,
                    'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN,
                    'validated_terminal' => PublicationRevisionBuildService::STATE_VALIDATED,
                    'sealed_terminal' => PublicationRevisionBuildService::STATE_SEALED,
                    'published_terminal' => PublicationRevisionBuildService::STATE_PUBLISHED,
                    'withdrawn_terminal' => PublicationRevisionBuildService::STATE_WITHDRAWN,
                    'source_failed' => 'SOURCE_SNAPSHOT_FAILED', 'media_failed' => 'MEDIA_ACQUISITION_FAILED',
                    'source_changed' => 'SOURCE_CHANGED_DURING_BUILD', 'media_changed' => 'MEDIA_CHANGED_DURING_BUILD',
                    'lease_expired' => 'BUILD_LEASE_EXPIRED', 'lease_lost' => 'BUILD_LEASE_LOST', 'profile_failed' => 'PROFILE_UNAVAILABLE',
                    'storage_failed' => 'STORAGE_UNAVAILABLE', 'materialization_failed' => 'MATERIALIZATION_FAILED',
                    'artifact_failed' => 'ARTIFACT_VALIDATION_FAILED', 'integrity_failed' => 'INTEGRITY_FAILED', 'commit_failed' => 'CANDIDATE_COMMIT_FAILED',
                    'cancelled' => 'BUILD_CANCELLED',
                ],
            );
            $invalid += (int) $this->connection->fetchOne('SELECT COUNT(*) FROM (SELECT publication_id FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE lifecycle_state = :building GROUP BY publication_id HAVING COUNT(*) > 1) active_builders', ['building' => PublicationRevisionBuildService::STATE_BUILDING]);
            $invalid += (int) $this->connection->fetchOne('SELECT COUNT(*) FROM '.PublicationRevisionRegistrySchema::MEDIA.' WHERE LENGTH(view_uuid) <> 16 OR LENGTH(sha256) <> 32 OR byte_length < 1 OR media_type <> :jpeg OR pixel_width < 1 OR pixel_height < 1', ['jpeg' => 'image/jpeg']);
            $invalid += (int) $this->connection->fetchOne('SELECT COUNT(*) FROM '.PublicationRevisionRegistrySchema::AUDIT.' WHERE action_code NOT IN (:reserved, :captured, :renewed, :media_heartbeat, :heartbeat, :revalidated, :failed_action, :validated_action, :recovered_action, :sealed_action, :seal_recovered_action, :published_action, :withdrawn_action) OR state_after NOT IN (:building, :failed_state, :validated_state, :sealed_state, :published_state, :withdrawn_state)', ['reserved' => 'BUILD_RESERVED', 'captured' => 'SOURCE_CAPTURED', 'renewed' => 'LEASE_RENEWED', 'media_heartbeat' => 'MEDIA_HEARTBEAT', 'heartbeat' => 'MATERIALIZATION_HEARTBEAT', 'revalidated' => 'SOURCE_REVALIDATED', 'failed_action' => 'BUILD_FAILED', 'validated_action' => 'CANDIDATE_VALIDATED', 'recovered_action' => 'CANDIDATE_RECOVERED', 'sealed_action' => 'REVISION_SEALED', 'seal_recovered_action' => 'REVISION_SEAL_RECOVERED', 'published_action' => 'REVISION_PUBLISHED', 'withdrawn_action' => 'REVISION_WITHDRAWN', 'building' => 'BUILDING', 'failed_state' => 'FAILED', 'validated_state' => 'VALIDATED', 'sealed_state' => 'SEALED', 'published_state' => 'PUBLISHED', 'withdrawn_state' => 'WITHDRAWN']);
            foreach ($this->connection->executeQuery('SELECT revision_uuid FROM '.PublicationRevisionRegistrySchema::REVISION)->iterateColumn() as $uuid) {
                if (is_resource($uuid)) { $uuid = stream_get_contents($uuid); }
                if (!is_string($uuid) || strlen($uuid) !== 16 || Uuid::fromBytes($uuid)->getVersion() !== 4) { ++$invalid; }
            }
        } catch (\Throwable $exception) {
            return ['ok' => false, 'enabled' => true, 'message' => 'Revision consistency inspection failed: '.$exception->getMessage()];
        }
        return ['ok' => $invalid === 0, 'enabled' => true, 'message' => $invalid === 0 ? PublicationRevisionRegistrySchema::PROFILE.' installed and internally consistent' : sprintf('%s contains %d invalid or orphaned row(s).', PublicationRevisionRegistrySchema::PROFILE, $invalid)];
    }
}
