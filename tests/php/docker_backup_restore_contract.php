<?php

declare(strict_types=1);

$repository = dirname(__DIR__, 2);
$root = sys_get_temp_dir().'/yenda-backup-contract-'.bin2hex(random_bytes(6));
$data = $root.'/data';
$key = $root.'/backup.key';
$script = $repository.'/docker/ops/yenda-ops.php';
$installationId = str_repeat('a', 64);
$sourceId = 'yenda-backup-20260826T120000Z-111111111111';
$safetyId = 'yenda-backup-20260826T120100Z-222222222222';
$tamperedId = 'yenda-backup-20260826T120200Z-333333333333';

function removeFixture(string $path): void
{
    if (!file_exists($path)) {
        return;
    }
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($path, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST,
    );
    foreach ($iterator as $item) {
        $item->isDir() && !$item->isLink() ? rmdir($item->getPathname()) : unlink($item->getPathname());
    }
    rmdir($path);
}

function put(string $path, string $contents, int $mode = 0600): void
{
    if (!is_dir(dirname($path))) {
        mkdir(dirname($path), 0700, true);
    }
    file_put_contents($path, $contents);
    chmod($path, $mode);
}

function runOps(string $script, string $data, string $key, array $arguments, array $extraEnvironment = []): array
{
    $command = array_merge([PHP_BINARY, $script], $arguments);
    $environment = array_merge($_ENV, [
        'YENDA_DATA_ROOT' => $data,
        'YENDA_BACKUP_KEY_FILE' => $key,
        'YENDA_VERSION' => '3.77.0',
        'YENDA_BUILD' => '335',
        'YENDA_BACKUP_APP_IMAGE_ID' => str_repeat('1', 64),
        'YENDA_BACKUP_DATABASE_IMAGE_ID' => str_repeat('2', 64),
    ], $extraEnvironment);
    $process = proc_open($command, [
        0 => ['file', '/dev/null', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ], $pipes, null, $environment);
    if (!is_resource($process)) {
        throw new RuntimeException('Could not start Docker operations contract.');
    }
    $stdout = stream_get_contents($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    return ['status' => proc_close($process), 'stdout' => $stdout, 'stderr' => $stderr];
}

function createDraft(string $data, string $id, string $purpose, string $installationId): void
{
    put($data.'/.operation.json', json_encode([
        'schemaVersion' => 1, 'operationId' => $id, 'kind' => 'backup', 'startedAt' => '2026-08-26T12:00:00+00:00',
    ], JSON_THROW_ON_ERROR)."\n");
    $draft = $data.'/backups/.incomplete-'.$id;
    mkdir($draft, 0700, true);
    put($draft.'/draft.json', json_encode([
        'format' => 'yenda-coordinated-backup-v1',
        'backupId' => $id,
        'purpose' => $purpose,
        'startedAt' => '2026-08-26T12:00:00+00:00',
        'installationId' => $installationId,
        'imageIdentities' => ['application' => 'sha256:'.str_repeat('1', 64), 'database' => 'sha256:'.str_repeat('2', 64)],
        'schemaProfiles' => [
            'installation' => 'yenda-docker-installation-state-v1',
            'legacy' => 'yenda-legacy-doctrine-mysql-v1',
            'fingerprint' => str_repeat('3', 64),
        ],
    ], JSON_THROW_ON_ERROR)."\n");
    put($draft.'/database.sql', "CREATE TABLE yluser (id INT);\n".str_repeat('-', 600)."\n");
}

try {
    mkdir($data, 0700, true);
    put($key, base64_encode(random_bytes(32))."\n", 0600);
    foreach ([
        'database', 'media', 'publications', 'backups',
        'application-state/installation', 'application-state/browser-session-revocations',
        'application-state/browser-mfa', 'application-state/browser-passkeys',
        'application-state/account-security-events', 'application-state/sessions',
        'application-state/operational/assurance', 'application-state/operational/status',
    ] as $directory) {
        mkdir($data.'/'.$directory, 0700, true);
    }
    put($data.'/application-state/installation/installation-id', $installationId, 0400);
    put($data.'/application-state/installation/state.json', json_encode([
        'profile' => 'yenda-docker-installation-state-v1', 'state' => 'READY',
        'schemaProfile' => 'yenda-legacy-doctrine-mysql-v1',
        'schemaFingerprint' => str_repeat('3', 64),
        'installedVersion' => '3.77.0', 'installedBuild' => 335,
    ], JSON_THROW_ON_ERROR)."\n");
    foreach ([
        'application/app-secret', 'application/password-rollback-key',
        'application/browser-mfa-key', 'application/passkey-key',
        'application/database-password', 'database/root-password',
        'database/runtime-password', 'database/maintenance-password',
        'operations/database-password',
    ] as $index => $secret) {
        put($data.'/secrets/'.$secret, str_repeat(dechex(($index % 15) + 1), 64), 0400);
    }
    mkdir($data.'/secrets/setup-database', 0750);
    chmod($data.'/secrets/setup-database', 0750);
    put($data.'/secrets/setup-database/setup-password', str_repeat('e', 64), 0400);
    put($data.'/database/identity', 'source-database');
    put($data.'/media/source.bin', 'source-media');
    mkdir($data.'/media/empty-directory', 0700);
    put($data.'/publications/source.bin', 'source-publication');
    put($data.'/application-state/browser-session-revocations/revoked.json', '{}');
    put($data.'/application-state/browser-mfa/account.json', '{}');
    put($data.'/application-state/browser-passkeys/account.json', '{}');
    put($data.'/application-state/account-security-events/events.json', '{}');

    createDraft($data, $sourceId, 'manual', $installationId);
    $sourceFinalize = runOps($script, $data, $key, ['backup-finalize', $sourceId], [
        'YENDA_VERSION' => '9.99.0', 'YENDA_BUILD' => '999',
    ]);
    if ($sourceFinalize['status'] !== 0) {
        throw new RuntimeException('Source finalize failed: '.$sourceFinalize['stderr']);
    }
    $sourceManifest = json_decode(file_get_contents($data.'/backups/'.$sourceId.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);

    put($data.'/database/identity', 'current-database');
    put($data.'/media/source.bin', 'current-media');
    put($data.'/application-state/sessions/active-session', 'must-be-invalidated');
    createDraft($data, $safetyId, 'pre-restore-safety', $installationId);
    $safetyFinalize = runOps($script, $data, $key, ['backup-finalize', $safetyId]);
    if ($safetyFinalize['status'] !== 0) {
        throw new RuntimeException('Safety finalize failed: '.$safetyFinalize['stderr']);
    }
    $verify = runOps($script, $data, $key, ['verify', $sourceId]);
    rmdir($data.'/backups/'.$sourceId.'/payload/media/empty-directory');
    $emptyDirectoryTamper = runOps($script, $data, $key, ['verify', $sourceId]);
    mkdir($data.'/backups/'.$sourceId.'/payload/media/empty-directory', 0700);
    chmod($data.'/backups/'.$sourceId.'/payload/media/source.bin', 0644);
    $metadataTamper = runOps($script, $data, $key, ['verify', $sourceId]);
    chmod($data.'/backups/'.$sourceId.'/payload/media/source.bin', 0600);

    mkdir($data.'/backups/'.$tamperedId, 0700);
    $sourceIterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($data.'/backups/'.$sourceId, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST,
    );
    foreach ($sourceIterator as $item) {
        $target = $data.'/backups/'.$tamperedId.'/'.substr($item->getPathname(), strlen($data.'/backups/'.$sourceId) + 1);
        $item->isDir() ? mkdir($target, 0700, true) : copy($item->getPathname(), $target);
    }
    $tamperedManifestPath = $data.'/backups/'.$tamperedId.'/manifest.json';
    $tamperedManifest = json_decode(file_get_contents($tamperedManifestPath), true, flags: JSON_THROW_ON_ERROR);
    $tamperedManifest['backupId'] = $tamperedId;
    put($tamperedManifestPath, json_encode($tamperedManifest, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR)."\n");
    put($data.'/backups/'.$tamperedId.'/COMPLETE', hash_file('sha256', $tamperedManifestPath)."\n", 0400);
    put($data.'/backups/'.$tamperedId.'/payload/media/source.bin', 'tampered');
    $tampered = runOps($script, $data, $key, ['verify', $tamperedId]);

    $confirmation = 'REPLACE YENDA INSTALLATION '.$installationId;
    $injected = runOps($script, $data, $key, ['restore-offline', $sourceId, $safetyId, $confirmation], [
        'YENDA_OPS_INJECT_RESTORE_FAILURE_AFTER' => '2',
    ]);
    $rollbackPreserved = file_get_contents($data.'/database/identity') === 'current-database'
        && file_get_contents($data.'/media/source.bin') === 'current-media';
    $recovery = runOps($script, $data, $key, ['recover', $sourceId]);

    $restore = runOps($script, $data, $key, ['restore-offline', $sourceId, $safetyId, $confirmation]);
    $restored = file_get_contents($data.'/database/identity') === 'source-database'
        && file_get_contents($data.'/media/source.bin') === 'source-media';
    $transientInvalidated = is_dir($data.'/application-state/sessions')
        && !file_exists($data.'/application-state/sessions/active-session');
    $secretDirectoryMetadataRestored = (fileperms($data.'/secrets/setup-database') & 0777) === 0750;
    $evidence = json_decode(file_get_contents($data.'/application-state/operational/assurance/restoreDrill.json'), true);

    echo json_encode([
        'sourceFinalized' => $sourceFinalize['status'] === 0,
        'backup identity follows installed release rather than candidate capture tool' => ($sourceManifest['yendaVersion'] ?? null) === '3.77.0'
            && ($sourceManifest['yendaBuild'] ?? null) === 335
            && ($sourceManifest['captureRelease'] ?? null) === ['version' => '9.99.0', 'build' => 999],
        'safetyFinalized' => $safetyFinalize['status'] === 0,
        'verified' => $verify['status'] === 0,
        'emptyDirectoryTamperRejected' => $emptyDirectoryTamper['status'] !== 0,
        'metadataTamperRejected' => $metadataTamper['status'] !== 0,
        'tamperRejected' => $tampered['status'] !== 0,
        'injectedFailureRejected' => $injected['status'] !== 0,
        'rollbackPreserved' => $rollbackPreserved,
        'recoveryCompleted' => $recovery['status'] === 0,
        'restoreCompleted' => $restore['status'] === 0,
        'sourceRestored' => $restored,
        'transientStateInvalidated' => $transientInvalidated,
        'secretDirectoryMetadataRestored' => $secretDirectoryMetadataRestored,
        'restoreEvidenceRecorded' => ($evidence['lastOutcome'] ?? null) === 'success',
        'operationJournalCleared' => !file_exists($data.'/.operation.json') && !file_exists($data.'/.restore-transaction.json'),
    ], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR).PHP_EOL;
} finally {
    removeFixture($root);
}
