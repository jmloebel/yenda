<?php

declare(strict_types=1);

use App\Service\DockerInstallationStateStore;
use App\Service\DockerReleaseContract;
use App\Service\DockerUpdateLifecycle;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$root = sys_get_temp_dir().'/yenda-update-lifecycle-'.bin2hex(random_bytes(6));
$installation = $root.'/installation';
$backups = $root.'/backups';
$research = $root.'/research-sentinel';
$installationID = str_repeat('a', 64);
$sourceApp = str_repeat('1', 64);
$sourceDatabase = str_repeat('2', 64);
$targetApp = str_repeat('3', 64);
$targetDatabase = str_repeat('4', 64);
$updateID = 'yenda-update-20260826T180000Z-111111111111';
$interruptedID = 'yenda-update-20260826T180100Z-222222222222';
$sourceBackup = 'yenda-backup-20260826T175900Z-aaaaaaaaaaaa';
$rollbackBackup = 'yenda-backup-20260826T180200Z-bbbbbbbbbbbb';
$interruptedBackup = 'yenda-backup-20260826T180300Z-cccccccccccc';

function removeUpdateFixture(string $path): void
{
    if (!file_exists($path)) { return; }
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($path, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST,
    );
    foreach ($iterator as $item) {
        $item->isDir() && !$item->isLink() ? rmdir($item->getPathname()) : unlink($item->getPathname());
    }
    rmdir($path);
}

/** @param array<string, mixed> $extra */
function safetyBackup(string $backups, string $id, string $purpose, string $installationID, string $version, int $build, array $extra = []): void
{
    $directory = $backups.'/'.$id;
    mkdir($directory, 0700, true);
    $manifest = [
        'format' => 'yenda-coordinated-backup-v1',
        'backupId' => $id,
        'purpose' => $purpose,
        'yendaVersion' => $version,
        'yendaBuild' => $build,
        'installationId' => $installationID,
    ] + $extra;
    file_put_contents($directory.'/manifest.json', json_encode($manifest, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES)."\n");
    file_put_contents($directory.'/COMPLETE', hash_file('sha256', $directory.'/manifest.json')."\n");
}

try {
    mkdir($installation, 0700, true);
    mkdir($backups, 0700, true);
    file_put_contents($installation.'/installation-id', $installationID."\n");
    file_put_contents($research, 'authoritative-research-bytes');
    $sentinel = hash_file('sha256', $research);

    $stateStore = new DockerInstallationStateStore($installation);
    $stateStore->write([
        'profile' => DockerInstallationStateStore::PROFILE,
        'state' => DockerInstallationStateStore::READY,
        'phase' => 'ready',
        'schemaProfile' => 'yenda-legacy-doctrine-mysql-v1',
        'schemaFingerprint' => '255c6658435553366599279117b5306172d8f020c826a8b5523473bc0cc10703',
        'installedVersion' => '3.80.0',
        'installedBuild' => 338,
        'sysopUserId' => 1,
        'projectId' => 1,
    ]);
    $contract = new DockerReleaseContract(dirname(__DIR__, 2).'/resources/docker/release-contract-v1.json');
    $lifecycle = new DockerUpdateLifecycle($stateStore, $contract, $installation, $backups);

    safetyBackup($backups, $sourceBackup, 'pre-update-safety', $installationID, '3.80.0', 338);
    $prepared = $lifecycle->prepareUpdate($updateID, $sourceBackup, $sourceApp, $sourceDatabase, $targetApp, $targetDatabase);
    $pending = $lifecycle->pendingOperationID();
    $committed = $lifecycle->commitUpdate($updateID);
    $updatedState = $stateStore->read();
    $plan = $lifecycle->rollbackPlan($updateID);

    safetyBackup($backups, $rollbackBackup, 'pre-rollback-safety', $installationID, '3.87.50', 397);
    $rollbackPrepared = $lifecycle->prepareRollback($updateID, $rollbackBackup);
    $rolledBack = $lifecycle->commitRollback($updateID);
    $rolledBackState = $stateStore->read();

    safetyBackup($backups, $interruptedBackup, 'pre-update-safety', $installationID, '3.80.0', 338);
    $lifecycle->prepareUpdate($interruptedID, $interruptedBackup, $sourceApp, $sourceDatabase, $targetApp, $targetDatabase);
    $recovered = $lifecycle->recover($interruptedID);
    $recoveredState = $stateStore->read();

    $invalidBackup = 'yenda-backup-20260826T180400Z-dddddddddddd';
    safetyBackup($backups, $invalidBackup, 'manual', $installationID, '3.80.0', 338);
    $invalidRejected = false;
    try {
        $lifecycle->prepareUpdate('yenda-update-20260826T180500Z-333333333333', $invalidBackup, $sourceApp, $sourceDatabase, $targetApp, $targetDatabase);
    } catch (DomainException) {
        $invalidRejected = true;
    }

    $audit = json_decode((string) file_get_contents($installation.'/update-history/'.$updateID.'.json'), true, flags: JSON_THROW_ON_ERROR);
    $results = [
        'embedded release contract matches the canonical release identity' => $contract->target() === ['version' => '3.87.50', 'build' => 397],
        'candidate explicitly declares the previous installed release readable' => $contract->accepts('3.80.0', 338),
        'update preparation records exact source target schema and safety backup identities' => $prepared['status'] === 'PREPARED'
            && $prepared['safetyBackupId'] === $sourceBackup
            && $prepared['source']['applicationImage'] === 'sha256:'.$sourceApp
            && $prepared['target']['applicationImage'] === 'sha256:'.$targetApp
            && $prepared['persistentStructuresChanged'] === true
            && $prepared['automaticSchema'] === $contract->automaticSchema(),
        'only the matching prepared operation is visible during activation' => $pending === $updateID,
        'health-gated commit advances only installation release metadata' => $committed['status'] === 'COMPLETED'
            && $updatedState['installedVersion'] === '3.87.50'
            && $updatedState['installedBuild'] === 397
            && $updatedState['schemaExtensionsProfile'] === 'yenda-docker-schema-extensions-v1'
            && $updatedState['doctrineMigrationVersion'] === 'DoctrineMigrations\\Version20260831000000'
            && $updatedState['previousVersion'] === '3.80.0'
            && !$lifecycle->hasPendingOperation(),
        'rollback plan returns only immutable recorded image identities' => $plan === [
            'applicationImage' => $sourceApp,
            'databaseImage' => $sourceDatabase,
            'sourceVersion' => '3.80.0',
            'sourceBuild' => 338,
            'targetVersion' => '3.87.50',
            'targetBuild' => 397,
        ],
        'backup-gated rollback restores the recorded release identity' => $rollbackPrepared['status'] === 'ROLLBACK_PREPARED'
            && $rolledBack['status'] === 'ROLLED_BACK'
            && $rolledBackState['installedVersion'] === '3.80.0'
            && $rolledBackState['installedBuild'] === 338,
        'interruption before activation is explicitly reconciled without advancing state' => $recovered['status'] === 'FAILED'
            && $recovered['lastFailure']['reasonCode'] === 'INTERRUPTED_BEFORE_ACTIVATION'
            && $recoveredState['installedVersion'] === '3.80.0'
            && !$lifecycle->hasPendingOperation(),
        'wrong-purpose backup cannot authorize release activation' => $invalidRejected,
        'audit retains the completed rollback boundary and both safety backups' => $audit['status'] === 'ROLLED_BACK'
            && $audit['safetyBackupId'] === $sourceBackup
            && $audit['rollbackSafetyBackupId'] === $rollbackBackup,
        'release operations never alter authoritative research bytes' => hash_file('sha256', $research) === $sentinel,
    ];
    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
    if (in_array(false, $results, true)) { exit(1); }
} finally {
    removeUpdateFixture($root);
}
