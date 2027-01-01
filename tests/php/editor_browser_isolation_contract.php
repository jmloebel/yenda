<?php
declare(strict_types=1);
require dirname(__DIR__).'/fixtures/editor-browser/application.php';

$root = realpath(sys_get_temp_dir()).'/yenda-editor-browser-'.bin2hex(random_bytes(8));
$directories = ['', '/app', '/app/var', '/app/var/log', '/media', '/sessions'];
foreach ($directories as $directory) mkdir($root.$directory, 0700);
$descriptor = $root.'/runtime.json';
$data = ['profile' => 'yenda-editor-browser-v1', 'origin' => 'http://127.0.0.1:18099', 'secret' => str_repeat('a', 64), 'password' => str_repeat('b', 32)];
$write = static function (array $value) use ($descriptor): void {
    file_put_contents($descriptor, json_encode($value, JSON_THROW_ON_ERROR)); chmod($descriptor, 0600); clearstatcache();
};
$refuses = static function (callable $work): bool { try { $work(); return false; } catch (RuntimeException|JsonException|TypeError) { return true; } };
$read = static fn () => editorBrowserFixture($root);
try {
    $results = ['missing descriptor refused' => $refuses($read)];
    $write($data);
    foreach (['DATABASE_URL' => 'mysql://untrusted/existing', 'YENDA_STORAGE_DIR' => '/existing/media', 'APP_ENV' => 'dev', 'YENDA_PUBLICATION_ENABLED' => '1'] as $key => $value) {
        putenv($key.'='.$value); $_SERVER[$key] = $_ENV[$key] = $value;
    }
    [$kernel] = $read();
    $results['production kernel and cache isolated'] = !$kernel->isDebug() && $kernel->getEnvironment() === 'prod' && $kernel->getCacheDir() === $root.'/app/var/cache/prod';
    $results['installation state overridden before boot'] = getenv('DATABASE_URL') === 'sqlite:///'.$root.'/database.sqlite'
        && $_ENV['DATABASE_URL'] === $_SERVER['DATABASE_URL'] && $_SERVER['DATABASE_URL'] === getenv('DATABASE_URL')
        && getenv('YENDA_STORAGE_DIR') === $root.'/media' && getenv('YENDA_PUBLICATION_ENABLED') === '0'
        && getenv('YENDA_RESEARCH_ASSISTANCE_ENABLED') === '0' && getenv('APP_SECRET') === $data['secret'];
    foreach (['profile' => 'other', 'origin' => 'http://app.example.org', 'secret' => '', 'password' => 'existing'] as $key => $value) {
        $write(array_replace($data, [$key => $value])); $results['invalid '.$key.' refused'] = $refuses($read);
    }
    foreach (['http://127.0.0.1:0001', 'http://127.0.0.1:65536'] as $origin) {
        $write(array_replace($data, ['origin' => $origin])); $results['unsafe port '.$origin] = $refuses($read);
    }
    $write($data); chmod($descriptor, 0644); clearstatcache();
    $results['nonprivate descriptor refused'] = $refuses($read);
    $write($data); chmod($root, 0755); clearstatcache();
    $results['nonprivate root refused'] = $refuses($read);
    chmod($root, 0700); clearstatcache();
    rename($descriptor, $root.'/target'); symlink($root.'/target', $descriptor); clearstatcache();
    $results['descriptor link refused'] = $refuses($read);
    unlink($descriptor); unlink($root.'/target'); $write($data);
    rename($root.'/media', $root.'/media-target'); symlink($root.'/media-target', $root.'/media'); clearstatcache();
    $results['writable directory link refused'] = $refuses($read);
    unlink($root.'/media'); rename($root.'/media-target', $root.'/media'); clearstatcache();
    symlink($root.'/runtime.json', $root.'/database.sqlite'); clearstatcache();
    $results['database link refused'] = $refuses($read); unlink($root.'/database.sqlite');
    $results['noncanonical root refused'] = $refuses(static fn () => editorBrowserFixture($root.'/app/..'));
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
    if (in_array(false, $results, true)) exit(1);
} finally {
    // Remove only this contract's freshly created, nonrecursive synthetic paths.
    foreach (['runtime.json', 'target', 'database.sqlite'] as $name) if (file_exists($root.'/'.$name) || is_link($root.'/'.$name)) unlink($root.'/'.$name);
    if (is_link($root.'/media')) unlink($root.'/media');
    if (is_dir($root.'/media-target')) rename($root.'/media-target', $root.'/media');
    chmod($root, 0700);
    foreach (array_reverse($directories) as $directory) rmdir($root.$directory);
}
