<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Doctrine\DBAL\Platforms\SQLitePlatform;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Internal transaction, authorization, version-CAS and audit boundary. */
final class PublicationDraftStore
{
    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftRegistrySchema $schema,
        private readonly ProjectIdentityRegistry $projectIdentities,
        private readonly PublicationDraftAuthorization $authorization,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
    ) {
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    public function assertAvailable(): void
    {
        if (!$this->enabled) {
            throw PublicationDraftException::disabled();
        }
        if (!$this->projectIdentities->isEnabled()) {
            throw PublicationDraftException::unavailable();
        }
        $this->schema->assertCompatible();
    }

    /** @return array<string,mixed> */
    public function publication(string $publicationUuid, int $actorUserId, bool $edit = false): array
    {
        $this->assertAvailable();
        $row = $this->load($publicationUuid, false);
        if ($edit) {
            $this->authorization->assertCanEdit((int) $row['local_project_id'], $actorUserId);
        } else {
            $this->authorization->assertCanView((int) $row['local_project_id'], $actorUserId);
        }

        return $row;
    }

    /**
     * @template T
     * @param callable(array<string,mixed>):array{result:T,entities?:list<array{type:string,uuid:string,reason?:string|null}>,reason?:string|null} $operation
     * @return array{version:int,result:T}
     */
    public function mutate(
        string $publicationUuid,
        int $actorUserId,
        int $expectedVersion,
        string $actionCode,
        callable $operation,
    ): array {
        $this->assertAvailable();
        $this->assertActionCode($actionCode);
        if ($expectedVersion < 1) {
            throw PublicationDraftException::conflict();
        }

        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) {
            $this->connection->beginTransaction();
        }
        try {
            $row = $this->load($publicationUuid, true);
            if ((string) $row['lifecycle_state'] !== 'ACTIVE') {
                throw PublicationDraftException::discarded();
            }
            if ((int) ($row['local_project_id'] ?? 0) < 1 || (string) ($row['project_lifecycle_state'] ?? '') !== ProjectIdentityRegistry::STATE_ACTIVE) {
                throw PublicationDraftException::detached();
            }
            $this->authorization->assertCanEdit((int) $row['local_project_id'], $actorUserId);
            $currentVersion = (int) $row['draft_version'];
            if ($currentVersion !== $expectedVersion) {
                throw PublicationDraftException::conflict();
            }

            $outcome = $operation($row);
            if (!is_array($outcome) || !array_key_exists('result', $outcome)) {
                throw new \LogicException('Publication draft mutation did not return a bounded outcome.');
            }
            $newVersion = $currentVersion + 1;
            $updated = $this->connection->executeStatement(
                'UPDATE '.PublicationDraftRegistrySchema::DRAFT.' SET draft_version = :next, updated_at = :now, updated_by_user_id = :actor '
                .'WHERE publication_id = :publication AND draft_version = :expected',
                [
                    'next' => $newVersion,
                    'now' => $this->now(),
                    'actor' => $actorUserId,
                    'publication' => (int) $row['id'],
                    'expected' => $currentVersion,
                ],
            );
            if ($updated !== 1) {
                throw PublicationDraftException::conflict();
            }
            $this->appendAudit(
                (int) $row['id'],
                $actorUserId,
                $actionCode,
                $currentVersion,
                $newVersion,
                $outcome['reason'] ?? null,
                $outcome['entities'] ?? [],
            );
            if ($ownsTransaction) {
                $this->connection->commit();
            }

            return ['version' => $newVersion, 'result' => $outcome['result']];
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    /** @return array<string,mixed> */
    public function load(string $publicationUuid, bool $forUpdate): array
    {
        $uuid = $this->canonicalPublicationUuid($publicationUuid);
        $sql = 'SELECT p.*, d.draft_version, d.updated_at, d.updated_by_user_id, i.project_uuid, i.local_project_id, i.lifecycle_state AS project_lifecycle_state '
            .'FROM '.PublicationDraftRegistrySchema::PUBLICATION.' p '
            .'INNER JOIN '.PublicationDraftRegistrySchema::DRAFT.' d ON d.publication_id = p.id '
            .'INNER JOIN '.ProjectIdentityRegistrySchema::TABLE.' i ON i.id = p.project_identity_id '
            .'WHERE p.publication_uuid = :uuid';
        if ($forUpdate && !$this->connection->getDatabasePlatform() instanceof SQLitePlatform) {
            $sql .= ' FOR UPDATE';
        }
        $rows = $this->connection->fetchAllAssociative(
            $sql,
            ['uuid' => Uuid::fromString($uuid)->getBytes()],
            ['uuid' => ParameterType::BINARY],
        );
        if (count($rows) !== 1) {
            throw PublicationDraftException::notFound();
        }

        return $rows[0];
    }

    /** @return list<array<string,mixed>> */
    public function listForProject(int $projectId, int $actorUserId): array
    {
        $this->assertAvailable();
        $this->authorization->assertCanView($projectId, $actorUserId);
        $identity = $this->projectIdentities->getForLocalProject($projectId);
        if (!$identity instanceof ProjectIdentity || $identity->lifecycleState !== ProjectIdentityRegistry::STATE_ACTIVE) {
            throw PublicationDraftException::detached();
        }
        $rows = $this->connection->fetchAllAssociative(
            'SELECT p.*, d.draft_version, d.updated_at, d.updated_by_user_id FROM '.PublicationDraftRegistrySchema::PUBLICATION.' p '
            .'INNER JOIN '.PublicationDraftRegistrySchema::DRAFT.' d ON d.publication_id = p.id '
            .'WHERE p.project_identity_id = :identity ORDER BY p.created_at, p.id',
            ['identity' => $identity->registryId],
        );

        return array_map(fn (array $row): array => $this->publicRow($row, $identity->projectUuid, $projectId), $rows);
    }

    /** @param array<string,mixed> $row @return array<string,mixed> */
    public function publicRow(array $row, ?string $projectUuid = null, ?int $projectId = null): array
    {
        return [
            'publicationUuid' => $this->uuidFromBinary($row['publication_uuid'] ?? null),
            'projectUuid' => $projectUuid ?? $this->uuidFromBinary($row['project_uuid'] ?? null),
            'projectId' => $projectId ?? (is_numeric($row['local_project_id'] ?? null) ? (int) $row['local_project_id'] : null),
            'lifecycleState' => (string) $row['lifecycle_state'],
            'draftVersion' => (int) $row['draft_version'],
            'createdAt' => (int) $row['created_at'],
            'createdByUserId' => is_numeric($row['created_by_user_id'] ?? null) ? (int) $row['created_by_user_id'] : null,
            'updatedAt' => (int) $row['updated_at'],
            'updatedByUserId' => is_numeric($row['updated_by_user_id'] ?? null) ? (int) $row['updated_by_user_id'] : null,
        ];
    }

    /** @param list<array{type:string,uuid:string,reason?:string|null}> $entities */
    public function appendAudit(
        int $publicationId,
        ?int $actorUserId,
        string $actionCode,
        ?int $before,
        ?int $after,
        ?string $reason,
        array $entities,
    ): void {
        $this->assertActionCode($actionCode);
        $reason = $this->safeCode($reason);
        $this->connection->insert(PublicationDraftRegistrySchema::AUDIT, [
            'publication_id' => $publicationId,
            'occurred_at' => $this->now(),
            'actor_user_id' => $actorUserId,
            'action_code' => $actionCode,
            'draft_version_before' => $before,
            'draft_version_after' => $after,
            'reason_code' => $reason,
        ]);
        $auditId = (int) $this->connection->lastInsertId();
        $seen = [];
        foreach ($entities as $entity) {
            $type = strtoupper(trim((string) ($entity['type'] ?? '')));
            if (!in_array($type, ['PROJECT', 'PUBLICATION', 'GROUP', 'OBJECT', 'VIEW', 'LAYER', 'TAG'], true)) {
                throw PublicationDraftException::invalid('audit_entity_type_invalid');
            }
            $uuid = $this->canonicalEntityUuid((string) ($entity['uuid'] ?? ''));
            $key = $type.'|'.$uuid;
            if (isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $this->connection->insert(PublicationDraftRegistrySchema::AUDIT_ENTITY, [
                'audit_id' => $auditId,
                'entity_type' => $type,
                'entity_uuid' => Uuid::fromString($uuid)->getBytes(),
                'reason_code' => $this->safeCode($entity['reason'] ?? null),
            ], [
                'entity_uuid' => ParameterType::BINARY,
            ]);
        }
    }

    public function canonicalPublicationUuid(string $uuid): string
    {
        if ($uuid !== strtolower($uuid) || !Uuid::isValid($uuid)) {
            throw PublicationDraftException::notFound();
        }
        $parsed = Uuid::fromString($uuid);
        if ($parsed->toString() !== $uuid || $parsed->getVersion() !== 4) {
            throw PublicationDraftException::notFound();
        }

        return $uuid;
    }

    public function canonicalEntityUuid(string $uuid): string
    {
        if ($uuid !== strtolower($uuid) || !Uuid::isValid($uuid) || Uuid::fromString($uuid)->toString() !== $uuid) {
            throw PublicationDraftException::invalid('entity_uuid_invalid');
        }

        return $uuid;
    }

    public function uuidFromBinary(mixed $value): string
    {
        if (is_resource($value)) {
            $value = stream_get_contents($value);
        }
        if (!is_string($value) || strlen($value) !== 16) {
            throw PublicationDraftException::unavailable();
        }

        return strtolower(Uuid::fromBytes($value)->toString());
    }

    public function binaryUuid(string $uuid): string
    {
        return Uuid::fromString($this->canonicalEntityUuid($uuid))->getBytes();
    }

    public function now(): int
    {
        return (int) floor(microtime(true) * 1000);
    }

    private function assertActionCode(string $code): void
    {
        if ($this->safeCode($code) !== $code) {
            throw new \InvalidArgumentException('Audit action code is invalid.');
        }
    }

    private function safeCode(mixed $code): ?string
    {
        if ($code === null || $code === '') {
            return null;
        }
        $code = (string) $code;

        return preg_match('/\A[A-Z0-9_]{3,64}\z/D', $code) === 1 ? $code : null;
    }
}
