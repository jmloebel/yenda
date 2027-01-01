<?php

declare(strict_types=1);

$repository = dirname(__DIR__, 2);
$root = sys_get_temp_dir().'/yenda-update-custody-'.bin2hex(random_bytes(6));
$script = $repository.'/docker/ops/yenda-ops.php';

function removeCustodyFixture(string $path): void
{
    if (!file_exists($path)) { return; }
    $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($path, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($iterator as $item) {
        $item->isDir() && !$item->isLink() ? rmdir($item->getPathname()) : unlink($item->getPathname());
    }
    rmdir($path);
}

/** @return array{status: int, stdout: string, stderr: string} */
function preflight(string $script, string $root, array $extra = []): array
{
    $process = proc_open([PHP_BINARY, $script, 'preflight'], [
        0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w'],
    ], $pipes, null, array_merge($_ENV, [
        'YENDA_DATA_ROOT' => $root,
        'YENDA_VERSION' => '3.87.35',
        'YENDA_BUILD' => '382',
        'YENDA_BACKUP_APP_IMAGE_ID' => str_repeat('1', 64),
        'YENDA_BACKUP_DATABASE_IMAGE_ID' => str_repeat('2', 64),
    ], $extra));
    if (!is_resource($process)) { throw new RuntimeException('Could not start custody preflight.'); }
    $stdout = stream_get_contents($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]); fclose($pipes[2]);
    return ['status' => proc_close($process), 'stdout' => $stdout, 'stderr' => $stderr];
}

try {
    mkdir($root, 0700, true);
    foreach (['database', 'media', 'publications', 'backups', 'application-state/installation', 'secrets'] as $directory) {
        mkdir($root.'/'.$directory, 0700, true);
    }
    foreach ([
        'application/app-secret', 'application/password-rollback-key', 'application/browser-mfa-key',
        'application/passkey-key', 'application/database-password', 'database/root-password',
        'database/runtime-password', 'database/maintenance-password', 'operations/database-password',
    ] as $secret) {
        $path = $root.'/secrets/'.$secret;
        if (!is_dir(dirname($path))) { mkdir(dirname($path), 0700, true); }
        file_put_contents($path, str_repeat('a', 64));
        chmod($path, 0400);
    }
    file_put_contents($root.'/application-state/installation/installation-id', str_repeat('b', 64)."\n");
    file_put_contents($root.'/application-state/installation/state.json', json_encode([
        'profile' => 'yenda-docker-installation-state-v1',
        'state' => 'READY',
        'schemaProfile' => 'yenda-legacy-doctrine-mysql-v1',
        'schemaFingerprint' => str_repeat('c', 64),
        'installedVersion' => '3.80.0',
        'installedBuild' => 338,
    ], JSON_THROW_ON_ERROR)."\n");

    $success = preflight($script, $root);
    rename($root.'/secrets/application/passkey-key', $root.'/secrets/application/passkey-key.missing');
    $missingSecret = preflight($script, $root);
    rename($root.'/secrets/application/passkey-key.missing', $root.'/secrets/application/passkey-key');
    file_put_contents($root.'/.operation.json', "{}\n");
    $interrupted = preflight($script, $root);
    unlink($root.'/.operation.json');
    // Use an unreachable bound rather than the observed free bytes + 1: other
    // test processes may release blocks between the probe and child process.
    $lowSpace = preflight($script, $root, ['YENDA_OPS_MIN_UPDATE_FREE_BYTES' => (string) PHP_INT_MAX]);

    $results = [
        'complete persistent custody passes read-only preflight' => $success['status'] === 0
            && str_contains($success['stdout'], 'Persistent stores, secret classes and free-space gate passed'),
        'missing secret class fails closed without revealing its value' => $missingSecret['status'] !== 0
            && str_contains($missingSecret['stderr'], 'required secret class is unavailable')
            && !str_contains($missingSecret['stderr'], str_repeat('a', 64)),
        'interrupted coordinated operation blocks candidate activation' => $interrupted['status'] !== 0
            && str_contains($interrupted['stderr'], 'requires recovery'),
        'insufficient free space is executable and fails before activation' => $lowSpace['status'] !== 0
            && str_contains($lowSpace['stderr'], '512 MiB free space'),
    ];
    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
    if (in_array(false, $results, true)) { exit(1); }
} finally {
    removeCustodyFixture($root);
}
