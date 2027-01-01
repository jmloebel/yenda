<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\PublicationDraftSchemaCommand;
use App\Service\PublicationDraftRegistryReadiness;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\ProjectIdentityRegistryReadiness;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('PRAGMA foreign_keys = ON');
$connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY AUTOINCREMENT)');
$identitySchema = new ProjectIdentityRegistrySchema($connection);
$identityReadinessDisabled = new ProjectIdentityRegistryReadiness($identitySchema, $connection, false);
$identityReadinessEnabled = new ProjectIdentityRegistryReadiness($identitySchema, $connection, true);
$draftSchema = new PublicationDraftRegistrySchema($connection);
$results = [];
$results['disabledWithoutSchemaIsUnchanged'] = (new PublicationDraftRegistryReadiness(
    $draftSchema,
    $identityReadinessDisabled,
    $connection,
    false,
))->check()['ok'];
$results['enabledWithoutIdentityOrDraftFailsClosed'] = !(new PublicationDraftRegistryReadiness(
    $draftSchema,
    $identityReadinessDisabled,
    $connection,
    true,
))->check()['ok'];
$identitySchema->install();
$results['enabledWithoutDraftSchemaFailsClosed'] = !(new PublicationDraftRegistryReadiness(
    $draftSchema,
    $identityReadinessEnabled,
    $connection,
    true,
))->check()['ok'];
$first = $draftSchema->install();
$second = $draftSchema->install();
$results['exactInstallAndIdempotence'] = count($first['created']) === count(PublicationDraftRegistrySchema::tables())
    && $first['status']['compatible']
    && $second['created'] === []
    && $second['status']['compatible'];
$results['enabledExactEmptyRegistryIsHealthy'] = (new PublicationDraftRegistryReadiness(
    $draftSchema,
    $identityReadinessEnabled,
    $connection,
    true,
))->check()['ok'];

$reviewedSql = (string) file_get_contents(dirname(__DIR__, 2).'/docs/sql/install-publication-draft-registry.mysql.sql');
$reviewedSql = preg_replace('/^--.*\R/m', '', $reviewedSql);
$expectedSql = implode(";\n\n", PublicationDraftRegistrySchema::mysqlInstallStatements()).';';
$results['reviewedSqlMatchesInstaller'] = trim((string) $reviewedSql) === trim($expectedSql);

$incompatible = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$incompatible->executeStatement('CREATE TABLE yenda_publication (id INTEGER PRIMARY KEY, preserve_marker TEXT)');
$incompatible->insert('yenda_publication', ['id' => 1, 'preserve_marker' => 'keep']);
$incompatibleSchema = new PublicationDraftRegistrySchema($incompatible);
$results['incompatibleTableRefusedWithoutRepair'] = (static function () use ($incompatibleSchema, $incompatible): bool {
    try {
        $incompatibleSchema->install();
    } catch (RuntimeException) {
        return $incompatible->fetchOne('SELECT preserve_marker FROM yenda_publication WHERE id = 1') === 'keep';
    }

    return false;
})();

$commandConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$commandConnection->executeStatement('PRAGMA foreign_keys = ON');
$commandConnection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY AUTOINCREMENT)');
$commandIdentity = new ProjectIdentityRegistrySchema($commandConnection);
$commandIdentity->install();
$commandSchema = new PublicationDraftRegistrySchema($commandConnection);
$tester = new CommandTester(new PublicationDraftSchemaCommand($commandSchema, $commandIdentity));
$dryRun = $tester->execute(['--dry-run' => true]);
$unconfirmed = $tester->execute(['--install' => true]);
$applied = $tester->execute(['--install' => true, '--confirm' => 'install-yenda-publication-drafts-v1']);
$rerun = $tester->execute(['--install' => true, '--confirm' => 'install-yenda-publication-drafts-v1']);
$results['operatorCommandRequiresBackupConfirmation'] = $dryRun === Command::SUCCESS
    && $unconfirmed === Command::INVALID
    && $applied === Command::SUCCESS
    && $rerun === Command::SUCCESS
    && $commandSchema->status()['compatible'];

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed publication draft schema assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}
echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
