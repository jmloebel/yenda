<?php
declare(strict_types=1);

/** This descriptor is made only by the socket-only disposable test runner. */
function nativeWorkerDatabase(string $root): ?array
{
    $path = $root.'/database.json';
    if (!file_exists($path) && !is_link($path)) {
        if (getenv('YENDA_NATIVE_WORKER_DATABASE') === 'mariadb') {
            throw new RuntimeException('The private MariaDB test descriptor is required; no fallback is permitted.');
        }
        return null;
    }
    if (realpath($root) !== $root || !str_starts_with($root, realpath(sys_get_temp_dir()).'/yenda-native-worker-')
        || (fileperms($root) & 0777) !== 0700 || fileowner($root) !== posix_geteuid()
        || is_link($path) || (fileperms($path) & 0777) !== 0600
        || fileowner($path) !== posix_geteuid()) {
        throw new RuntimeException('Unsafe disposable database descriptor.');
    }
    $data = json_decode(file_get_contents($path), true, 8, JSON_THROW_ON_ERROR);
    if (!is_array($data) || ($data['profile'] ?? '') !== 'yenda-disposable-mariadb-v1'
        || ($data['socket'] ?? '') !== $root.'/db.sock' || ($data['directory'] ?? '') !== $root.'/mariadb'
        || !preg_match('/^[a-f0-9]{48}$/D', $data['password'] ?? '')) {
        throw new RuntimeException('Only the runner-owned database socket is permitted.');
    }
    return $data;
}

function nativeWorkerDatabaseUrl(string $root): string
{
    $data = nativeWorkerDatabase($root);
    if ($data === null) { return 'sqlite:///'.$root.'/fixture.sqlite'; }
    // The test Doctrine configuration adds _test. No host/TCP fallback is used.
    // DATABASE_URL uses Symfony's resolve processor; escape URI percent signs
    // for that layer before DBAL performs URL decoding.
    return 'mysql://fixture:'.$data['password'].'@localhost/yenda_qualification?charset=utf8mb4&unix_socket='.str_replace('%', '%%', rawurlencode($data['socket']));
}
