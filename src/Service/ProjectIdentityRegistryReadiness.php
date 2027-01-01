<?php

namespace App\Service;

use Doctrine\DBAL\Connection;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class ProjectIdentityRegistryReadiness
{
    public function __construct(
        private readonly ProjectIdentityRegistrySchema $schema,
        private readonly Connection $connection,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
    ) {
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    public function isServingEnabled(): bool { return $this->enabled; }

    /** @return array{ok: bool, enabled: bool, message: string} */
    public function check(): array
    {
        if (!$this->enabled) {
            return [
                'ok' => true,
                'enabled' => false,
                'message' => 'disabled; additive schema is not required',
            ];
        }

        $status = $this->schema->status();

        if (!$status['compatible']) {
            return [
                'ok' => false,
                'enabled' => true,
                'message' => implode(' ', $status['errors']),
            ];
        }

        try {
            $invalidRows = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.ProjectIdentityRegistrySchema::TABLE.' i '
                .'LEFT JOIN ylproject p ON p.id = i.local_project_id '
                .'WHERE i.schema_version <> :version '
                .'OR i.provenance_kind NOT IN (:local, :adoption, :rehost, :clone) '
                .'OR i.lifecycle_state NOT IN (:active, :detached) '
                .'OR (i.lifecycle_state = :active AND (i.local_project_id IS NULL OR p.id IS NULL)) '
                .'OR (i.lifecycle_state = :detached AND i.local_project_id IS NOT NULL) '
                .'OR (i.provenance_kind = :clone AND i.source_project_uuid IS NULL) '
                .'OR (i.provenance_kind IN (:local, :adoption) AND i.source_project_uuid IS NOT NULL)',
                [
                    'version' => ProjectIdentityRegistrySchema::VERSION,
                    'local' => ProjectIdentityRegistry::PROVENANCE_LOCAL_CREATE,
                    'adoption' => ProjectIdentityRegistry::PROVENANCE_EXISTING_ADOPTION,
                    'rehost' => ProjectIdentityRegistry::PROVENANCE_AUTHORITATIVE_REHOST,
                    'clone' => ProjectIdentityRegistry::PROVENANCE_CLONE,
                    'active' => ProjectIdentityRegistry::STATE_ACTIVE,
                    'detached' => ProjectIdentityRegistry::STATE_DETACHED,
                ],
            );
            foreach ($this->connection->fetchAllAssociative(
                'SELECT project_uuid, source_project_uuid FROM '.ProjectIdentityRegistrySchema::TABLE,
            ) as $row) {
                if (!$this->isUuidV4Bytes($row['project_uuid'] ?? null)
                    || (($row['source_project_uuid'] ?? null) !== null && !$this->isUuidV4Bytes($row['source_project_uuid']))) {
                    $invalidRows++;
                }
            }
        } catch (\Throwable $exception) {
            return [
                'ok' => false,
                'enabled' => true,
                'message' => 'Registry consistency inspection failed: '.$exception->getMessage(),
            ];
        }

        return [
            'ok' => $invalidRows === 0,
            'enabled' => true,
            'message' => $invalidRows === 0
                ? $status['profile'].' installed and internally consistent (identity registry only; no public access)'
                : sprintf('%s contains %d invalid or orphaned row(s).', $status['profile'], $invalidRows),
        ];
    }

    private function isUuidV4Bytes(mixed $value): bool
    {
        if (is_resource($value)) {
            $value = stream_get_contents($value);
        }
        if (!is_string($value) || strlen($value) !== 16) {
            return false;
        }
        try {
            return Uuid::fromBytes($value)->getVersion() === 4;
        } catch (\Throwable) {
            return false;
        }
    }
}
