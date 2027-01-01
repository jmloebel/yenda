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
$admin->executeStatement('CREATE DATABASE yenda_qualification_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
$admin->executeStatement("CREATE USER 'fixture'@'localhost' IDENTIFIED BY ".$admin->quote($descriptor['password']));
$admin->executeStatement("GRANT ALL PRIVILEGES ON yenda_qualification_test.* TO 'fixture'@'localhost'");
$admin->executeStatement("GRANT CREATE USER ON *.* TO 'fixture'@'localhost'");
$admin->executeStatement("CREATE USER 'yenda_setup'@'%'");
$fixture = nativeWorkerFixture($root);
$em = $fixture['em']; $connection = $em->getConnection();
$schema = new App\Service\LegacyBaseSchemaInstaller($em, dirname(__DIR__, 2).'/resources/schema/yenda-legacy-v1.mysql.sql');
$extensions = new App\Service\DockerSchemaExtensionInstaller(
    new App\Service\ProjectIdentityRegistrySchema($connection), new App\Service\PublicationDraftRegistrySchema($connection),
    new App\Service\PublicationRevisionRegistrySchema($connection), new App\Service\PublicationArtifactRegistrySchema($connection),
    new App\Service\ResearchAssistanceRegistrySchema($connection), true,
);
$logger = new Symfony\Component\HttpKernel\Log\Logger('warning', $root.'/setup.log');
$migrations = new App\Service\DockerDoctrineMigrationRunner($connection, $logger, dirname(__DIR__, 2).'/migrations', true);
$state = new App\Service\DockerInstallationStateStore($root.'/installation');
foreach (['installation', 'web', 'worker', 'database'] as $dir) mkdir($root.'/'.$dir, 0700);
$key = $root.'/worker/request-signing-key'; file_put_contents($key, str_repeat('a', 64)); chmod($key, 0400);
file_put_contents($root.'/worker/database-password', $descriptor['password']);
$requests = new App\Service\DockerSetupRequestStore($state, $key);
$state->write(['profile' => $state::PROFILE, 'state' => $state::CLAIMABLE]);
$requests->create([
    'firstName' => 'Ada', 'lastName' => 'Researcher', 'email' => 'setup@example.test',
    'passwordSalt' => str_repeat('A', 32), 'passwordHash' => hash('sha256', 'prepared-test-password'),
    'projectTitle' => 'First scientific Project', 'defaultLanguage' => 'de', 'additionalLanguages' => ['en'],
]);
$provisioner = new App\Service\DockerFirstRunProvisioner($em, $schema, $extensions, $migrations, $state, $requests,
    new App\Service\LegacyProjectUpgrade(), $logger, true, false, $root.'/web', $root.'/worker', $root.'/database');
try {
    $outcome = $provisioner->tick();
    $inspection = $schema->inspect();
    $checks = [
        'fresh wizard reaches READY after all additive registries and migration' => $outcome === $state::READY,
        'legacy structure still verifies alongside additive tables' => $inspection['state'] === 'complete',
        'exactly one Sysop and Project were created' => (int) $connection->fetchOne('SELECT COUNT(*) FROM yluser') === 1 && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject') === 1,
        'all five additive profiles and exact migration verify' => $extensions->status()['complete'] && $migrations->status()['complete'],
        'temporary setup authority and handoff are removed' => !is_file($key) && !is_file($state->requestPath()) && (int) $admin->fetchOne("SELECT COUNT(*) FROM mysql.user WHERE User = 'yenda_setup'") === 0,
    ];
    if ($outcome === $state::READY) {
        $fingerprint = static function () use ($connection): string {
            $tables = $connection->createSchemaManager()->listTableNames(); sort($tables);
            $rows = [];
            foreach ($tables as $table) {
                $values = array_map('serialize', $connection->fetchAllAssociative('SELECT * FROM '.$connection->quoteIdentifier($table)));
                sort($values); $rows[$table] = [array_values($connection->fetchAssociative('SHOW CREATE TABLE '.$connection->quoteIdentifier($table)))[1], $values];
            }
            return hash('sha256', serialize($rows));
        };
        $reference = str_repeat('b', 32);
        $failedState = ['profile' => $state::PROFILE, 'state' => $state::RECOVERY_REQUIRED, 'failureCode' => 'setup_recovery_required', 'correlationId' => $reference];
        $state->write($failedState);
        file_put_contents($root.'/worker/database-password', $descriptor['password']);
        file_put_contents($key, str_repeat('a', 64));
        $admin->executeStatement("CREATE USER 'yenda_setup'@'%'");
        $before = $fingerprint(); $stateBefore = file_get_contents($state->directory().'/state.json');
        $command = new Symfony\Component\Console\Tester\CommandTester(new App\Command\DockerSetupRecoverCommand($provisioner));
        $checks['wrong reference cannot recover a completed seed'] = $command->execute(['--reference' => str_repeat('c', 32)]) !== 0;
        $checks['wrong confirmation cannot modify setup'] = $command->execute(['--reference' => $reference, '--confirm' => 'YES']) !== 0;
        $checks['recovery inspection is read-only and confirms eligibility'] = $command->execute(['--reference' => $reference]) === 0
            && str_contains($command->getDisplay(), 'Eligible:') && $stateBefore === file_get_contents($state->directory().'/state.json') && $before === $fingerprint();
        $checks['explicit recovery preserves every database row including original credential hash'] = $command->execute(['--reference' => $reference, '--confirm' => 'FINISH VERIFIED SETUP '.$reference]) === 0
            && $state->read()['state'] === $state::READY && $before === $fingerprint();
        $checks['recovery revokes temporary authority and is repeatable'] = (int) $admin->fetchOne("SELECT COUNT(*) FROM mysql.user WHERE User = 'yenda_setup'") === 0
            && !is_file($key) && $command->execute(['--reference' => $reference, '--confirm' => 'FINISH VERIFIED SETUP '.$reference]) === 0 && $before === $fingerprint();
        $runtimeRecovery = new App\Service\DockerFirstRunProvisioner($em, $schema, $extensions, $migrations, $state, $requests,
            new App\Service\LegacyProjectUpgrade(), $logger, true, true, $root.'/web', $root.'/worker', $root.'/database');
        $checks['a fresh console after revocation recognizes completion without recreating authority'] = $runtimeRecovery->recoverCompletedSeed($reference, true)['completed']
            && $before === $fingerprint();

        $previousFilter = static fn (string $name): bool => false;
        $connection->getConfiguration()->setSchemaAssetsFilter($previousFilter);
        $checks['inspection sees all canonical tables and restores caller schema filters'] = $schema->inspect()['state'] === 'complete'
            && $connection->getConfiguration()->getSchemaAssetsFilter() === $previousFilter;
        $connection->getConfiguration()->setSchemaAssetsFilter(static fn (): bool => true);

        $state->write($failedState); file_put_contents($root.'/worker/database-password', $descriptor['password']);
        $beforeRefusal = $fingerprint();
        try { $runtimeRecovery->recoverCompletedSeed($reference, true); $checks['runtime-only authority cannot promote a failed seed'] = false; }
        catch (DomainException) { $checks['runtime-only authority cannot promote a failed seed'] = $state->read()['state'] === $state::RECOVERY_REQUIRED && $beforeRefusal === $fingerprint(); }
        $object = new App\Entity\legacy\YLObject(); $object->setProject($em->find(App\Entity\legacy\YLProject::class, 1));
        $em->persist($object); $em->flush(); $beforeRefusal = $fingerprint();
        $checks['research-bearing database cannot be promoted or reset by seed recovery'] = $command->execute(['--reference' => $reference, '--confirm' => 'FINISH VERIFIED SETUP '.$reference]) !== 0
            && $state->read()['state'] === $state::RECOVERY_REQUIRED && $beforeRefusal === $fingerprint();
        $em->remove($object); $em->flush();

        // Force a safe validation failure to exercise the actual production
        // logger: the reference/phase must survive without the submitted data.
        file_put_contents($key, str_repeat('a', 64));
        $state->write(['profile' => $state::PROFILE, 'state' => $state::CLAIMABLE]);
        $requests->create(['firstName' => 'PRIVATE_SENTINEL', 'lastName' => 'Researcher', 'email' => 'invalid',
            'passwordSalt' => str_repeat('A', 32), 'passwordHash' => hash('sha256', 'PRIVATE_SENTINEL'),
            'projectTitle' => 'Test', 'defaultLanguage' => 'de', 'additionalLanguages' => []]);
        $beforeRefusal = $fingerprint(); $provisioner->tick();
        $log = file_get_contents($root.'/setup.log');
        $checks['production setup log retains correlation and phase without identity/password data'] = str_contains($log, (string) $state->read()['correlationId'])
            && str_contains($log, 'phase validate_request') && str_contains($log, 'exception RuntimeException') && !str_contains($log, 'PRIVATE_SENTINEL')
            && !str_contains($log, hash('sha256', 'PRIVATE_SENTINEL'));
        $checks['failed validation does not clean up a non-empty database'] = $beforeRefusal === $fingerprint();

        $connection->executeStatement('CREATE TABLE yenda_unreviewed_probe (id INT PRIMARY KEY)');
        $beforeRefusal = $fingerprint();
        $connection->getConfiguration()->setSchemaAssetsFilter(static fn ($name): bool => $name === 'keyvaluepair');
        $checks['unknown tables remain incompatible and cannot be automatically cleaned'] = $schema->inspect()['unknown'] === ['yenda_unreviewed_probe']
            && !$schema->cleanupEmptyAttempt();
        $connection->getConfiguration()->setSchemaAssetsFilter(static fn (): bool => true);
        $checks['unknown tables remain incompatible and cannot be automatically cleaned'] &= $beforeRefusal === $fingerprint();
        $checks['unknown tables remain incompatible and cannot be automatically cleaned'] = (bool) $checks['unknown tables remain incompatible and cannot be automatically cleaned'];
        $connection->executeStatement('DROP TABLE yenda_unreviewed_probe');
        $connection->executeStatement('ALTER TABLE yluser ADD unreviewed_probe INT NULL');
        $checks['legacy column drift is still rejected rather than silently repaired'] = $schema->inspect()['state'] === 'incompatible'
            && $connection->createSchemaManager()->introspectTable('yluser')->hasColumn('unreviewed_probe');
    }
    echo json_encode(['serverVersion' => $server['version'], 'state' => $outcome, 'unknownTables' => $inspection['unknown'], 'checks' => $checks], JSON_THROW_ON_ERROR)."\n";
} finally { $fixture['kernel']->shutdown(); }
