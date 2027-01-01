<?php

declare(strict_types=1);

$identity = 'passkey-'.bin2hex(random_bytes(8));
$encryptionKey = random_bytes(32);
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'browser-passkey-contract-'.$identity,
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-browser-passkey-storage-'.$identity,
    'YENDA_ACCOUNT_RECOVERY_ENABLED' => '0',
    'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
    'YENDA_PASSWORD_ROLLBACK_KEY' => '',
    'YENDA_BROWSER_MFA_ENABLED' => '0',
    'YENDA_BROWSER_MFA_ENCRYPTION_KEY' => '',
    'YENDA_PASSKEYS_ENABLED' => '1',
    'YENDA_PASSKEY_ENCRYPTION_KEY' => 'base64:'.base64_encode($encryptionKey),
    'YENDA_PASSKEY_RP_ID' => 'app.example.org',
    'YENDA_PASSKEY_RP_NAME' => 'Yenda test',
    'YENDA_PASSKEY_ALLOWED_ORIGINS' => 'https://app.example.org',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLUser;
use App\Kernel;
use App\Security\BrowserPasskeyStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Uid\Uuid;
use Webauthn\CredentialRecord;
use Webauthn\TrustPath\EmptyTrustPath;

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

$userID = random_int(100000000, 700000000);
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
        'rateLimitPolicy' => $response->headers->get('X-Yenda-RateLimit-Policy'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$basic = static fn (string $username, string $password): array => [
    'Authorization' => 'Basic '.base64_encode($username.':'.$password),
];
$csrfHeaders = static fn (string $csrf): array => ['X-Yenda-CSRF-Token' => $csrf];

$bootstrap = $request('GET', '/api/browser/session');
$cookie = $bootstrap['cookie'];
$csrf = (string) ($bootstrap['body']['csrfToken'] ?? '');
$login = $request('POST', '/api/browser/session', $cookie, [
    'username' => $user->getUserName(),
    'password' => 'correct-horse-battery',
], $csrfHeaders($csrf));
$cookie = $login['cookie'];
$csrf = (string) ($login['body']['csrfToken'] ?? '');
$statusBefore = $request('GET', '/api/browser/passkeys', $cookie, null, $csrfHeaders($csrf));
$wrongPassword = $request('POST', '/api/browser/passkeys/registration/options', $cookie, [
    'name' => 'Office Mac',
    'password' => 'wrong-password',
], $csrfHeaders($csrf));
$registration = $request('POST', '/api/browser/passkeys/registration/options', $cookie, [
    'name' => 'Office Mac',
    'password' => 'correct-horse-battery',
], $csrfHeaders($csrf));

$passkeyStore = $container->get(BrowserPasskeyStore::class);
$creationOptions = $passkeyStore->deserializeCreationOptions(json_encode(
    $registration['body']['publicKey'] ?? [],
    JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES,
));
$credentialRawID = random_bytes(32);
$credential = CredentialRecord::create(
    $credentialRawID,
    'public-key',
    ['internal'],
    'none',
    EmptyTrustPath::create(),
    Uuid::v4(),
    random_bytes(77),
    $creationOptions->user->id,
    4,
    null,
    true,
    true,
    true,
);
$credentialPublicID = $passkeyStore->addCredential($user, $credential, 'Office Mac');
$statusEnrolled = $request('GET', '/api/browser/passkeys', $cookie, null, $csrfHeaders($csrf));
$recordPath = dirname(__DIR__, 2).'/var/browser-passkeys/user-'.$userID.'.json';
$recordContents = is_file($recordPath) ? (string) file_get_contents($recordPath) : '';
$found = $passkeyStore->findCredential($credentialRawID);
$duplicateRejected = false;
try {
    $passkeyStore->addCredential($user, $credential, 'Duplicate');
} catch (RuntimeException) {
    $duplicateRejected = true;
}
$originalUsername = $user->getUserName();
$user->setUserName('renamed-'.$identity);
$survivesRename = count($passkeyStore->status($user)['credentials']) === 1;
$user->setUserName($originalUsername);

$authenticationBootstrap = $request('GET', '/api/browser/session');
$authCookie = $authenticationBootstrap['cookie'];
$authCsrf = (string) ($authenticationBootstrap['body']['csrfToken'] ?? '');
$authenticationOptions = $request(
    'POST',
    '/api/browser/session/passkey/options',
    $authCookie,
    [],
    $csrfHeaders($authCsrf),
);
$malformedAuthentication = $request('POST', '/api/browser/session/passkey', $authCookie, [
    'ceremonyId' => $authenticationOptions['body']['ceremonyId'] ?? '',
    'credential' => ['rawId' => $credentialPublicID],
], $csrfHeaders($authCsrf));
$replayedAuthentication = $request('POST', '/api/browser/session/passkey', $authCookie, [
    'ceremonyId' => $authenticationOptions['body']['ceremonyId'] ?? '',
    'credential' => ['rawId' => $credentialPublicID],
], $csrfHeaders($authCsrf));

$sysopList = $request('GET', '/api/legacy/account-security/passkeys', null, null, $basic($sysop->getUserName(), 'sysop-secret'));
$wrongReset = $request('DELETE', '/api/legacy/account-security/passkeys/'.$userID, null, [
    'confirmation' => 'wrong',
], $basic($sysop->getUserName(), 'sysop-secret'));
$reset = $request('DELETE', '/api/legacy/account-security/passkeys/'.$userID, null, [
    'confirmation' => $user->getUserName(),
], $basic($sysop->getUserName(), 'sysop-secret'));
$revokedSession = $request('GET', '/api/browser/session', $cookie);
$javaBasic = $request('GET', '/api/legacy/authenticate', null, null, $basic($user->getUserName(), 'correct-horse-battery'));

$invalidConfiguration = new BrowserPasskeyStore(
    sys_get_temp_dir().'/yenda-invalid-passkey-'.$identity,
    true,
    'base64:'.base64_encode(random_bytes(32)),
    'app.example.org',
    'Yenda',
    'https://app.example.org/path',
);

$listedUser = null;
foreach ($sysopList['body']['items'] ?? [] as $item) {
    if (($item['userID'] ?? null) === $userID) {
        $listedUser = $item;
        break;
    }
}

$result = [
    'capability' => [
        'available' => $bootstrap['body']['passkeysAvailable'] ?? false,
        'statusAvailable' => $statusBefore['body']['available'] ?? false,
        'credentialsBefore' => count($statusBefore['body']['credentials'] ?? []),
    ],
    'registration' => [
        'wrongPasswordStatus' => $wrongPassword['status'],
        'optionsStatus' => $registration['status'],
        'residentKey' => $registration['body']['publicKey']['authenticatorSelection']['residentKey'] ?? null,
        'userVerification' => $registration['body']['publicKey']['authenticatorSelection']['userVerification'] ?? null,
        'attestation' => $registration['body']['publicKey']['attestation'] ?? null,
        'credentialCount' => count($statusEnrolled['body']['credentials'] ?? []),
        'credentialName' => $statusEnrolled['body']['credentials'][0]['name'] ?? null,
        'encryptedAtRest' => str_contains($recordContents, '"encrypted"')
            && !str_contains($recordContents, 'Office Mac')
            && !str_contains($recordContents, $user->getUserName()),
        'lookupMatchesUser' => ($found['userID'] ?? null) === $userID,
        'duplicateRejected' => $duplicateRejected,
        'survivesUsernameChange' => $survivesRename,
    ],
    'authentication' => [
        'optionsStatus' => $authenticationOptions['status'],
        'allowCredentialsEmpty' => ($authenticationOptions['body']['publicKey']['allowCredentials'] ?? null) === [],
        'userVerification' => $authenticationOptions['body']['publicKey']['userVerification'] ?? null,
        'malformedStatus' => $malformedAuthentication['status'],
        'replayedStatus' => $replayedAuthentication['status'],
    ],
    'sysop' => [
        'listStatus' => $sysopList['status'],
        'listedCredentialCount' => $listedUser['credentialCount'] ?? null,
        'wrongConfirmationStatus' => $wrongReset['status'],
        'resetStatus' => $reset['status'],
        'revokedSessionAuthenticated' => $revokedSession['body']['authenticated'] ?? false,
    ],
    'compatibility' => ['javaBasicStatus' => $javaBasic['status']],
    'configuration' => [
        'invalidOriginFailsReadiness' => $invalidConfiguration->readiness()['ok'] === false,
        'invalidOriginUnavailable' => !$invalidConfiguration->isAvailable(),
    ],
];

try {
    $passkeyStore->purgeAfterUserDeletion($userID);
} catch (Throwable) {
}
$kernel->shutdown();

echo json_encode($result, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
