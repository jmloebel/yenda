<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\PublicationRevisionSchemaCommand;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationRevisionRegistryReadiness;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\ProjectIdentityRegistryReadiness;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('PRAGMA foreign_keys = ON');
$connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY AUTOINCREMENT)');
$identitySchema = new ProjectIdentityRegistrySchema($connection);
$identitySchema->install();
$draftSchema = new PublicationDraftRegistrySchema($connection);
$draftSchema->install();
$identityReadiness = new ProjectIdentityRegistryReadiness($identitySchema, $connection, true);
$draftReadiness = new \App\Service\PublicationDraftRegistryReadiness($draftSchema, $identityReadiness, $connection, true);
$schema = new PublicationRevisionRegistrySchema($connection);
$results = [];
$results['disabledDoesNotRequireSchema'] = (new PublicationRevisionRegistryReadiness($schema, $draftReadiness, $connection, false))->check()['ok'];
$results['enabledWithoutSchemaFailsClosed'] = !(new PublicationRevisionRegistryReadiness($schema, $draftReadiness, $connection, true))->check()['ok'];
$first = $schema->install();
$second = $schema->install();
$results['exactInstallIsIdempotent'] = count($first['created']) === count(PublicationRevisionRegistrySchema::tables()) && $first['status']['compatible'] && $second['created'] === [];
$results['enabledExactEmptyRegistryIsHealthy'] = (new PublicationRevisionRegistryReadiness($schema, $draftReadiness, $connection, true))->check()['ok'];

$reviewedSql = (string) file_get_contents(dirname(__DIR__, 2).'/docs/sql/install-publication-revision-registry.mysql.sql');
$reviewedSql = preg_replace('/^--.*\R/m', '', $reviewedSql);
$expectedSql = implode(";\n\n", PublicationRevisionRegistrySchema::mysqlInstallStatements()).';';
$results['reviewedSqlMatchesInstaller'] = trim((string) $reviewedSql) === trim($expectedSql);

$incompatible = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$incompatible->executeStatement('CREATE TABLE yenda_publication_revision (id INTEGER PRIMARY KEY, preserve_marker TEXT)');
$incompatible->insert('yenda_publication_revision', ['id' => 1, 'preserve_marker' => 'keep']);
$incompatibleSchema = new PublicationRevisionRegistrySchema($incompatible);
$results['incompatibleTableRefusedWithoutRepair'] = (static function () use ($incompatibleSchema, $incompatible): bool {
    try { $incompatibleSchema->install(); } catch (RuntimeException) { return $incompatible->fetchOne('SELECT preserve_marker FROM yenda_publication_revision WHERE id = 1') === 'keep'; }
    return false;
})();

$command = new CommandTester(new PublicationRevisionSchemaCommand($schema, $draftSchema));
$dry = $command->execute(['--dry-run' => true]);
$unconfirmed = $command->execute(['--install' => true]);
$confirmed = $command->execute(['--install' => true, '--confirm' => 'install-yenda-publication-revisions-v1']);
$results['operatorCommandRequiresExactConfirmation'] = $dry === Command::SUCCESS && $unconfirmed === Command::INVALID && $confirmed === Command::SUCCESS;

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) { fwrite(STDERR, 'Failed Publication Revision schema assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
