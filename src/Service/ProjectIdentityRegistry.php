<?php

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use Doctrine\DBAL\ParameterType;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class ProjectIdentityRegistry
{
    public const PROVENANCE_LOCAL_CREATE = 'LOCAL_CREATE';
    public const PROVENANCE_EXISTING_ADOPTION = 'EXISTING_ADOPTION';
    public const PROVENANCE_AUTHORITATIVE_REHOST = 'AUTHORITATIVE_REHOST';
    public const PROVENANCE_CLONE = 'CLONE';
    public const STATE_ACTIVE = 'ACTIVE';
    public const STATE_DETACHED = 'DETACHED';
    private const UUID_RETRIES = 4;

    public function __construct(
        private readonly Connection $connection,
        private readonly ProjectIdentityRegistrySchema $schema,
        private readonly ProjectUuidGenerator $uuidGenerator,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
    ) {
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    public function getForLocalProject(int $projectId): ?ProjectIdentity
    {
        if ($projectId < 1) {
            throw new \InvalidArgumentException('Project ID must be positive.');
        }
        $this->schema->assertCompatible();
        $row = $this->connection->fetchAssociative(
            'SELECT * FROM '.ProjectIdentityRegistrySchema::TABLE.' WHERE local_project_id = :project',
            ['project' => $projectId],
        );

        return is_array($row) ? $this->hydrate($row) : null;
    }

    public function getByProjectUuid(string $projectUuid): ?ProjectIdentity
    {
        $uuid = $this->canonicalUuidV4($projectUuid);
        $this->schema->assertCompatible();
        $row = $this->connection->fetchAssociative(
            'SELECT * FROM '.ProjectIdentityRegistrySchema::TABLE.' WHERE project_uuid = :uuid',
            ['uuid' => Uuid::fromString($uuid)->getBytes()],
            ['uuid' => ParameterType::BINARY],
        );

        return is_array($row) ? $this->hydrate($row) : null;
    }

    public function createForNewProject(
        int $projectId,
        ?int $actorUserId,
        string $provenance = self::PROVENANCE_LOCAL_CREATE,
        ?string $sourceProjectUuid = null,
    ): ProjectIdentity {
        if (!$this->enabled) {
            throw new \LogicException('Automatic Project identity creation is disabled.');
        }
        if (!$this->connection->isTransactionActive()) {
            throw new \LogicException('New Project identity creation requires the caller\'s active database transaction.');
        }
        if (!in_array($provenance, [self::PROVENANCE_LOCAL_CREATE, self::PROVENANCE_CLONE], true)) {
            throw new \InvalidArgumentException('Unsupported new-Project provenance.');
        }
        if ($provenance === self::PROVENANCE_CLONE && $sourceProjectUuid === null) {
            throw new \InvalidArgumentException('A clone identity requires its source Project UUID.');
        }
        if ($provenance === self::PROVENANCE_LOCAL_CREATE && $sourceProjectUuid !== null) {
            throw new \InvalidArgumentException('A locally created Project cannot declare a source Project UUID.');
        }

        return $this->mint($projectId, $actorUserId, $provenance, $sourceProjectUuid, false);
    }

    public function adoptExistingProject(int $projectId, ?int $actorUserId = null): ProjectIdentity
    {
        $this->schema->assertCompatible();
        $this->assertProjectExists($projectId);
        $existing = $this->getForLocalProject($projectId);
        if ($existing instanceof ProjectIdentity) {
            return $existing;
        }

        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) {
            $this->connection->beginTransaction();
        }
        try {
            $identity = $this->mint($projectId, $actorUserId, self::PROVENANCE_EXISTING_ADOPTION, null, true);
            if ($ownsTransaction) {
                $this->connection->commit();
            }

            return $identity;
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    public function bindPreservedIdentity(
        int $projectId,
        string $suppliedProjectUuid,
        ?int $actorUserId,
        string $provenance = self::PROVENANCE_AUTHORITATIVE_REHOST,
        ?string $sourceProjectUuid = null,
        bool $exactContinuationConfirmed = false,
    ): ProjectIdentity {
        $uuid = $this->canonicalUuidV4($suppliedProjectUuid);
        $source = $sourceProjectUuid === null ? null : $this->canonicalUuidV4($sourceProjectUuid);
        if ($provenance !== self::PROVENANCE_AUTHORITATIVE_REHOST) {
            throw new \InvalidArgumentException('Preserved binding is reserved for authoritative rehost provenance.');
        }
        $this->schema->assertCompatible();
        $this->assertProjectExists($projectId);
        $existingForProject = $this->getForLocalProject($projectId);
        if ($existingForProject instanceof ProjectIdentity) {
            if ($exactContinuationConfirmed
                && $existingForProject->projectUuid === $uuid
                && $existingForProject->provenance === $provenance
                && $existingForProject->lifecycleState === self::STATE_ACTIVE) {
                return $existingForProject;
            }
            throw new \DomainException('The local Project already has a portable identity; preservation cannot replace it.');
        }
        if ($this->getByProjectUuid($uuid) instanceof ProjectIdentity) {
            throw new \DomainException('The supplied Project UUID is already registered locally.');
        }

        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) {
            $this->connection->beginTransaction();
        }
        try {
            $this->insert($projectId, $uuid, $actorUserId, $provenance, $source);
            $identity = $this->getForLocalProject($projectId);
            if (!$identity instanceof ProjectIdentity || $identity->projectUuid !== $uuid) {
                throw new \RuntimeException('Preserved Project identity could not be verified after insertion.');
            }
            if ($ownsTransaction) {
                $this->connection->commit();
            }

            return $identity;
        } catch (UniqueConstraintViolationException $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw new \DomainException('The supplied Project UUID or local Project binding already exists.', 0, $exception);
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    /** Detach in the caller's deletion transaction; never delete identity history. */
    public function detachForDeletedProject(int $projectId): void
    {
        $status = $this->schema->status();
        if (!$status['compatible']) {
            if ($this->enabled) {
                throw new \RuntimeException('Enabled Project identity registry is unavailable during Project deletion.');
            }

            return;
        }
        $this->connection->update(ProjectIdentityRegistrySchema::TABLE, [
            'local_project_id' => null,
            'lifecycle_state' => self::STATE_DETACHED,
        ], [
            'local_project_id' => $projectId,
        ]);
    }

    /** @return list<ProjectIdentity> */
    public function listIdentities(): array
    {
        $this->schema->assertCompatible();

        return array_map(
            fn (array $row): ProjectIdentity => $this->hydrate($row),
            $this->connection->fetchAllAssociative(
                'SELECT * FROM '.ProjectIdentityRegistrySchema::TABLE.' ORDER BY local_project_id IS NULL, local_project_id, id',
            ),
        );
    }

    private function mint(
        int $projectId,
        ?int $actorUserId,
        string $provenance,
        ?string $sourceProjectUuid,
        bool $adoptionIsIdempotent,
    ): ProjectIdentity {
        $this->schema->assertCompatible();
        $this->assertProjectExists($projectId);
        $source = $sourceProjectUuid === null ? null : $this->canonicalUuidV4($sourceProjectUuid);
        for ($attempt = 0; $attempt < self::UUID_RETRIES; $attempt++) {
            $candidate = $this->canonicalUuidV4($this->uuidGenerator->generate());
            try {
                $this->insert($projectId, $candidate, $actorUserId, $provenance, $source);
                $created = $this->getForLocalProject($projectId);
                if (!$created instanceof ProjectIdentity) {
                    throw new \RuntimeException('Project identity insertion could not be verified.');
                }

                return $created;
            } catch (UniqueConstraintViolationException $exception) {
                $existing = $this->getForLocalProject($projectId);
                if ($existing instanceof ProjectIdentity) {
                    if ($adoptionIsIdempotent) {
                        return $existing;
                    }
                    throw new \DomainException('The new local Project already has a portable identity.', 0, $exception);
                }
                // Only a generated UUID collision remains; retry boundedly.
            }
        }

        throw new \RuntimeException('Unable to allocate a unique random Project UUID after bounded retries.');
    }

    private function insert(int $projectId, string $uuid, ?int $actorUserId, string $provenance, ?string $sourceProjectUuid): void
    {
        if ($actorUserId !== null && $actorUserId < 1) {
            throw new \InvalidArgumentException('Actor user ID must be positive when supplied.');
        }
        $this->connection->insert(ProjectIdentityRegistrySchema::TABLE, [
            'schema_version' => ProjectIdentityRegistrySchema::VERSION,
            'project_uuid' => Uuid::fromString($uuid)->getBytes(),
            'local_project_id' => $projectId,
            'provenance_kind' => $provenance,
            'source_project_uuid' => $sourceProjectUuid === null ? null : Uuid::fromString($sourceProjectUuid)->getBytes(),
            'lifecycle_state' => self::STATE_ACTIVE,
            'created_at' => (int) floor(microtime(true) * 1000),
            'created_by_user_id' => $actorUserId,
        ], [
            'schema_version' => ParameterType::INTEGER,
            'project_uuid' => ParameterType::BINARY,
            'local_project_id' => ParameterType::INTEGER,
            'provenance_kind' => ParameterType::ASCII,
            'source_project_uuid' => $sourceProjectUuid === null ? ParameterType::NULL : ParameterType::BINARY,
            'lifecycle_state' => ParameterType::ASCII,
            'created_at' => ParameterType::INTEGER,
            'created_by_user_id' => $actorUserId === null ? ParameterType::NULL : ParameterType::INTEGER,
        ]);
    }

    private function assertProjectExists(int $projectId): void
    {
        if ($projectId < 1 || (int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylproject WHERE id = :id', ['id' => $projectId]) !== 1) {
            throw new \OutOfBoundsException('Local Project does not exist.');
        }
    }

    private function canonicalUuidV4(string $uuid): string
    {
        if ($uuid !== strtolower($uuid) || !Uuid::isValid($uuid)) {
            throw new \InvalidArgumentException('Project UUID must be canonical lower-case UUID v4 text.');
        }
        $parsed = Uuid::fromString($uuid);
        if ($parsed->toString() !== $uuid || $parsed->getVersion() !== 4) {
            throw new \InvalidArgumentException('Project UUID must be canonical lower-case UUID v4 text.');
        }

        return $uuid;
    }

    /** @param array<string, mixed> $row */
    private function hydrate(array $row): ProjectIdentity
    {
        $uuidBytes = $this->binaryValue($row['project_uuid']);
        $sourceBytes = $row['source_project_uuid'] === null ? null : $this->binaryValue($row['source_project_uuid']);

        return new ProjectIdentity(
            (int) $row['id'],
            strtolower(Uuid::fromBytes($uuidBytes)->toString()),
            $row['local_project_id'] === null ? null : (int) $row['local_project_id'],
            (string) $row['provenance_kind'],
            $sourceBytes === null ? null : strtolower(Uuid::fromBytes($sourceBytes)->toString()),
            (string) $row['lifecycle_state'],
            (int) $row['created_at'],
            $row['created_by_user_id'] === null ? null : (int) $row['created_by_user_id'],
        );
    }

    private function binaryValue(mixed $value): string
    {
        if (is_resource($value)) {
            $value = stream_get_contents($value);
        }
        if (!is_string($value) || strlen($value) !== 16) {
            throw new \UnexpectedValueException('Registry contains an invalid binary UUID.');
        }

        return $value;
    }
}
