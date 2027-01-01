<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\ResearchAssistanceSchemaCommand;
use App\Service\ResearchAssistanceRegistryReadiness;
use App\Service\ResearchAssistanceRegistrySchema;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$results = [];
$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('PRAGMA foreign_keys = ON');
$schema = new ResearchAssistanceRegistrySchema($connection);
$results['disabledWithoutSchemaLeavesLegacyStartupHealthy'] = (new ResearchAssistanceRegistryReadiness($schema, $connection, false))->check()['ok'];
$results['enabledWithoutSchemaFailsClosed'] = !(new ResearchAssistanceRegistryReadiness($schema, $connection, true))->check()['ok'];

$first = $schema->install();
$second = $schema->install();
$sqliteIndexes = array_map('strtolower', $connection->fetchFirstColumn("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'IDX_yenda_assistance_%' ORDER BY name"));
$results['exactInstallIsCompatibleAndIdempotent'] = count($first['created']) === 3
    && $first['status']['compatible']
    && $second['created'] === []
    && $second['status']['compatible'];
$results['sqliteContractIncludesAllRequiredIndexes'] = $sqliteIndexes === [
    'idx_yenda_assistance_event_suggestion',
    'idx_yenda_assistance_requester_state',
    'idx_yenda_assistance_state_expiry',
    'idx_yenda_assistance_target_state',
];
$results['enabledEmptyRegistryIsHealthy'] = (new ResearchAssistanceRegistryReadiness($schema, $connection, true))->check()['ok'];

$reviewedSql = (string) file_get_contents(dirname(__DIR__, 2).'/docs/sql/install-research-assistance-registry.mysql.sql');
$reviewedSql = preg_replace('/^--.*\R/m', '', $reviewedSql);
$expectedSql = implode(";\n\n", ResearchAssistanceRegistrySchema::mysqlInstallStatements()).';';
$results['reviewedSqlMatchesExecutableInstaller'] = trim((string) $reviewedSql) === trim($expectedSql);
$results['reviewedSqlIsAdditiveOnly'] = preg_match('/(?:\A|;)\s*(?:ALTER|UPDATE|DELETE|DROP|TRUNCATE)\b/i', $reviewedSql) !== 1;

$incompatible = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$incompatible->executeStatement('CREATE TABLE yenda_assistance_project_task (project_id INTEGER PRIMARY KEY, preserve_marker TEXT)');
$incompatible->insert('yenda_assistance_project_task', ['project_id' => 4, 'preserve_marker' => 'keep']);
$incompatibleSchema = new ResearchAssistanceRegistrySchema($incompatible);
$results['partialOrIncompatibleTablesAreNeverRepaired'] = (static function () use ($incompatibleSchema, $incompatible): bool {
    try {
        $incompatibleSchema->install();
    } catch (RuntimeException) {
        return $incompatible->fetchOne('SELECT preserve_marker FROM yenda_assistance_project_task WHERE project_id = 4') === 'keep';
    }
    return false;
})();

$commandConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$commandConnection->executeStatement('PRAGMA foreign_keys = ON');
$commandSchema = new ResearchAssistanceRegistrySchema($commandConnection);
$tester = new CommandTester(new ResearchAssistanceSchemaCommand($commandSchema));
$dryRun = $tester->execute(['--dry-run' => true]);
$unconfirmed = $tester->execute(['--install' => true]);
$wrong = $tester->execute(['--install' => true, '--confirm' => 'yes']);
$installed = $tester->execute(['--install' => true, '--confirm' => 'install-yenda-research-assistance-v1']);
$rerun = $tester->execute(['--install' => true, '--confirm' => 'install-yenda-research-assistance-v1']);
$results['operatorInstallRequiresExactConfirmation'] = $dryRun === Command::SUCCESS
    && $unconfirmed === Command::INVALID
    && $wrong === Command::INVALID
    && $installed === Command::SUCCESS
    && $rerun === Command::SUCCESS
    && $commandSchema->status()['compatible'];

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed Research assistance schema assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}

echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
