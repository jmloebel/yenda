<?php
declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';
require dirname(__DIR__).'/fixtures/native-worker/database.php';

$root = realpath(sys_get_temp_dir()).'/yenda-native-worker-'.bin2hex(random_bytes(8));
mkdir($root, 0700);
$descriptor = $root.'/database.json';
$data = ['profile' => 'yenda-disposable-mariadb-v1', 'socket' => $root.'/db.sock',
    'directory' => $root.'/mariadb', 'password' => str_repeat('a', 48)];
$write = static function (array $value) use ($descriptor): void {
    file_put_contents($descriptor, json_encode($value, JSON_THROW_ON_ERROR));
    chmod($descriptor, 0600); clearstatcache();
};
$refuses = static function (callable $work): bool {
    try { $work(); return false; } catch (RuntimeException|JsonException) { return true; }
};
$read = static fn () => nativeWorkerDatabaseUrl($root);
try {
    putenv('YENDA_NATIVE_WORKER_DATABASE=sqlite');
    $results = ['original SQLite fixture remains explicit and disposable' => $read() === 'sqlite:///'.$root.'/fixture.sqlite'];
    putenv('YENDA_NATIVE_WORKER_DATABASE=mariadb');
    $results['missing MariaDB descriptor never falls back to SQLite'] = $refuses($read);
    $write($data);
    $processor = new Symfony\Component\DependencyInjection\EnvVarProcessor(new Symfony\Component\DependencyInjection\Container());
    $url = $processor->getEnv('resolve', 'DATABASE_URL', static fn () => $read());
    $parameters = (new Doctrine\DBAL\Tools\DsnParser(['mysql' => 'pdo_mysql']))->parse($url);
    $results['actual Symfony and DBAL decoding preserve the exact private Unix socket'] = $parameters['unix_socket'] === $data['socket']
        && $parameters['driver'] === 'pdo_mysql' && $parameters['dbname'] === 'yenda_qualification'
        && $parameters['user'] === 'fixture' && $parameters['password'] === $data['password'];
    chmod($descriptor, 0644); clearstatcache();
    $results['readable-by-others descriptor refused'] = $refuses($read);
    $write($data); chmod($root, 0755); clearstatcache();
    $results['nonprivate parent directory refused'] = $refuses($read);
    chmod($root, 0700); clearstatcache();
    foreach (['profile' => 'other', 'socket' => '/tmp/mysql.sock', 'directory' => '/var/lib/mysql', 'password' => 'untrusted'] as $key => $value) {
        $write(array_replace($data, [$key => $value]));
        $results['invalid '.$key.' refused'] = $refuses($read);
    }
    $write($data); rename($descriptor, $root.'/target.json'); symlink($root.'/target.json', $descriptor); clearstatcache();
    $results['descriptor symlink refused'] = $refuses($read);
    unlink($root.'/target.json'); clearstatcache();
    $results['broken symlink never becomes a SQLite fallback'] = $refuses($read);
    unlink($descriptor); file_put_contents($descriptor, '{broken'); chmod($descriptor, 0600); clearstatcache();
    $results['malformed JSON refused'] = $refuses($read);
    $write($data);
    $results['noncanonical path refused'] = $refuses(static fn () => nativeWorkerDatabaseUrl($root.'/../'.basename($root)));
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
    if (in_array(false, $results, true)) { exit(1); }
} finally {
    putenv('YENDA_NATIVE_WORKER_DATABASE');
    chmod($root, 0700);
    foreach (['database.json', 'target.json'] as $file) {
        if (file_exists($root.'/'.$file) || is_link($root.'/'.$file)) { unlink($root.'/'.$file); }
    }
    rmdir($root);
}
