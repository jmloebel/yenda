<?php

declare(strict_types=1);

use App\Service\DockerDoctrineMigrationRunner;
use App\Service\DockerSchemaExtensionInstaller;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\ResearchAssistanceRegistrySchema;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;
use Psr\Log\NullLogger;

require dirname(__DIR__, 2).'/vendor/autoload.php';

/** @return array{connection:Connection,installer:DockerSchemaExtensionInstaller,migrations:DockerDoctrineMigrationRunner} */
function automaticSchemaFixture(bool $dockerMode = true): array
{
    $connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
    $installer = new DockerSchemaExtensionInstaller(
        new ProjectIdentityRegistrySchema($connection),
        new PublicationDraftRegistrySchema($connection),
        new PublicationRevisionRegistrySchema($connection),
        new PublicationArtifactRegistrySchema($connection),
        new ResearchAssistanceRegistrySchema($connection),
        $dockerMode,
    );
    $migrations = new DockerDoctrineMigrationRunner(
        $connection,
        new NullLogger(),
        dirname(__DIR__, 2).'/migrations',
        $dockerMode,
    );

    return compact('connection', 'installer', 'migrations');
}

$fixture = automaticSchemaFixture();
$first = $fixture['installer']->installAll();
$plannedMigration = $fixture['migrations']->status();
$firstMigration = $fixture['migrations']->migrate();
$second = $fixture['installer']->installAll();
$secondMigration = $fixture['migrations']->migrate();
$status = $fixture['installer']->status();
$migrationStatus = $fixture['migrations']->status();
$tables = array_map('strtolower', $fixture['connection']->createSchemaManager()->listTableNames());

$incompatible = automaticSchemaFixture();
$incompatible['connection']->executeStatement('CREATE TABLE yenda_publication_revision (id INTEGER PRIMARY KEY)');
$incompatibleRefused = false;
try {
    $incompatible['installer']->installAll();
} catch (Throwable) {
    $incompatibleRefused = true;
}
$incompatibleTables = array_map('strtolower', $incompatible['connection']->createSchemaManager()->listTableNames());

$outsideDockerRefused = false;
try {
    automaticSchemaFixture(false)['installer']->installAll();
} catch (LogicException) {
    $outsideDockerRefused = true;
}

$unapprovedConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$unapprovedRunner = new DockerDoctrineMigrationRunner(
    $unapprovedConnection,
    new NullLogger(),
    dirname(__DIR__).'/fixtures/docker/unapproved-migrations',
    true,
);
$unapprovedRefused = false;
$unapprovedStatus = $unapprovedRunner->status();
try {
    $unapprovedRunner->migrate();
} catch (RuntimeException $exception) {
    $unapprovedRefused = str_contains($exception->getMessage(), 'not approved for automatic');
}
$unapprovedTables = array_map('strtolower', $unapprovedConnection->createSchemaManager()->listTableNames());

$results = [
    'exact non-ORM table inventory matches installed profiles without trusting arbitrary prefixes' => (static function () use ($tables): bool {
        $expected = [...DockerSchemaExtensionInstaller::tables(), DockerDoctrineMigrationRunner::METADATA_TABLE];
        sort($expected); $actual = $tables; sort($actual);
        return $expected === $actual && !in_array('yenda_unreviewed_probe', $expected, true);
    })(),
    'all additive registries install independently of optional feature flags' => $first['created'] > 0
        && $status['profile'] === DockerSchemaExtensionInstaller::PROFILE
        && $status['complete']
        && count($status['extensions']) === 5,
    'Doctrine migration baseline is committed and reaches the exact latest version' => $firstMigration['executed'] === 1
        && !$plannedMigration['installed']
        && $plannedMigration['compatible']
        && $plannedMigration['pending'] === 1
        && $firstMigration['current'] === 'DoctrineMigrations\\Version20260831000000'
        && $migrationStatus['complete']
        && in_array('doctrine_migration_versions', $tables, true),
    'schema reconciliation is idempotent across container restarts' => $second['created'] === 0
        && $secondMigration['executed'] === 0
        && $secondMigration['current'] === $firstMigration['current'],
    'an incompatible existing extension fails closed before creating an earlier profile' => $incompatibleRefused
        && !in_array('yenda_project_identity', $incompatibleTables, true),
    'automatic schema mutation remains Docker-only' => $outsideDockerRefused,
    'unreviewed or rollback-incompatible Doctrine migrations fail before their SQL runs' => $unapprovedRefused
        && !$unapprovedStatus['compatible']
        && !in_array('doctrine_migration_versions', $unapprovedTables, true)
        && !in_array('forbidden_automatic_migration', $unapprovedTables, true),
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
