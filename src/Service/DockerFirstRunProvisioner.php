<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YL_Roles;
use Doctrine\ORM\EntityManagerInterface;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class DockerFirstRunProvisioner
{
    public function __construct(
        private readonly EntityManagerInterface $entityManager,
        private readonly LegacyBaseSchemaInstaller $schema,
        private readonly DockerSchemaExtensionInstaller $schemaExtensions,
        private readonly DockerDoctrineMigrationRunner $migrations,
        private readonly DockerInstallationStateStore $installation,
        private readonly DockerSetupRequestStore $requests,
        private readonly LegacyProjectUpgrade $projectUpgrade,
        private readonly LoggerInterface $logger,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')]
        private readonly bool $dockerMode = false,
        #[Autowire('%env(bool:YENDA_SETUP_RECOVERY_MODE)%')]
        private readonly bool $recoveryConnection = false,
        #[Autowire('%env(string:YENDA_SETUP_WEB_SECRET_DIR)%')]
        private readonly string $webSecretDirectory = '',
        #[Autowire('%env(string:YENDA_SETUP_WORKER_SECRET_DIR)%')]
        private readonly string $workerSecretDirectory = '',
        #[Autowire('%env(string:YENDA_SETUP_DATABASE_SECRET_DIR)%')]
        private readonly string $databaseSecretDirectory = '',
    ) {}

    /** Return the authoritative state after one locked reconciliation pass. */
    public function tick(): string
    {
        if (!$this->dockerMode) {
            throw new \LogicException('First-run provisioning is available only in Docker mode.');
        }

        return $this->installation->locked(function (): string {
            $state = $this->installation->read();
            $name = (string) ($state['state'] ?? DockerInstallationStateStore::INCOMPATIBLE);
            if ($name === DockerInstallationStateStore::READY) {
                $this->finalizeTemporaryAuthority();
                return $name;
            }
            if (in_array($name, [DockerInstallationStateStore::RECOVERY_REQUIRED, DockerInstallationStateStore::INCOMPATIBLE], true)) {
                return $name;
            }

            $inspection = $this->schema->inspect();
            if ($name === DockerInstallationStateStore::UNPROVISIONED) {
                if ($inspection['state'] !== 'empty') {
                    $this->writeFailureState(DockerInstallationStateStore::RECOVERY_REQUIRED, 'database_not_empty');
                    return DockerInstallationStateStore::RECOVERY_REQUIRED;
                }
                $this->installation->write([
                    'profile' => DockerInstallationStateStore::PROFILE,
                    'state' => DockerInstallationStateStore::CLAIMABLE,
                    'phase' => 'awaiting_setup',
                ]);
                return DockerInstallationStateStore::CLAIMABLE;
            }

            $hasRequest = is_file($this->installation->requestPath());
            if ($name === DockerInstallationStateStore::CLAIMABLE && !$hasRequest) {
                if ($inspection['state'] !== 'empty') {
                    $this->writeFailureState(DockerInstallationStateStore::RECOVERY_REQUIRED, 'claimable_database_changed');
                    return DockerInstallationStateStore::RECOVERY_REQUIRED;
                }
                return DockerInstallationStateStore::CLAIMABLE;
            }
            if (!$hasRequest) {
                $this->writeFailureState(DockerInstallationStateStore::RECOVERY_REQUIRED, 'setup_request_missing');
                return DockerInstallationStateStore::RECOVERY_REQUIRED;
            }

            return $this->provision();
        });
    }

    private function provision(): string
    {
        $correlationID = bin2hex(random_bytes(16));
        $phase = 'validate_request';
        try {
            $request = $this->requests->read();
            $payload = $this->validatedPayload($request['payload']);
            $this->installation->write([
                'profile' => DockerInstallationStateStore::PROFILE,
                'state' => DockerInstallationStateStore::PROVISIONING,
                'phase' => 'installing',
                'requestId' => $request['requestId'],
            ]);

            $inspection = $this->schema->inspect();
            $phase = 'base_schema';
            if ($inspection['state'] === 'empty') {
                if ($this->recoveryConnection) {
                    throw new \RuntimeException('Recovery connection cannot install the canonical schema.');
                }
                $this->schema->install();
            } elseif ($inspection['state'] !== 'complete') {
                throw new \RuntimeException('First-run database is partial or incompatible.');
            }

            // A new self-hosted installation receives the complete reviewed
            // additive schema surface even while every optional feature stays
            // disabled. Enabling a feature later therefore never exposes a
            // half-installed application.
            $phase = 'schema_extensions';
            $extensions = $this->schemaExtensions->installAll();
            $phase = 'doctrine_migrations';
            $migration = $this->migrations->migrate();

            $phase = 'initial_records';
            $seed = $this->seedSummary();
            if ($seed['users'] === 0 && $seed['projects'] === 0) {
                if ($this->recoveryConnection) {
                    throw new \RuntimeException('Recovery connection cannot create first-run records.');
                }
                $this->createInitialRecords($payload);
            }
            $phase = 'verify_initial_records';
            $verified = $this->verifyInitialRecords($payload);
            $phase = 'publish_ready';
            $this->installation->write($this->readyState($verified, $extensions, $migration));
        } catch (\Throwable $exception) {
            if ($this->entityManager->getConnection()->isTransactionActive()) {
                $this->entityManager->getConnection()->rollBack();
            }
            $this->entityManager->clear();
            // Symfony's lightweight production logger prints placeholders, not
            // arbitrary context. Never interpolate an exception message/trace:
            // a database exception can contain the submitted hash or identity.
            $this->logger->error('Docker first-run provisioning failed. Reference {correlationID}; phase {phase}; exception {exceptionClass}; code {exceptionCode}.', [
                'correlationID' => $correlationID,
                'phase' => $phase,
                'exceptionClass' => $exception::class,
                'exceptionCode' => $exception->getCode(),
                'exception' => $exception,
            ]);
            $clean = false;
            try { $clean = !$this->recoveryConnection && $this->schema->cleanupEmptyAttempt(); } catch (\Throwable) {}
            try { $this->requests->remove(); } catch (\Throwable) {}
            $this->writeFailureState(
                $clean ? DockerInstallationStateStore::CLAIMABLE : DockerInstallationStateStore::RECOVERY_REQUIRED,
                $clean ? 'setup_failed_retryable' : 'setup_recovery_required',
                $correlationID,
            );

            return $clean ? DockerInstallationStateStore::CLAIMABLE : DockerInstallationStateStore::RECOVERY_REQUIRED;
        }

        try {
            $this->finalizeTemporaryAuthority();
        } catch (\Throwable $exception) {
            // READY is durable first. A restart retries revocation using the
            // still-present credential; database health remains fail-closed.
            $this->logger->error('Docker setup authority revocation is pending. Reference {correlationID}; exception {exceptionClass}.', [
                'correlationID' => $correlationID,
                'exceptionClass' => $exception::class,
                'exception' => $exception,
            ]);
        }

        return DockerInstallationStateStore::READY;
    }

    /**
     * Explicit CLI recovery of the completed seed left by the old final-check
     * bug. Inspection is read-only; completion never installs DDL or edits rows.
     * @return array{eligible:bool,completed:bool,userId:int,projectId:int}
     */
    public function recoverCompletedSeed(string $reference, bool $complete = false): array
    {
        if (!$this->dockerMode || $this->workerSecretDirectory === ''
            || preg_match('/^[a-f0-9]{32}$/D', $reference) !== 1) {
            throw new \DomainException('Run recovery only inside the Docker setup service with its exact browser reference.');
        }
        return $this->installation->locked(function () use ($reference, $complete): array {
            $state = $this->installation->read();
            if (($state['state'] ?? '') === DockerInstallationStateStore::READY
                && ($state['recoveredSetupReference'] ?? '') === $reference) {
                if ($complete) $this->finalizeTemporaryAuthority();
                return ['eligible' => true, 'completed' => true, 'userId' => (int) $state['sysopUserId'], 'projectId' => (int) $state['projectId']];
            }
            if ($this->recoveryConnection || ($state['state'] ?? '') !== DockerInstallationStateStore::RECOVERY_REQUIRED
                || ($state['failureCode'] ?? '') !== 'setup_recovery_required'
                || ($state['correlationId'] ?? '') !== $reference
                || !is_file($this->workerSecretDirectory.'/database-password')) {
                throw new \DomainException('The recorded failed setup/reference or temporary setup authority does not match; no state was changed.');
            }
            $extensions = $this->schemaExtensions->status();
            $migration = $this->migrations->status();
            if ($this->schema->inspect()['state'] !== 'complete' || !$extensions['complete'] || !$migration['complete']) {
                throw new \DomainException('The complete legacy/additive schema and migration baseline must verify before recovery; no state was changed.');
            }
            $connection = $this->entityManager->getConnection();
            $credential = $connection->fetchAssociative('SELECT salt, passwordhash FROM yluser');
            if (!is_array($credential) || preg_match('/^[A-Za-z0-9]{32}$/D', (string) $credential['salt']) !== 1
                || preg_match('/^[a-f0-9]{64}$/D', (string) $credential['passwordhash']) !== 1) {
                throw new \DomainException('The original first-run credential cannot be verified; no state was changed.');
            }
            // A pristine seed has no research entities, annotations, memberships
            // or Publication/assistance records. Never promote an ambiguous or
            // subsequently used database merely because one Sysop exists.
            foreach (['ylbase' => 2, 'ylrole' => 1, 'ylflexmetadatarecord' => 0, 'keyvaluepair' => 0, 'ylgroup_ylbase' => 0] as $table => $count) {
                if ((int) $connection->fetchOne('SELECT COUNT(*) FROM '.$table) !== $count) {
                    throw new \DomainException('The database is not an untouched first-run seed; recovery refused without changing data.');
                }
            }
            foreach (DockerSchemaExtensionInstaller::tables() as $table) {
                if ((int) $connection->fetchOne('SELECT COUNT(*) FROM '.$table) !== 0) {
                    throw new \DomainException('Research/Publication registry records exist; recovery refused without changing data.');
                }
            }
            $project = $connection->fetchAssociative('SELECT p.id, l.languageid FROM ylproject p INNER JOIN yllanguage l ON l.id = p.DEFAULTLANGUAGE_id AND l.project_id = p.id');
            if (!is_array($project)) throw new \DomainException('The first Project language cannot be verified.');
            $title = $connection->fetchOne('SELECT title FROM ylprojectmetadata WHERE PROJECT_id = :project AND languageid = :language', ['project' => $project['id'], 'language' => $project['languageid']]);
            $languages = $connection->fetchFirstColumn('SELECT languageid FROM yllanguage WHERE project_id = :project AND languageid != :language', ['project' => $project['id'], 'language' => $project['languageid']]);
            if (!is_string($title) || trim($title) === '') throw new \DomainException('The first Project title cannot be verified.');
            $verified = $this->verifyInitialRecords(['projectTitle' => $title, 'defaultLanguage' => $project['languageid'], 'additionalLanguages' => $languages]);
            if ($complete) {
                $this->installation->write([...$this->readyState($verified, $extensions, $migration), 'recoveredSetupReference' => $reference]);
                // Identical ordering to ordinary setup: READY is durable, then
                // revoke/destroy temporary authority. Health stays closed if
                // revocation fails, and the setup worker retries that final step.
                $this->finalizeTemporaryAuthority();
                $this->logger->warning('Completed verified Docker first-run recovery. Reference {reference}.', ['reference' => $reference]);
            }
            return ['eligible' => true, 'completed' => $complete, ...$verified];
        });
    }

    /** @param array<string, mixed> $payload @return array<string, mixed> */
    private function validatedPayload(array $payload): array
    {
        foreach (['firstName', 'lastName', 'email', 'passwordSalt', 'passwordHash', 'projectTitle', 'defaultLanguage'] as $key) {
            if (!is_string($payload[$key] ?? null)) {
                throw new \RuntimeException('First-run request payload is incomplete.');
            }
        }
        if (mb_strlen($payload['firstName']) < 1 || mb_strlen($payload['firstName']) > 100
            || mb_strlen($payload['lastName']) < 1 || mb_strlen($payload['lastName']) > 100
            || filter_var($payload['email'], FILTER_VALIDATE_EMAIL) === false
            || mb_strlen($payload['projectTitle']) < 1 || mb_strlen($payload['projectTitle']) > 255
            || preg_match('/^[A-Za-z0-9]{32}$/D', $payload['passwordSalt']) !== 1
            || preg_match('/^[a-f0-9]{64}$/D', $payload['passwordHash']) !== 1
            || preg_match('/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/D', $payload['defaultLanguage']) !== 1
            || !is_array($payload['additionalLanguages'] ?? null)
        ) {
            throw new \RuntimeException('First-run request payload failed validation.');
        }
        foreach ($payload['additionalLanguages'] as $language) {
            if (!is_string($language) || preg_match('/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/D', $language) !== 1) {
                throw new \RuntimeException('First-run language payload failed validation.');
            }
        }

        return $payload;
    }

    /** @param array<string, mixed> $payload */
    private function createInitialRecords(array $payload): void
    {
        (new InitialProjectSeed($this->entityManager, $this->projectUpgrade))->create($payload);
    }

    /** @param array<string, mixed> $payload @return array{userId: int, projectId: int} */
    private function verifyInitialRecords(array $payload): array
    {
        if ($this->schema->inspect()['state'] !== 'complete') {
            throw new \RuntimeException('Canonical schema validation failed after setup.');
        }
        $connection = $this->entityManager->getConnection();
        $user = $connection->fetchAssociative('SELECT id, username FROM yluser');
        $project = $connection->fetchAssociative('SELECT id FROM ylproject');
        $summary = $this->seedSummary();
        if ($summary['users'] !== 1 || $summary['projects'] !== 1
            || !is_array($user) || strcasecmp((string) ($user['username'] ?? ''), 'sysop') !== 0
            || !is_array($project)
        ) {
            throw new \RuntimeException('First-run identity inventory is not unique.');
        }
        $userID = (int) $user['id'];
        $projectID = (int) $project['id'];
        $adminRoles = (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylrole WHERE user_id = :user AND project_id = :project AND type = :role',
            ['user' => $userID, 'project' => $projectID, 'role' => YL_Roles::ADMIN->value],
        );
        $systemGroups = (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup g INNER JOIN ylbase b ON b.id = g.id WHERE b.project_id = :project AND g.type IN (:import, :trash)',
            ['project' => $projectID, 'import' => GroupTypes::HIGROUP_IMPORT->value, 'trash' => GroupTypes::HIGROUP_TRASH->value],
        );
        $title = $connection->fetchOne(
            'SELECT title FROM ylprojectmetadata WHERE PROJECT_id = :project AND languageid = :language',
            ['project' => $projectID, 'language' => $payload['defaultLanguage']],
        );
        $languageCount = (int) $connection->fetchOne('SELECT COUNT(*) FROM yllanguage WHERE project_id = :project', ['project' => $projectID]);
        if ($adminRoles !== 1 || $systemGroups !== 2 || $title !== $payload['projectTitle']
            || $languageCount !== count($payload['additionalLanguages']) + 1
        ) {
            throw new \RuntimeException('First-run Project validation failed.');
        }

        return ['userId' => $userID, 'projectId' => $projectID];
    }

    /** @return array{users: int, projects: int} */
    private function seedSummary(): array
    {
        $connection = $this->entityManager->getConnection();

        return [
            'users' => (int) $connection->fetchOne('SELECT COUNT(*) FROM yluser'),
            'projects' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject'),
        ];
    }

    /** The ordinary and recovered setup publish the same verified installation contract. */
    private function readyState(array $verified, array $extensions, array $migration): array
    {
        return [
            'profile' => DockerInstallationStateStore::PROFILE,
            'state' => DockerInstallationStateStore::READY,
            'phase' => 'ready',
            'schemaProfile' => LegacyBaseSchemaInstaller::PROFILE,
            'schemaFingerprint' => $this->schema->fingerprint(),
            'schemaExtensionsProfile' => $extensions['profile'],
            'schemaExtensionCount' => count($extensions['extensions']),
            'doctrineMigrationVersion' => $migration['current'],
            'installedVersion' => YendaReleaseVersion::VERSION,
            'installedBuild' => YendaReleaseVersion::BUILD,
            'sysopUserId' => $verified['userId'],
            'projectId' => $verified['projectId'],
        ];
    }

    private function finalizeTemporaryAuthority(): void
    {
        if (!$this->recoveryConnection && is_file($this->workerSecretDirectory.'/database-password')) {
            $this->entityManager->getConnection()->executeStatement("DROP USER IF EXISTS 'yenda_setup'@'%'");
        }
        try { $this->requests->remove(); } catch (\Throwable) {}
        foreach ([
            $this->webSecretDirectory.'/remote-proof',
            $this->webSecretDirectory.'/request-signing-key',
            $this->workerSecretDirectory.'/request-signing-key',
            $this->workerSecretDirectory.'/database-password',
            $this->databaseSecretDirectory.'/setup-password',
        ] as $path) {
            if (is_file($path) && !@unlink($path)) {
                throw new \RuntimeException('A temporary first-run secret could not be destroyed.');
            }
        }
    }

    private function writeFailureState(string $state, string $failureCode, ?string $correlationID = null): void
    {
        $payload = [
            'profile' => DockerInstallationStateStore::PROFILE,
            'state' => $state,
            'phase' => $state === DockerInstallationStateStore::CLAIMABLE ? 'awaiting_retry' : 'recovery',
            'failureCode' => $failureCode,
        ];
        if ($correlationID !== null) { $payload['correlationId'] = $correlationID; }
        $this->installation->write($payload);
    }
}
