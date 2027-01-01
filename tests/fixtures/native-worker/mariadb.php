<?php
declare(strict_types=1);

require __DIR__.'/app.php';
require_once dirname(__DIR__, 3).'/vendor/autoload.php';

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;
use App\Service\DockerSchemaExtensionInstaller;
use App\Service\DockerDoctrineMigrationRunner;

$root = $argv[1] ?? '';
$phase = $argv[2] ?? '';
putenv('YENDA_NATIVE_WORKER_DATABASE=mariadb');
$data = nativeWorkerDatabase($root);
if ($data === null) { throw new RuntimeException('The private MariaDB test descriptor is required.'); }

function qualificationCheck(bool $passed, string $message): void
{
    if (!$passed) { throw new RuntimeException($message); }
}

function qualificationSchemas(Connection $connection, bool $docker = true): array
{
    return [new DockerSchemaExtensionInstaller(
        new App\Service\ProjectIdentityRegistrySchema($connection), new App\Service\PublicationDraftRegistrySchema($connection),
        new App\Service\PublicationRevisionRegistrySchema($connection), new App\Service\PublicationArtifactRegistrySchema($connection),
        new App\Service\ResearchAssistanceRegistrySchema($connection), $docker,
    ), new DockerDoctrineMigrationRunner($connection, new Psr\Log\NullLogger(), dirname(__DIR__, 3).'/migrations', $docker)];
}

/** Hash all authoritative legacy tables (including join tables/keyvaluepair), never print their contents. */
function qualificationFingerprint(Connection $connection, array $tables): array
{
    sort($tables, SORT_STRING);
    $schema = []; $content = []; $rows = 0;
    foreach ($tables as $table) {
        $quoted = $connection->quoteIdentifier($table);
        $ddl = $connection->fetchAssociative('SHOW CREATE TABLE '.$quoted);
        $schema[$table] = array_values($ddl)[1];
        $records = array_map(static fn ($record) => hash('sha256', serialize($record)), $connection->fetchAllAssociative('SELECT * FROM '.$quoted));
        sort($records, SORT_STRING); $rows += count($records); $content[$table] = $records;
    }
    return ['schemaSha256' => hash('sha256', serialize($schema)), 'dataSha256' => hash('sha256', serialize($content)), 'tables' => count($tables), 'rows' => $rows];
}

if ($phase === 'outage') {
    $fixture = nativeWorkerFixture($root);
    $refused = false;
    try { $fixture['em']->getConnection()->fetchOne('SELECT 1'); } catch (Doctrine\DBAL\Exception\ConnectionException) { $refused = true; }
    qualificationCheck($refused, 'Database outage must fail without a SQLite/other-server fallback.');
    echo json_encode(['outageRefused' => true]).PHP_EOL;
    exit;
}

// Administrative authority exists only inside this newly created, private,
// socket-only daemon. Prove the server's actual directory and network state.
$admin = DriverManager::getConnection(['driver' => 'pdo_mysql', 'user' => 'root', 'unix_socket' => $data['socket'], 'charset' => 'utf8mb4']);
$server = $admin->fetchAssociative('SELECT @@datadir AS directory, @@socket AS socket, @@skip_networking AS isolated, VERSION() AS version');
qualificationCheck(realpath($server['directory']) === $data['directory'] && $server['socket'] === $data['socket'] && (int) $server['isolated'] === 1, 'Database ownership/isolation check failed.');
qualificationCheck($admin->getDatabasePlatform() instanceof Doctrine\DBAL\Platforms\MariaDBPlatform, 'An actual MariaDB platform is required.');
if ($phase === 'ping') { echo "ready\n"; exit; }

if ($phase === 'prepare') {
    foreach (['yenda_qualification_test', 'yenda_qualification_fresh', 'yenda_qualification_bad', 'yenda_qualification_unapproved'] as $name) {
        $admin->executeStatement('CREATE DATABASE '.$name.' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    }
    $admin->executeStatement("CREATE USER 'fixture'@'localhost' IDENTIFIED BY ".$admin->quote($data['password']));
    $admin->executeStatement("GRANT ALL PRIVILEGES ON yenda_qualification_test.* TO 'fixture'@'localhost'");
    $fixture = nativeWorkerFixture($root, true);
    $connection = $fixture['em']->getConnection();
    qualificationCheck($connection->fetchOne('SELECT value FROM keyvaluepair WHERE keyname = ?', ['default.title'])
        === "{#}literal{#}<p>Ägypten — 𓀀<br>  unverändert</p>\n", 'Literal HTML, whitespace and four-byte Unicode must be stored exactly.');
    qualificationCheck($connection->fetchOne('SELECT polygons FROM yllayer')
        === 'R;0.1000#0.2000;0.6000#0.2000;0.6000#0.7000;0.1000#0.7000', 'The fixture must preserve exact raw polygon precision.');
    $legacyTables = array_values(array_filter($connection->createSchemaManager()->listTableNames(), static fn ($table) => !str_starts_with($table, 'yenda_') && $table !== 'doctrine_migration_versions'));
    $before = qualificationFingerprint($connection, $legacyTables);
    qualificationCheck($before['rows'] > 10 && $before['tables'] > 10, 'Legacy continuity fixture must contain real entity/metadata/geometry rows.');
    [$installer, $migrations] = qualificationSchemas($connection);
    $installed = $installer->installAll(); $migration = $migrations->migrate();
    qualificationCheck($installed['created'] === 3 && $migration['executed'] === 1, 'Upgrade must install the absent assistance profile and versioned baseline.');
    qualificationCheck($installer->status()['complete'] && $migrations->status()['complete'], 'Real MariaDB schema must verify immediately after upgrade.');
    qualificationCheck($before === qualificationFingerprint($connection, $legacyTables), 'Upgrade changed authoritative data or legacy DDL.');
    $allBefore = qualificationFingerprint($connection, $connection->createSchemaManager()->listTableNames());
    qualificationCheck($installer->installAll()['created'] === 0 && $migrations->migrate()['executed'] === 0, 'Repeat upgrade must be a no-op.');
    qualificationCheck($allBefore === qualificationFingerprint($connection, $connection->createSchemaManager()->listTableNames()), 'Repeat upgrade changed persistent state.');

    $refused = 0;
    foreach (qualificationSchemas($connection, false) as $native) {
        try { $native instanceof DockerSchemaExtensionInstaller ? $native->installAll() : $native->migrate(); }
        catch (LogicException) { ++$refused; }
    }
    qualificationCheck($refused === 2, 'Native deployment must not gain automatic schema authority.');
    $fixture['kernel']->shutdown();

    $admin->executeStatement('USE yenda_qualification_fresh');
    [$fresh, $freshMigrations] = qualificationSchemas($admin);
    qualificationCheck($fresh->installAll()['created'] > 3 && $freshMigrations->migrate()['executed'] === 1 && $fresh->status()['complete'], 'Fresh install must provide all five additive profiles, independently of feature flags.');
    $admin->executeStatement('USE yenda_qualification_bad');
    $admin->executeStatement('CREATE TABLE yenda_publication_revision (id INTEGER PRIMARY KEY)');
    $badBefore = qualificationFingerprint($admin, $admin->createSchemaManager()->listTableNames());
    $badRefused = false;
    try { qualificationSchemas($admin)[0]->installAll(); } catch (RuntimeException) { $badRefused = true; }
    qualificationCheck($badRefused && $badBefore === qualificationFingerprint($admin, $admin->createSchemaManager()->listTableNames()), 'Partial/incompatible registry must refuse without an earlier-profile mutation.');
    $admin->executeStatement('USE yenda_qualification_unapproved');
    $unapproved = new DockerDoctrineMigrationRunner($admin, new Psr\Log\NullLogger(), dirname(__DIR__).'/docker/unapproved-migrations', true);
    $unapprovedRefused = false;
    try { $unapproved->migrate(); } catch (RuntimeException) { $unapprovedRefused = true; }
    qualificationCheck($unapprovedRefused && $admin->createSchemaManager()->listTableNames() === [], 'Unapproved migration must not create tables or its custody marker.');

    // Workers and all later application boots receive DML only, as on native production.
    $admin->executeStatement("REVOKE ALL PRIVILEGES ON yenda_qualification_test.* FROM 'fixture'@'localhost'");
    $admin->executeStatement("GRANT SELECT, INSERT, UPDATE, DELETE ON yenda_qualification_test.* TO 'fixture'@'localhost'");
    file_put_contents($root.'/continuity.json', json_encode(['tables' => $legacyTables, 'before' => $before], JSON_THROW_ON_ERROR));
    echo json_encode(['mariadbVersion' => $server['version'], 'isolation' => 'owned Unix socket; TCP disabled', 'upgradeTablesCreated' => $installed['created'],
        'baselineMigrationsExecuted' => $migration['executed'], 'allFiveProfilesVerified' => true, 'idempotent' => true,
        'legacyUnchanged' => $before, 'nativeAutomaticMigrationRefused' => true, 'incompatibleProfileRefusedWithoutMutation' => true,
        'unapprovedMigrationRefusedWithoutMutation' => true], JSON_THROW_ON_ERROR).PHP_EOL;
} elseif ($phase === 'verify') {
    $fixture = nativeWorkerFixture($root);
    $connection = $fixture['em']->getConnection();
    $saved = json_decode(file_get_contents($root.'/continuity.json'), true, 32, JSON_THROW_ON_ERROR);
    qualificationCheck($saved['before'] === qualificationFingerprint($connection, $saved['tables']), 'Worker/restart changed legacy rows, metadata, polygons or schema.');
    [$installer, $migrations] = qualificationSchemas($connection);
    qualificationCheck($installer->status()['complete'] && $migrations->status()['complete'], 'DML-only read inspection must remain compatible after restart.');
    $ddlRefused = false;
    try { $connection->executeStatement('CREATE TABLE forbidden_runtime_ddl (id INTEGER)'); }
    catch (Doctrine\DBAL\Exception\DriverException $failure) {
        $ddlRefused = $failure->getSQLState() === '42000' && (int) $failure->getPrevious()?->getCode() === 1142;
    }
    qualificationCheck($ddlRefused, 'Runtime account unexpectedly has DDL authority.');
    echo json_encode(['dataAndSchemaUnchanged' => true, 'runtimeDdlRefused' => true, 'schemaReadiness' => true], JSON_THROW_ON_ERROR).PHP_EOL;
} else { throw new RuntimeException('Unsupported qualification phase.'); }
