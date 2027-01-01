<?php
declare(strict_types=1);

require_once dirname(__DIR__, 3).'/vendor/autoload.php';

final class EditorBrowserQualificationKernel extends App\Kernel
{
    public function __construct(private readonly string $release) { parent::__construct('prod', false); }
    public function getProjectDir(): string { return $this->release; }
    public function registerContainerConfiguration(Symfony\Component\Config\Loader\LoaderInterface $loader): void
    {
        parent::registerContainerConfiguration($loader);
        // Cookies are shared across localhost ports. Never collide with an
        // installation or another concurrently running disposable fixture.
        $name = 'YENDA_TEST_'.substr(hash('sha256', $this->release), 0, 20);
        $loader->load(static function (Symfony\Component\DependencyInjection\ContainerBuilder $container) use ($name): void {
            $container->loadFromExtension('framework', ['session' => ['name' => $name]]);
        });
    }
}

/** Never boot an installation Kernel or accept an operator-supplied DSN. */
function editorBrowserFixture(string $root): array
{
    $descriptor = $root.'/runtime.json';
    if (realpath($root) !== $root || dirname($root) !== realpath(sys_get_temp_dir())
        || !str_starts_with(basename($root), 'yenda-editor-browser-')
        || (fileperms($root) & 0777) !== 0700 || fileowner($root) !== posix_geteuid()
        || is_link($descriptor) || !is_file($descriptor)
        || (fileperms($descriptor) & 0777) !== 0600 || fileowner($descriptor) !== posix_geteuid()) {
        throw new RuntimeException('An owned private editor browser fixture is required.');
    }
    $data = json_decode(file_get_contents($descriptor), true, 8, JSON_THROW_ON_ERROR);
    if (($data['profile'] ?? '') !== 'yenda-editor-browser-v1'
        || !preg_match('~^http://127\.0\.0\.1:([0-9]{4,5})$~D', $data['origin'] ?? '', $match)
        || (int) $match[1] < 1024 || (int) $match[1] > 65535
        || !preg_match('/^[a-f0-9]{64}$/D', $data['secret'] ?? '')
        || !preg_match('/^[a-f0-9]{32}$/D', $data['password'] ?? '')) {
        throw new RuntimeException('Invalid editor browser fixture descriptor.');
    }
    foreach (['app', 'app/var', 'app/var/log', 'media', 'sessions'] as $directory) {
        $path = $root.'/'.$directory;
        if (realpath($path) !== $path || !is_dir($path) || fileowner($path) !== posix_geteuid()
            || (fileperms($path) & 0777) !== 0700) {
            throw new RuntimeException('Fixture writable directories must be private and owned, never links.');
        }
    }
    $database = $root.'/database.sqlite';
    if (is_link($database) || (file_exists($database) && (!is_file($database) || fileowner($database) !== posix_geteuid()))) {
        throw new RuntimeException('Refusing an unsafe fixture database path.');
    }
    foreach ([
        'APP_ENV' => 'prod', 'APP_DEBUG' => '0', 'APP_SECRET' => $data['secret'],
        'DATABASE_URL' => 'sqlite:///'.$root.'/database.sqlite', 'LOCK_DSN' => 'flock',
        'YENDA_STORAGE_DIR' => $root.'/media', 'YENDA_CANONICAL_ORIGIN' => $data['origin'],
        'YENDA_PUBLICATION_ORIGIN' => $data['origin'], 'YENDA_PUBLICATION_STORAGE_DIR' => '',
        'YENDA_PUBLICATION_ENABLED' => '0', 'YENDA_PUBLIC_IIIF_ENABLED' => '0',
        'YENDA_RESEARCH_ASSISTANCE_ENABLED' => '0', 'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
        'YENDA_ACCOUNT_RECOVERY_ENABLED' => '0', 'YENDA_BROWSER_MFA_ENABLED' => '0',
        'YENDA_PASSKEYS_ENABLED' => '0', 'YENDA_DOCKER_MODE' => '0', 'YENDA_TRUSTED_PROXIES' => '',
        'YENDA_DEBUG_AUTOLOGIN_USERNAME' => '', 'YENDA_DEBUG_AUTOLOGIN_PASSWORD' => '',
        'MAILER_DSN' => 'null://null', 'YENDA_OPERATIONAL_BACKUP_SOURCE' => '',
        'YENDA_OPERATIONAL_RESTORE_DRILL_SOURCE' => '', 'YENDA_OPERATIONAL_MEDIA_FIXITY_SOURCE' => '',
    ] as $key => $value) { $_SERVER[$key] = $_ENV[$key] = $value; putenv($key.'='.$value); }
    return [new EditorBrowserQualificationKernel($root.'/app'), $data];
}
