<?php
declare(strict_types=1);
require dirname(__DIR__).'/fixtures/native-worker/app.php';
require dirname(__DIR__, 2).'/vendor/autoload.php';

$root = $argv[1] ?? '';
$descriptor = nativeWorkerDatabase($root);
if ($descriptor === null) throw new RuntimeException('Runner-owned socket-only database required.');
$admin = Doctrine\DBAL\DriverManager::getConnection(['driver' => 'pdo_mysql', 'user' => 'root', 'unix_socket' => $descriptor['socket'], 'charset' => 'utf8mb4']);
$server = $admin->fetchAssociative('SELECT @@datadir AS directory, @@socket AS socket, @@skip_networking AS isolated, VERSION() AS version');
if (realpath($server['directory']) !== $descriptor['directory'] || $server['socket'] !== $descriptor['socket'] || (int) $server['isolated'] !== 1) throw new RuntimeException('Database isolation failed.');
$database = 'yenda_qualification_test';
$admin->executeStatement('CREATE DATABASE '.$database.' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
$admin->executeStatement("CREATE USER 'fixture'@'localhost' IDENTIFIED BY ".$admin->quote($descriptor['password']));
$admin->executeStatement("GRANT ALL PRIVILEGES ON $database.* TO 'fixture'@'localhost'");
$fixture = nativeWorkerFixture($root); $em = $fixture['em']; $connection = $em->getConnection();
$construct = static function ($em, bool $docker = false) {
    $c = $em->getConnection();
    return new App\Service\NativeInstallationInitializer($em, new App\Service\LegacyBaseSchemaInstaller($em, dirname(__DIR__, 2).'/resources/schema/yenda-legacy-v1.mysql.sql'),
        new App\Service\InitialProjectSeed($em, new App\Service\LegacyProjectUpgrade()), new App\Service\ProjectIdentityRegistrySchema($c),
        new App\Service\PublicationDraftRegistrySchema($c), new App\Service\PublicationRevisionRegistrySchema($c), new App\Service\PublicationArtifactRegistrySchema($c),
        new App\Service\ResearchAssistanceRegistrySchema($c), new Psr\Log\NullLogger(), dirname(__DIR__, 2).'/migrations', $docker);
};
$installer = $construct($em);
$identity = ['firstName' => 'Ada', 'lastName' => 'Researcher', 'email' => 'native@example.test', 'projectTitle' => 'Native research', 'defaultLanguage' => 'de', 'additionalLanguages' => ['en', 'en', 'de']];
$password = 'Native-fixture-only-2026';
$checks = [];
$refuses = static function (callable $run): bool { try { $run(); return false; } catch (DomainException) { return true; } };
try {
    $checks['read-only inspection sees the empty selected database'] = $installer->inspect() === ['database' => $database, 'empty' => true, 'objects' => ['tables' => 0, 'routines' => 0, 'triggers' => 0, 'events' => 0]];
    $command = new App\Command\InitializeNativeInstallationCommand($installer, new Psr\Log\NullLogger());
    $app = new Symfony\Component\Console\Application(); $app->addCommand($command);
    $tester = new Symfony\Component\Console\Tester\CommandTester($command);
    $checks['default CLI inspection performs no schema mutation'] = $tester->execute([]) === 0 && $installer->inspect()['empty'];
    $checks['wrong database and confirmation refuse without DDL'] = $refuses(fn () => $installer->initialize('another_db', 'INITIALIZE EMPTY DATABASE another_db', $identity, $password))
        && $refuses(fn () => $installer->initialize($database, 'YES', $identity, $password)) && $installer->inspect()['empty'];
    $checks['invalid password and metadata refuse before DDL'] = $refuses(fn () => $installer->initialize($database, 'INITIALIZE EMPTY DATABASE '.$database, $identity, 'short'))
        && $refuses(fn () => $installer->initialize($database, 'INITIALIZE EMPTY DATABASE '.$database, [...$identity, 'defaultLanguage' => '../unsafe'], $password)) && $installer->inspect()['empty'];
    $checks['missing noninteractive password refuses before DDL'] = $tester->execute(['--apply' => true, '--database' => $database, '--confirm' => 'INITIALIZE EMPTY DATABASE '.$database], ['interactive' => false]) !== 0 && $installer->inspect()['empty'];
    $checks['Docker mode refuses native initialization'] = $refuses(fn () => $construct($em, true)->inspect());
    $admin->executeStatement("CREATE USER 'runtime_probe'@'localhost' IDENTIFIED BY ".$admin->quote($descriptor['password']));
    $admin->executeStatement("GRANT SELECT, INSERT, UPDATE, DELETE ON $database.* TO 'runtime_probe'@'localhost'");
    $runtimeConnection = Doctrine\DBAL\DriverManager::getConnection([...$connection->getParams(), 'user' => 'runtime_probe']);
    $runtimeEm = new Doctrine\ORM\EntityManager($runtimeConnection, $em->getConfiguration());
    $checks['limited runtime authority cannot certify an empty inventory'] = $refuses(fn () => $construct($runtimeEm)->inspect());
    $runtimeConnection->close();
    $connection->executeStatement('CREATE VIEW native_probe AS SELECT 1 AS sentinel');
    $checks['a view makes the database nonempty'] = !$installer->inspect()['empty'] && $refuses(fn () => $installer->initialize($database, 'INITIALIZE EMPTY DATABASE '.$database, $identity, $password));
    $connection->executeStatement('DROP VIEW native_probe');
    $connection->executeStatement('CREATE PROCEDURE native_probe() SELECT 1');
    $checks['a routine makes the database nonempty'] = !$installer->inspect()['empty'];
    $connection->executeStatement('DROP PROCEDURE native_probe');
    $lock = 'yenda-initialize-'.substr(hash('sha256', $database), 0, 40);
    $admin->fetchOne('SELECT GET_LOCK(:name, 0)', ['name' => $lock]);
    $checks['concurrent initialization refuses before DDL'] = $refuses(fn () => $installer->initialize($database, 'INITIALIZE EMPTY DATABASE '.$database, $identity, $password)) && $installer->inspect()['empty'];
    $admin->fetchOne('SELECT RELEASE_LOCK(:name)', ['name' => $lock]);
    $tester->setInputs([$password, $password]);
    $checks['interactive CLI creates the first installation with hidden password confirmation'] = $tester->execute([
        '--apply' => true, '--database' => $database, '--confirm' => 'INITIALIZE EMPTY DATABASE '.$database,
        '--first-name' => $identity['firstName'], '--last-name' => $identity['lastName'], '--email' => $identity['email'],
        '--project-title' => $identity['projectTitle'], '--language' => 'de', '--additional-language' => ['en', 'en', 'de'],
    ], ['interactive' => true]) === 0;
    $credential = $connection->fetchAssociative('SELECT username,salt,passwordhash FROM yluser');
    $checks['new native installation creates one valid legacy Sysop credential'] = $credential['username'] === 'sysop'
        && hash_equals($credential['passwordhash'], hash('sha256', $credential['salt'].$password)) && $credential['passwordhash'] !== $password;
    $checks['shared seed creates one project and two unique languages'] = (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject') === 1
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM yllanguage') === 2 && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylgroup') === 2
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylrole') === 1;
    $checks['all optional registries are installed without enabling features'] = count(array_diff(App\Service\DockerSchemaExtensionInstaller::tables(), $connection->createSchemaManager()->listTableNames())) === 0
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM doctrine_migration_versions') === 1 && getenv('YENDA_DOCKER_MODE') === '0';
    $before = $connection->fetchAllAssociative('SELECT * FROM yluser');
    $checks['repeat initialization never resets credentials or project data'] = $refuses(fn () => $installer->initialize($database, 'INITIALIZE EMPTY DATABASE '.$database, $identity, 'another-password-2026'))
        && $before === $connection->fetchAllAssociative('SELECT * FROM yluser') && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject') === 1;
    $checks['password is absent from command output'] = !str_contains($tester->getDisplay(), $password);
    echo json_encode(['serverVersion' => $server['version'], 'checks' => $checks], JSON_THROW_ON_ERROR).PHP_EOL;
} finally { $fixture['kernel']->shutdown(); }
