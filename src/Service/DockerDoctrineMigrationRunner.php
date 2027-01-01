<?php

declare(strict_types=1);

namespace App\Service;

use App\Migration\DockerAutomaticMigration;
use Doctrine\DBAL\Connection;
use Doctrine\Migrations\Configuration\Configuration;
use Doctrine\Migrations\Configuration\Connection\ExistingConnection;
use Doctrine\Migrations\Configuration\Migration\ExistingConfiguration;
use Doctrine\Migrations\DependencyFactory;
use Doctrine\Migrations\MigratorConfiguration;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Executes only committed, versioned Doctrine migrations in Docker mode. */
final class DockerDoctrineMigrationRunner
{
    public const METADATA_TABLE = 'doctrine_migration_versions';

    public function __construct(
        private readonly Connection $connection,
        private readonly LoggerInterface $logger,
        #[Autowire('%kernel.project_dir%/migrations')]
        private readonly string $migrationDirectory,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')]
        private readonly bool $dockerMode = false,
    ) {}

    /** @return array{installed:bool,compatible:bool,complete:bool,latest:string,current:string,pending:int,errors:list<string>} */
    public function status(): array
    {
        $latest = '';
        try {
            if (!is_dir($this->migrationDirectory) || is_link($this->migrationDirectory) || !is_readable($this->migrationDirectory)) {
                throw new \RuntimeException('The embedded Doctrine migration directory is unavailable.');
            }
            $factory = $this->factory();
            $latestVersion = $factory->getVersionAliasResolver()->resolveVersionAlias('latest');
            $latest = (string) $latestVersion;
            $plan = $factory->getMigrationPlanCalculator()->getPlanUntilVersion($latestVersion);
            $planErrors = $this->automaticPlanErrors($plan->getItems());
            if (!$this->connection->createSchemaManager()->tablesExist([self::METADATA_TABLE])) {
                return [
                    'installed' => false,
                    'compatible' => $planErrors === [],
                    'complete' => false,
                    'latest' => $latest,
                    'current' => 'unversioned',
                    'pending' => count($plan),
                    'errors' => $planErrors,
                ];
            }

            $unavailable = $factory->getMigrationStatusCalculator()->getExecutedUnavailableMigrations();
            $executed = $factory->getMetadataStorage()->getExecutedMigrations()->getItems();
            $current = $executed === [] ? 'unversioned' : (string) end($executed)->getVersion();
            $errors = $planErrors;
            if (count($unavailable) !== 0) {
                $errors[] = 'The database records a Doctrine migration not shipped by this image.';
            }

            return [
                'installed' => true,
                'compatible' => $errors === [],
                'complete' => $errors === [] && count($plan) === 0 && $current === $latest,
                'latest' => $latest,
                'current' => $current,
                'pending' => count($plan),
                'errors' => $errors,
            ];
        } catch (\Throwable $exception) {
            return [
                'installed' => false,
                'compatible' => false,
                'complete' => false,
                'latest' => $latest,
                'current' => 'unknown',
                'pending' => 0,
                'errors' => ['Doctrine migration inspection failed: '.$exception->getMessage()],
            ];
        }
    }

    /** @return array{executed:int,current:string} */
    public function migrate(): array
    {
        if (!$this->dockerMode) {
            throw new \LogicException('Automatic Doctrine migrations are available only in Docker mode.');
        }
        if (!is_dir($this->migrationDirectory) || is_link($this->migrationDirectory) || !is_readable($this->migrationDirectory)) {
            throw new \RuntimeException('The embedded Doctrine migration directory is unavailable.');
        }

        $preflight = $this->status();
        if (!$preflight['compatible']) {
            throw new \RuntimeException('Doctrine migration preflight refused automatic execution. '.implode(' ', $preflight['errors']));
        }

        $factory = $this->factory();
        $factory->getMetadataStorage()->ensureInitialized();
        if (count($factory->getMigrationStatusCalculator()->getExecutedUnavailableMigrations()) !== 0) {
            throw new \RuntimeException('The database records a Doctrine migration not shipped by this image.');
        }

        $latest = $factory->getVersionAliasResolver()->resolveVersionAlias('latest');
        $plan = $factory->getMigrationPlanCalculator()->getPlanUntilVersion($latest);
        $executed = count($plan);
        if ($executed > 0) {
            foreach ($plan->getItems() as $item) {
                $migration = $item->getMigration();
                if (!$migration instanceof DockerAutomaticMigration || !$migration->isBackwardCompatible()) {
                    throw new \RuntimeException(sprintf(
                        'Migration %s is not approved for automatic, rollback-compatible Docker execution.',
                        $item->getVersion(),
                    ));
                }
            }
            $configuration = (new MigratorConfiguration())
                ->setAllOrNothing(true)
                ->setNoMigrationException(false);
            $factory->getMigrator()->migrate($plan, $configuration);
        }

        $remaining = $factory->getMigrationPlanCalculator()->getPlanUntilVersion($latest);
        if (count($remaining) !== 0
            || count($factory->getMigrationStatusCalculator()->getExecutedUnavailableMigrations()) !== 0
        ) {
            throw new \RuntimeException('Doctrine migration verification did not reach the embedded latest version.');
        }

        $status = $this->status();
        if (!$status['complete']) {
            throw new \RuntimeException('Doctrine migration status did not verify the embedded latest version. '.implode(' ', $status['errors']));
        }

        return ['executed' => $executed, 'current' => (string) $latest];
    }

    private function factory(): DependencyFactory
    {
        $configuration = new Configuration();
        $configuration->addMigrationsDirectory('DoctrineMigrations', $this->migrationDirectory);
        $configuration->setAllOrNothing(true);

        return DependencyFactory::fromConnection(
            new ExistingConfiguration($configuration),
            new ExistingConnection($this->connection),
            $this->logger,
        );
    }

    /** @param list<\Doctrine\Migrations\Metadata\MigrationPlan> $items @return list<string> */
    private function automaticPlanErrors(array $items): array
    {
        $errors = [];
        foreach ($items as $item) {
            $migration = $item->getMigration();
            if (!$migration instanceof DockerAutomaticMigration || !$migration->isBackwardCompatible()) {
                $errors[] = sprintf('Migration %s is not approved for automatic, rollback-compatible Docker execution.', $item->getVersion());
            }
        }
        return $errors;
    }
}
