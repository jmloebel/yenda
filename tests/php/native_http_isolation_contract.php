<?php
declare(strict_types=1);
require dirname(__DIR__).'/fixtures/native-http/application.php';

$root = realpath(sys_get_temp_dir()).'/yenda-native-http-'.bin2hex(random_bytes(8));
mkdir($root, 0700); mkdir($root.'/releases'); mkdir($root.'/releases/a');
$release = $root.'/releases/a'; $descriptor = $root.'/runtime.json';
$data = ['profile' => 'yenda-native-http-v1', 'origin' => 'https://127.0.0.1:18443', 'secret' => str_repeat('a', 64), 'password' => str_repeat('b', 48)];
$write = static function (array $value) use ($descriptor): void {
    file_put_contents($descriptor, json_encode($value, JSON_THROW_ON_ERROR)); chmod($descriptor, 0600); clearstatcache();
};
$refuses = static function (callable $work): bool {
    try { $work(); return false; } catch (RuntimeException|JsonException) { return true; }
};
$read = static fn () => nativeHttpQualification($release);
try {
    $results = ['missing descriptor refuses without boot' => $refuses($read)];
    $write($data);
    putenv('DATABASE_URL=mysql://untrusted/existing'); $_SERVER['DATABASE_URL'] = $_ENV['DATABASE_URL'] = 'mysql://untrusted/existing';
    [$kernel] = $read();
    $results['production environment and cache are isolated without a mock session override'] = $kernel->getEnvironment() === 'prod' && !$kernel->isDebug()
        && $kernel->getProjectDir() === $release && $kernel->getCacheDir() === $release.'/var/cache/prod';
    $results['inherited database and secret never reach the kernel'] = getenv('DATABASE_URL') === 'sqlite:///'.$root.'/shared/database.sqlite'
        && $_SERVER['DATABASE_URL'] === getenv('DATABASE_URL') && getenv('APP_SECRET') === $data['secret'];
    foreach (['profile' => 'other', 'origin' => 'https://app.example.org', 'secret' => '', 'password' => 'existing'] as $key => $value) {
        $write(array_replace($data, [$key => $value])); $results['invalid '.$key.' refused'] = $refuses($read);
    }
    $write(array_replace($data, ['origin' => 'https://127.0.0.1:0001']));
    $results['privileged ports refused'] = $refuses($read);
    $write($data); chmod($descriptor, 0644); clearstatcache();
    $results['nonprivate descriptor refused'] = $refuses($read);
    $write($data); chmod($root, 0755); clearstatcache();
    $results['nonprivate root refused'] = $refuses($read);
    chmod($root, 0700); clearstatcache();
    rename($descriptor, $root.'/target'); symlink($root.'/target', $descriptor); clearstatcache();
    $results['symlink descriptor refused'] = $refuses($read);
    unlink($descriptor); unlink($root.'/target'); $write($data);
    $results['noncanonical release path refused'] = $refuses(static fn () => nativeHttpQualification($release.'/../a'));
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
    if (in_array(false, $results, true)) { exit(1); }
} finally {
    chmod($root, 0700);
    foreach (['runtime.json', 'target'] as $file) { if (is_file($root.'/'.$file) || is_link($root.'/'.$file)) { unlink($root.'/'.$file); } }
    rmdir($release); rmdir($root.'/releases'); rmdir($root);
}
