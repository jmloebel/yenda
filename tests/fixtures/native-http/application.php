<?php
declare(strict_types=1);

require_once dirname(__DIR__, 3).'/vendor/autoload.php';

/** Production configuration, but every writable path belongs to the disposable release. */
final class NativeHttpQualificationKernel extends App\Kernel
{
    public function __construct(private readonly string $release) { parent::__construct('prod', false); }
    public function getProjectDir(): string { return $this->release; }
}

function nativeHttpQualification(string $release): array
{
    $root = dirname($release, 2);
    $descriptor = $root.'/runtime.json';
    if (realpath($release) !== $release || !in_array(basename($release), ['a', 'b'], true)
        || dirname($release) !== $root.'/releases'
        || !str_starts_with($root, realpath(sys_get_temp_dir()).'/yenda-native-http-')
        || is_link($descriptor) || !is_file($descriptor)
        || (fileperms($root) & 0777) !== 0700 || fileowner($root) !== posix_geteuid()
        || (fileperms($descriptor) & 0777) !== 0600 || fileowner($descriptor) !== posix_geteuid()) {
        throw new RuntimeException('An owned, private native HTTP fixture is required.');
    }
    $data = json_decode(file_get_contents($descriptor), true, 8, JSON_THROW_ON_ERROR);
    if (!is_array($data) || ($data['profile'] ?? '') !== 'yenda-native-http-v1'
        || !preg_match('~^https://127\.0\.0\.1:([0-9]{4,5})$~D', $data['origin'] ?? '', $match)
        || (int) $match[1] < 1024 || (int) $match[1] > 65535
        || !preg_match('/^[a-f0-9]{64}$/D', $data['secret'] ?? '')
        || !preg_match('/^[a-f0-9]{48}$/D', $data['password'] ?? '')) {
        throw new RuntimeException('Invalid native HTTP fixture descriptor.');
    }
    // Never load the checkout's .env/.env.local or an inherited installation DSN.
    foreach ([
        'APP_ENV' => 'prod', 'APP_DEBUG' => '0', 'APP_SECRET' => $data['secret'],
        'DATABASE_URL' => 'sqlite:///'.$root.'/shared/database.sqlite', 'LOCK_DSN' => 'flock',
        'YENDA_STORAGE_DIR' => $root.'/shared/media', 'YENDA_CANONICAL_ORIGIN' => $data['origin'],
        'YENDA_PUBLICATION_ORIGIN' => $data['origin'], 'YENDA_PUBLICATION_STORAGE_DIR' => '',
        'YENDA_PUBLICATION_ENABLED' => '0', 'YENDA_PUBLIC_IIIF_ENABLED' => '0',
        'YENDA_RESEARCH_ASSISTANCE_ENABLED' => '0', 'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
        'YENDA_ACCOUNT_RECOVERY_ENABLED' => '0', 'YENDA_BROWSER_MFA_ENABLED' => '0',
        'YENDA_PASSKEYS_ENABLED' => '0', 'YENDA_DOCKER_MODE' => '0', 'YENDA_TRUSTED_PROXIES' => '',
        'YENDA_DEBUG_AUTOLOGIN_USERNAME' => '', 'YENDA_DEBUG_AUTOLOGIN_PASSWORD' => '',
        'MAILER_DSN' => 'null://null', 'YENDA_OPERATIONAL_BACKUP_SOURCE' => '',
        'YENDA_OPERATIONAL_RESTORE_DRILL_SOURCE' => '', 'YENDA_OPERATIONAL_MEDIA_FIXITY_SOURCE' => '',
    ] as $key => $value) { $_SERVER[$key] = $_ENV[$key] = $value; putenv($key.'='.$value); }
    return [new NativeHttpQualificationKernel($release), $root, $data];
}
