<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\YLUser;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\ORM\EntityManagerInterface;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Explicit CLI-only creation of a new native installation; never an upgrade/reset. */
final class NativeInstallationInitializer
{
    public function __construct(
        private readonly EntityManagerInterface $entityManager,
        private readonly LegacyBaseSchemaInstaller $base,
        private readonly InitialProjectSeed $seed,
        private readonly ProjectIdentityRegistrySchema $identities,
        private readonly PublicationDraftRegistrySchema $drafts,
        private readonly PublicationRevisionRegistrySchema $revisions,
        private readonly PublicationArtifactRegistrySchema $artifacts,
        private readonly ResearchAssistanceRegistrySchema $assistance,
        private readonly LoggerInterface $logger,
        #[Autowire('%kernel.project_dir%/migrations')] private readonly string $migrationDirectory,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')] private readonly bool $dockerMode = false,
    ) {}

    /** Read-only inventory; ignores no objects through Doctrine schema filters. */
    public function inspect(): array
    {
        if ($this->dockerMode) throw new \DomainException('Use the Docker installation wizard for a Docker installation.');
        $connection = $this->entityManager->getConnection();
        if (!$connection->getDatabasePlatform() instanceof AbstractMySQLPlatform) {
            throw new \DomainException('Native installation requires a dedicated MySQL/MariaDB database.');
        }
        $database = $connection->fetchOne('SELECT DATABASE()');
        if (!is_string($database) || !preg_match('/^[a-zA-Z0-9_]{1,64}$/D', $database)
            || in_array(strtolower($database), ['mysql', 'sys', 'information_schema', 'performance_schema'], true)) {
            throw new \DomainException('Select a dedicated application database with an alphanumeric/underscore name.');
        }
        // A partially privileged account can see only part of information_schema.
        // Require full schema ownership for this one-time installer, so hidden
        // views/routines/events cannot make an occupied database look empty.
        $completeVisibility = false;
        foreach ($connection->fetchFirstColumn('SHOW GRANTS') as $grant) {
            if (preg_match('/^GRANT ALL PRIVILEGES ON (?:`'.preg_quote($database, '/').'`|\*)\.\* TO /i', (string) $grant)) $completeVisibility = true;
        }
        if (!$completeVisibility) throw new \DomainException('Use a temporary installer account with ALL PRIVILEGES on this database to prove complete inventory visibility. The runtime account must remain data-only.');
        $objects = [];
        foreach (['TABLES' => 'TABLE_SCHEMA', 'ROUTINES' => 'ROUTINE_SCHEMA', 'TRIGGERS' => 'TRIGGER_SCHEMA', 'EVENTS' => 'EVENT_SCHEMA'] as $table => $column) {
            $objects[strtolower($table)] = (int) $connection->fetchOne('SELECT COUNT(*) FROM information_schema.'.$table.' WHERE '.$column.' = :database', ['database' => $database]);
        }
        return ['database' => $database, 'empty' => array_sum($objects) === 0, 'objects' => $objects];
    }

    /** @param array<string,mixed> $identity @return array{userId:int,projectId:int} */
    public function initialize(string $database, string $confirmation, array $identity, #[\SensitiveParameter] string $password): array
    {
        $inspection = $this->inspect();
        if ($database !== $inspection['database'] || $confirmation !== 'INITIALIZE EMPTY DATABASE '.$database || !$inspection['empty']) {
            throw new \DomainException('Exact database confirmation and a completely empty database are required. Existing installations cannot be initialized.');
        }
        $payload = $this->payload($identity, $password);
        $connection = $this->entityManager->getConnection();
        $lock = 'yenda-initialize-'.substr(hash('sha256', $database), 0, 40);
        if ((int) $connection->fetchOne('SELECT GET_LOCK(:name, 0)', ['name' => $lock]) !== 1) {
            throw new \DomainException('Another initialization is active. No changes were made by this command.');
        }
        try {
            if (!$this->inspect()['empty']) throw new \DomainException('The database is no longer empty; initialization refused.');
            $this->base->install();
            // Reuse the exact reviewed registry/migration engines only after
            // native empty-database admission. This does not enable Docker mode
            // or weaken the normal native startup/deploy schema prohibition.
            $extensions = new DockerSchemaExtensionInstaller($this->identities, $this->drafts, $this->revisions, $this->artifacts, $this->assistance, true);
            $migrations = new DockerDoctrineMigrationRunner($connection, $this->logger, $this->migrationDirectory, true);
            $extensions->installAll();
            $migrations->migrate();
            $result = $this->seed->create($payload);
            if ($this->base->inspect()['state'] !== 'complete' || !$extensions->status()['complete'] || !$migrations->status()['complete']) {
                throw new \RuntimeException('The new installation did not pass final validation.');
            }
            return $result;
        } finally {
            $connection->fetchOne('SELECT RELEASE_LOCK(:name)', ['name' => $lock]);
        }
    }

    private function payload(array $identity, #[\SensitiveParameter] string $password): array
    {
        foreach (['firstName' => 100, 'lastName' => 100, 'projectTitle' => 255] as $field => $limit) {
            if (!is_string($identity[$field] ?? null) || trim($identity[$field]) === '' || mb_strlen($identity[$field]) > $limit) {
                throw new \DomainException('A valid first name, last name and Project title are required.');
            }
        }
        if (!is_string($identity['email'] ?? null) || strlen($identity['email']) > 254 || !filter_var($identity['email'], FILTER_VALIDATE_EMAIL)
            || strlen($password) < 12 || strlen($password) > 1024 || str_contains($password, "\0")) {
            throw new \DomainException('Supply a valid email and a password of 12–1024 bytes without NUL characters.');
        }
        $default = $identity['defaultLanguage'] ?? 'en';
        $additional = $identity['additionalLanguages'] ?? [];
        if (!is_string($default) || !is_array($additional) || count($additional) > 20) throw new \DomainException('Invalid Project languages.');
        foreach ([$default, ...$additional] as $language) {
            if (!is_string($language) || !preg_match('/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/D', $language)) throw new \DomainException('Invalid Project language code.');
        }
        $user = new YLUser($identity['firstName'], $identity['lastName'], $identity['email'], 'sysop', $password);
        return [...$identity, 'defaultLanguage' => $default, 'additionalLanguages' => array_values(array_unique(array_diff($additional, [$default]))),
            'passwordSalt' => $user->getSalt(), 'passwordHash' => $user->getPasswordHash()];
    }
}
