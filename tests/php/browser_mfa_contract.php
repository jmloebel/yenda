<?php

declare(strict_types=1);

$identity = 'mfa-'.bin2hex(random_bytes(8));
$encryptionKey = random_bytes(32);
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'browser-mfa-contract-'.$identity,
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-browser-mfa-storage-'.$identity,
    'YENDA_ACCOUNT_RECOVERY_ENABLED' => '0',
    'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
    'YENDA_PASSWORD_ROLLBACK_KEY' => '',
    'YENDA_BROWSER_MFA_ENABLED' => '1',
    'YENDA_BROWSER_MFA_ENCRYPTION_KEY' => 'base64:'.base64_encode($encryptionKey),
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLUser;
use App\Kernel;
use App\Security\BrowserMfaStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', false);
$kernel->boot();
$container = $kernel->getContainer()->get('test.service_container');
$entityManager = $container->get('doctrine')->getManager();
if (!$entityManager instanceof EntityManagerInterface) {
    throw new RuntimeException('Doctrine entity manager unavailable.');
}
$entityManager->getConfiguration()->getMetadataCache()?->clear();
(new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

$insertUser = static function (int $id, string $username, string $password) use ($entityManager): YLUser {
    $prototype = new YLUser('Test', 'User', $username.'@example.test', $username, $password);
    $entityManager->getConnection()->insert('yluser', [
        'id' => $id,
        'firstname' => $prototype->getFirstName(),
        'lastname' => $prototype->getLastName(),
        'username' => $prototype->getUserName(),
        'passwordhash' => $prototype->getPasswordHash(),
        'email' => $prototype->getEmail(),
        'salt' => $prototype->getSalt(),
    ]);
    $user = $entityManager->find(YLUser::class, $id);
    if (!$user instanceof YLUser) {
        throw new RuntimeException('Could not load test user.');
    }

    return $user;
};

$userID = random_int(100000000, 800000000);
$user = $insertUser($userID, 'alice-'.$identity, 'correct-horse-battery');
$sysop = $insertUser($userID + 1, 'sysop', 'sysop-secret');
$clientIP = '2001:db8::'.bin2hex(random_bytes(8));

$request = static function (
    string $method,
    string $path,
    ?string $cookieHeader = null,
    mixed $payload = null,
    array $headers = [],
) use ($kernel, $clientIP): array {
    $server = ['REMOTE_ADDR' => $clientIP, 'HTTPS' => 'on', 'CONTENT_TYPE' => 'application/json'];
    $cookies = [];
    if ($cookieHeader !== null) {
        [$name, $value] = array_pad(explode('=', $cookieHeader, 2), 2, '');
        if ($name !== '') {
            $cookies[$name] = rawurldecode($value);
        }
    }
    foreach ($headers as $name => $value) {
        $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
    }
    $content = $payload === null ? null : json_encode($payload, JSON_THROW_ON_ERROR);
    $httpRequest = Request::create('https://app.example.org'.$path, $method, cookies: $cookies, server: $server, content: $content);
    $response = $kernel->handle($httpRequest);
    $responseCookie = null;
    foreach ($response->headers->getCookies() as $cookie) {
        $responseCookie = $cookie->getName().'='.rawurlencode((string) $cookie->getValue());
    }
    $body = $response->getContent();
    $decoded = [];
    if (is_string($body) && $body !== '') {
        $decoded = json_decode($body, true, 32, JSON_THROW_ON_ERROR);
    }
    $result = [
        'status' => $response->getStatusCode(),
        'body' => $decoded,
        'cookie' => $responseCookie ?? $cookieHeader,
        'cacheControl' => $response->headers->get('Cache-Control'),
        'authenticationMode' => $response->headers->get('X-Yenda-Authentication-Mode'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$basic = static fn (string $username, string $password): array => [
    'Authorization' => 'Basic '.base64_encode($username.':'.$password),
];
$csrfHeaders = static fn (string $csrf): array => ['X-Yenda-CSRF-Token' => $csrf];

$base32Decode = static function (string $encoded): string {
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $bits = '';
    foreach (str_split($encoded) as $character) {
        $index = strpos($alphabet, $character);
        if ($index === false) {
            throw new RuntimeException('Invalid test secret.');
        }
        $bits .= str_pad(decbin($index), 5, '0', STR_PAD_LEFT);
    }
    $decoded = '';
    foreach (str_split($bits, 8) as $chunk) {
        if (strlen($chunk) === 8) {
            $decoded .= chr(bindec($chunk));
        }
    }

    return $decoded;
};
$totp = static function (string $secret, ?int $timestamp = null) use ($base32Decode): string {
    $counter = intdiv($timestamp ?? time(), BrowserMfaStore::TOTP_PERIOD_SECONDS);
    $message = pack('N2', intdiv($counter, 0x100000000), $counter & 0xffffffff);
    $digest = hash_hmac('sha1', $message, $base32Decode($secret), true);
    $offset = ord($digest[19]) & 0x0f;
    $value = ((ord($digest[$offset]) & 0x7f) << 24)
        | ((ord($digest[$offset + 1]) & 0xff) << 16)
        | ((ord($digest[$offset + 2]) & 0xff) << 8)
        | (ord($digest[$offset + 3]) & 0xff);

    return str_pad((string) ($value % 1000000), 6, '0', STR_PAD_LEFT);
};

$bootstrap = $request('GET', '/api/browser/session');
$cookie = $bootstrap['cookie'];
$csrf = (string) ($bootstrap['body']['csrfToken'] ?? '');
$login = $request('POST', '/api/browser/session', $cookie, [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders($csrf));
$cookie = $login['cookie'];
$csrf = (string) ($login['body']['csrfToken'] ?? '');
$statusBefore = $request('GET', '/api/browser/mfa', $cookie, null, $csrfHeaders($csrf));
$preEnrollmentCookie = $cookie;

$begin = $request('POST', '/api/browser/mfa/enrollment', $cookie, [
    'password' => 'correct-horse-battery',
], $csrfHeaders($csrf));
$secret = (string) ($begin['body']['secret'] ?? '');
$confirm = $request('POST', '/api/browser/mfa/enrollment/confirm', $cookie, [
    'enrollmentId' => $begin['body']['enrollmentId'] ?? '',
    // Enroll on the previous step so the immediately following login can use
    // the current counter without weakening replay prevention.
    'code' => $totp($secret, time() - BrowserMfaStore::TOTP_PERIOD_SECONDS),
], $csrfHeaders($csrf));
$recoveryCodes = $confirm['body']['recoveryCodes'] ?? [];
$cookie = $confirm['cookie'];
$csrf = (string) ($confirm['body']['session']['csrfToken'] ?? '');
$oldSession = $request('GET', '/api/browser/session', $preEnrollmentCookie);
$statusEnabled = $request('GET', '/api/browser/mfa', $cookie, null, $csrfHeaders($csrf));

$encryptedPath = dirname(__DIR__, 2).'/var/browser-mfa/user-'.$userID.'.json';
$encryptedRecord = is_file($encryptedPath) ? (string) file_get_contents($encryptedPath) : '';

$request('DELETE', '/api/browser/session', $cookie, null, $csrfHeaders($csrf));
$challengeBootstrap = $request('GET', '/api/browser/session');
$challengeLogin = $request('POST', '/api/browser/session', $challengeBootstrap['cookie'], [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders((string) $challengeBootstrap['body']['csrfToken']));
$challengeComplete = $request('POST', '/api/browser/session/mfa', $challengeLogin['cookie'], [
    'challengeId' => $challengeLogin['body']['challengeId'] ?? '',
    'credential' => $totp($secret),
], $csrfHeaders((string) $challengeLogin['body']['csrfToken']));

$cookie = $challengeComplete['cookie'];
$csrf = (string) ($challengeComplete['body']['csrfToken'] ?? '');
$request('DELETE', '/api/browser/session', $cookie, null, $csrfHeaders($csrf));
$recoveryBootstrap = $request('GET', '/api/browser/session');
$recoveryLogin = $request('POST', '/api/browser/session', $recoveryBootstrap['cookie'], [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders((string) $recoveryBootstrap['body']['csrfToken']));
$recoveryComplete = $request('POST', '/api/browser/session/mfa', $recoveryLogin['cookie'], [
    'challengeId' => $recoveryLogin['body']['challengeId'] ?? '',
    'credential' => $recoveryCodes[0] ?? '',
], $csrfHeaders((string) $recoveryLogin['body']['csrfToken']));

$reuseBootstrap = $request('GET', '/api/browser/session');
$reuseLogin = $request('POST', '/api/browser/session', $reuseBootstrap['cookie'], [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders((string) $reuseBootstrap['body']['csrfToken']));
$reusedRecovery = $request('POST', '/api/browser/session/mfa', $reuseLogin['cookie'], [
    'challengeId' => $reuseLogin['body']['challengeId'] ?? '',
    'credential' => $recoveryCodes[0] ?? '',
], $csrfHeaders((string) $reuseLogin['body']['csrfToken']));
$exhaustedChallenge = $reusedRecovery;
for ($attempt = 0; $attempt < 4; ++$attempt) {
    $exhaustedChallenge = $request('POST', '/api/browser/session/mfa', $reuseLogin['cookie'], [
        'challengeId' => $reuseLogin['body']['challengeId'] ?? '',
        'credential' => '000000',
    ], $csrfHeaders((string) $reuseLogin['body']['csrfToken']));
}

$cookie = $recoveryComplete['cookie'];
$csrf = (string) ($recoveryComplete['body']['csrfToken'] ?? '');
$regenerated = $request('POST', '/api/browser/mfa/recovery-codes', $cookie, [
    'password' => 'correct-horse-battery',
    'credential' => $recoveryCodes[1] ?? '',
], $csrfHeaders($csrf));
$replacementCodes = $regenerated['body']['recoveryCodes'] ?? [];
$cookie = $regenerated['cookie'];
$csrf = (string) ($regenerated['body']['session']['csrfToken'] ?? '');
$disabled = $request('DELETE', '/api/browser/mfa', $cookie, [
    'password' => 'correct-horse-battery',
    'credential' => $replacementCodes[0] ?? '',
], $csrfHeaders($csrf));
$cookie = $disabled['cookie'];
$csrf = (string) ($disabled['body']['session']['csrfToken'] ?? '');
$statusDisabled = $request('GET', '/api/browser/mfa', $cookie, null, $csrfHeaders($csrf));
$javaBasic = $request('GET', '/api/legacy/authenticate', null, null, $basic($user->getUserName(), 'correct-horse-battery'));

$mfaStore = $container->get(BrowserMfaStore::class);
$entityManager->clear();
$user = $entityManager->find(YLUser::class, $userID);
$resetSecret = $mfaStore->createSecret();
$resetCode = $totp($resetSecret);
$resetCounter = $mfaStore->verifyTotpSecret($resetSecret, $resetCode);
if (!$user instanceof YLUser || $resetCounter === null) {
    throw new RuntimeException('Could not prepare sysop-reset fixture.');
}
$mfaStore->enable($user, $resetSecret, $resetCounter);
$userMfaList = $request('GET', '/api/legacy/account-security/mfa', null, null, $basic($user->getUserName(), 'correct-horse-battery'));
$sysopMfaList = $request('GET', '/api/legacy/account-security/mfa', null, null, $basic($sysop->getUserName(), 'sysop-secret'));
$wrongReset = $request('DELETE', '/api/legacy/account-security/mfa/'.$userID, null, ['confirmation' => 'wrong'], $basic($sysop->getUserName(), 'sysop-secret'));
$sysopReset = $request('DELETE', '/api/legacy/account-security/mfa/'.$userID, null, ['confirmation' => $user->getUserName()], $basic($sysop->getUserName(), 'sysop-secret'));

$deletableUserID = $userID + 2;
$deletableUser = $insertUser($deletableUserID, 'deletable-'.$identity, 'delete-me-securely');
$deletableSecret = $mfaStore->createSecret();
$deletableCode = $totp($deletableSecret);
$deletableCounter = $mfaStore->verifyTotpSecret($deletableSecret, $deletableCode);
if ($deletableCounter === null) {
    throw new RuntimeException('Could not prepare deleted-user MFA fixture.');
}
$mfaStore->enable($deletableUser, $deletableSecret, $deletableCounter);
$deletablePath = dirname(__DIR__, 2).'/var/browser-mfa/user-'.$deletableUserID.'.json';
$deleteUser = $request('DELETE', '/api/legacy/sysopDeleteUser/'.$deletableUserID, null, null, $basic($sysop->getUserName(), 'sysop-secret'));
$deletedUserMfaPurged = !is_file($deletablePath);

$postResetBootstrap = $request('GET', '/api/browser/session');
$postResetLogin = $request('POST', '/api/browser/session', $postResetBootstrap['cookie'], [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders((string) $postResetBootstrap['body']['csrfToken']));
$audit = $request('GET', '/api/legacy/account-security/events', null, null, $basic($sysop->getUserName(), 'sysop-secret'));
$auditActions = array_values(array_unique(array_column($audit['body']['items'] ?? [], 'action')));
$containsSensitiveField = static function (mixed $value) use (&$containsSensitiveField): bool {
    if (!is_array($value)) {
        return false;
    }
    foreach ($value as $key => $entry) {
        if (is_string($key) && preg_match('/password|token|secret|credential|email|ip|path|code/i', $key) === 1) {
            return true;
        }
        if ($containsSensitiveField($entry)) {
            return true;
        }
    }

    return false;
};

@unlink($encryptedPath);
@unlink(dirname($encryptedPath).'/user-'.$userID.'.lock');
@unlink(dirname($encryptedPath).'/user-'.($userID + 1).'.lock');
@unlink($deletablePath);
@unlink(dirname($encryptedPath).'/user-'.$deletableUserID.'.lock');
$kernel->shutdown();

echo json_encode([
    'initialLogin' => ['status' => $login['status'], 'mode' => $login['authenticationMode']],
    'statusBefore' => $statusBefore['body'],
    'enrollment' => [
        'beginStatus' => $begin['status'],
        'confirmStatus' => $confirm['status'],
        'secretLength' => strlen($secret),
        'qrIsInlineSvg' => str_starts_with((string) ($begin['body']['qrDataUri'] ?? ''), 'data:image/svg+xml;base64,'),
        'uriHasExpectedContract' => str_starts_with((string) ($begin['body']['otpauthUri'] ?? ''), 'otpauth://totp/Yenda%3A'),
        'recoveryCodeCount' => count($recoveryCodes),
        'recoveryCodeShape' => count(array_filter($recoveryCodes, static fn ($code): bool => is_string($code) && preg_match('/^[A-Z2-7]{5}-[A-Z2-7]{5}$/D', $code) === 1)),
        'oldSessionAuthenticated' => $oldSession['body']['authenticated'] ?? null,
        'enabledStatus' => $statusEnabled['body'],
        'recordEncrypted' => $encryptedRecord !== ''
            && str_contains($encryptedRecord, '"encrypted"')
            && !str_contains($encryptedRecord, $secret)
            && !array_any($recoveryCodes, static fn ($code): bool => str_contains($encryptedRecord, (string) $code)),
    ],
    'challenge' => [
        'loginStatus' => $challengeLogin['status'],
        'mode' => $challengeLogin['authenticationMode'],
        'passwordResponseHasNoUser' => !isset($challengeLogin['body']['user']),
        'totpStatus' => $challengeComplete['status'],
        'recoveryStatus' => $recoveryComplete['status'],
        'reusedRecoveryStatus' => $reusedRecovery['status'],
        'exhaustedError' => $exhaustedChallenge['body']['error'] ?? null,
    ],
    'management' => [
        'regenerateStatus' => $regenerated['status'],
        'replacementCodeCount' => count($replacementCodes),
        'disableStatus' => $disabled['status'],
        'statusAfterDisable' => $statusDisabled['body'],
    ],
    'compatibility' => ['javaBasicStatus' => $javaBasic['status']],
    'sysop' => [
        'ordinaryUserStatus' => $userMfaList['status'],
        'listStatus' => $sysopMfaList['status'],
        'listedEnabled' => array_values(array_filter($sysopMfaList['body']['items'] ?? [], static fn ($item): bool => ($item['userID'] ?? null) === $userID))[0]['enabled'] ?? null,
        'wrongConfirmationStatus' => $wrongReset['status'],
        'resetStatus' => $sysopReset['status'],
        'passwordOnlyAfterReset' => $postResetLogin['status'],
        'deletedUserStatus' => $deleteUser['status'],
        'deletedUserMfaPurged' => $deletedUserMfaPurged,
    ],
    'audit' => [
        'actions' => $auditActions,
        'containsSensitiveField' => $containsSensitiveField($audit['body']),
    ],
], JSON_THROW_ON_ERROR);
