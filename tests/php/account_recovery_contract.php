<?php

declare(strict_types=1);

$identity = 'recovery-'.bin2hex(random_bytes(8));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'account-recovery-contract-'.$identity,
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-account-recovery-storage-'.$identity,
    'YENDA_ACCOUNT_RECOVERY_ENABLED' => '1',
    'YENDA_ACCOUNT_RECOVERY_PUBLIC_URL' => 'https://app.example.org/',
    'YENDA_ACCOUNT_RECOVERY_FROM_EMAIL' => 'no-reply@app.example.org',
    'MAILER_DSN' => 'native://default',
    'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
    'YENDA_PASSWORD_ROLLBACK_KEY' => '',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLUser;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use App\Security\AccountPasswordManager;
use App\Security\AccountRecoveryService;
use App\Security\AccountRecoveryTokenStore;
use App\Security\AccountSecurityEventStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\Mailer\Envelope;
use Symfony\Component\Mailer\MailerInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Mime\RawMessage;

$kernel = new Kernel('test', false);
$kernel->boot();
$container = $kernel->getContainer()->get('test.service_container');
$entityManager = $container->get('doctrine')->getManager();
if (!$entityManager instanceof EntityManagerInterface) {
    throw new RuntimeException('Doctrine entity manager unavailable.');
}
$entityManager->getConfiguration()->getMetadataCache()?->clear();
(new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

$user = new YLUser('Alice', 'Archaeologist', 'alice@example.test', 'alice-'.$identity, 'old-secret');
$sysop = new YLUser('System', 'Operator', 'sysop@example.test', 'sysop', 'sysop-secret');
$entityManager->persist($user);
$entityManager->persist($sysop);
$entityManager->flush();
$userID = $user->getId();
$clientIP = '2001:db8::'.bin2hex(random_bytes(8));

$capturingMailer = new class implements MailerInterface {
    /** @var list<RawMessage> */
    public array $messages = [];

    public function send(RawMessage $message, ?Envelope $envelope = null): void
    {
        $this->messages[] = $message;
    }
};
$recoveryService = new AccountRecoveryService(
    $container->get('doctrine'),
    $container->get(AccountRecoveryTokenStore::class),
    $container->get(AccountPasswordManager::class),
    $container->get(AccountSecurityEventStore::class),
    $capturingMailer,
    $container->get('logger'),
    true,
    'https://app.example.org/',
    'no-reply@app.example.org',
    'memory://contract',
);
$container->set(AccountRecoveryService::class, $recoveryService);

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
        'cookie' => $responseCookie,
        'cacheControl' => $response->headers->get('Cache-Control'),
        'retryAfter' => $response->headers->get('Retry-After'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$basic = static fn (string $username, string $password): array => [
    'Authorization' => 'Basic '.base64_encode($username.':'.$password),
];

$capability = $request('GET', '/api/browser/account-recovery');
$csrf = (string) ($capability['body']['csrfToken'] ?? '');
$cookie = $capability['cookie'];
$missingCsrf = $request('POST', '/api/browser/account-recovery/request', $cookie, ['identifier' => 'unknown']);
$unknownRequest = $request(
    'POST',
    '/api/browser/account-recovery/request',
    $cookie,
    ['identifier' => 'unknown-'.$identity.'@example.test'],
    ['X-Yenda-CSRF-Token' => $csrf],
);
$knownRequest = $request(
    'POST',
    '/api/browser/account-recovery/request',
    $cookie,
    ['identifier' => $user->getUserName()],
    ['X-Yenda-CSRF-Token' => $csrf],
);
$userRecoveryStatus = $request('GET', '/api/legacy/account-security/recovery', null, null, $basic($user->getUserName(), 'old-secret'));
$sysopRecovery = $request('POST', '/api/legacy/account-security/recovery/'.$userID, null, [], $basic('sysop', 'sysop-secret'));
$sysopRecoveryStatus = $request('GET', '/api/legacy/account-security/recovery', null, null, $basic('sysop', 'sysop-secret'));
$sysopRecoveryLimited = [];
for ($attempt = 0; $attempt < 3; ++$attempt) {
    $sysopRecoveryLimited[] = $request('POST', '/api/legacy/account-security/recovery/'.$userID, null, [], $basic('sysop', 'sysop-secret'));
}
$limitedRequests = [];
for ($attempt = 0; $attempt < 4; ++$attempt) {
    $limitedRequests[] = $request(
        'POST',
        '/api/browser/account-recovery/request',
        $cookie,
        ['identifier' => 'limited-'.$identity.'@example.test'],
        ['X-Yenda-CSRF-Token' => $csrf],
    );
}

$loginBootstrap = $request('GET', '/api/browser/session');
$loginCsrf = (string) ($loginBootstrap['body']['csrfToken'] ?? '');
$login = $request(
    'POST',
    '/api/browser/session',
    $loginBootstrap['cookie'],
    ['username' => $user->getUserName(), 'password' => 'old-secret'],
    ['X-Yenda-CSRF-Token' => $loginCsrf],
);
$sessionCookie = $login['cookie'];
$notificationToken = (string) ($login['body']['notificationToken'] ?? '');
$notificationService = $container->get(LegacyNotificationService::class);
$notificationBeforeReset = $notificationService->validateCredentials('session:'.$notificationToken)?->getId();

$entityManager->clear();
$tokenStore = $container->get(AccountRecoveryTokenStore::class);
$credential = $tokenStore->issue($entityManager->find(YLUser::class, $userID));
$reset = $request(
    'POST',
    '/api/browser/account-recovery/reset',
    $cookie,
    ['token' => $credential['token'], 'password' => 'new-secure-password'],
    ['X-Yenda-CSRF-Token' => $csrf],
);
$secondReset = $request(
    'POST',
    '/api/browser/account-recovery/reset',
    $cookie,
    ['token' => $credential['token'], 'password' => 'another-secure-password'],
    ['X-Yenda-CSRF-Token' => $csrf],
);
$sessionAfterReset = $request('GET', '/api/browser/session', $sessionCookie);
$notificationAfterReset = $notificationService->validateCredentials('session:'.$notificationToken)?->getId();
$oldPassword = $request('GET', '/api/legacy/authenticate', null, null, $basic($user->getUserName(), 'old-secret'));
$newPassword = $request('GET', '/api/legacy/authenticate', null, null, $basic($user->getUserName(), 'new-secure-password'));
$userAudit = $request('GET', '/api/legacy/account-security/events', null, null, $basic($user->getUserName(), 'new-secure-password'));
$sysopAudit = $request('GET', '/api/legacy/account-security/events', null, null, $basic('sysop', 'sysop-secret'));
$statusAfterReset = $request('GET', '/api/legacy/account-security/recovery', null, null, $basic('sysop', 'sysop-secret'));
$containsSensitiveField = static function (mixed $value) use (&$containsSensitiveField): bool {
    if (!is_array($value)) {
        return false;
    }
    foreach ($value as $key => $entry) {
        if (is_string($key) && preg_match('/password|token|email|ip|path/i', $key) === 1) {
            return true;
        }
        if ($containsSensitiveField($entry)) {
            return true;
        }
    }

    return false;
};

$kernel->shutdown();

$recoveryItem = array_values(array_filter(
    $sysopRecoveryStatus['body']['items'] ?? [],
    static fn (array $item): bool => ($item['userID'] ?? null) === $userID,
))[0] ?? [];
$completedItem = array_values(array_filter(
    $statusAfterReset['body']['items'] ?? [],
    static fn (array $item): bool => ($item['userID'] ?? null) === $userID,
))[0] ?? [];
$lastMessage = $capturingMailer->messages[array_key_last($capturingMailer->messages)] ?? null;
$lastMessageBody = $lastMessage instanceof RawMessage ? $lastMessage->toString() : '';

echo json_encode([
    'capability' => [
        'status' => $capability['status'],
        'available' => $capability['body']['available'] ?? null,
        'expiresInSeconds' => $capability['body']['expiresInSeconds'] ?? null,
        'minimumPasswordLength' => $capability['body']['minimumPasswordLength'] ?? null,
        'csrfLength' => strlen($csrf),
        'noStore' => str_contains((string) $capability['cacheControl'], 'no-store'),
    ],
    'missingCsrf' => $missingCsrf['status'],
    'genericRequests' => [
        'unknown' => ['status' => $unknownRequest['status'], 'body' => $unknownRequest['body']],
        'known' => ['status' => $knownRequest['status'], 'body' => $knownRequest['body']],
        'limited' => array_map(
            static fn (array $response): array => ['status' => $response['status'], 'body' => $response['body']],
            $limitedRequests,
        ),
    ],
    'reset' => [
        'status' => $reset['status'],
        'body' => $reset['body'],
        'secondStatus' => $secondReset['status'],
        'sessionAuthenticated' => $sessionAfterReset['body']['authenticated'] ?? null,
        'notificationBefore' => $notificationBeforeReset,
        'notificationAfter' => $notificationAfterReset,
        'oldPasswordStatus' => $oldPassword['status'],
        'newPasswordStatus' => $newPassword['status'],
    ],
    'audit' => [
        'userStatus' => $userAudit['status'],
        'sysopStatus' => $sysopAudit['status'],
        'available' => $sysopAudit['body']['available'] ?? null,
        'actions' => array_values(array_unique(array_column($sysopAudit['body']['items'] ?? [], 'action'))),
        'containsSensitiveField' => $containsSensitiveField($sysopAudit['body']),
    ],
    'sysopRecovery' => [
        'userStatus' => $userRecoveryStatus['status'],
        'triggerStatus' => $sysopRecovery['status'],
        'triggerBodyKeys' => array_keys($sysopRecovery['body']),
        'overviewStatus' => $sysopRecoveryStatus['status'],
        'available' => $sysopRecoveryStatus['body']['available'] ?? null,
        'item' => $recoveryItem,
        'limitedStatuses' => array_column($sysopRecoveryLimited, 'status'),
        'limitedRetryAfter' => $sysopRecoveryLimited[2]['retryAfter'] ?? null,
        'completedStatus' => $completedItem['status'] ?? null,
        'messageCount' => count($capturingMailer->messages),
        'messageExplainsSysop' => str_contains($lastMessageBody, 'Yenda system operator')
            && str_contains($lastMessageBody, 'Yenda-Systemoperator'),
        'containsSensitiveField' => $containsSensitiveField($sysopRecoveryStatus['body']),
    ],
], JSON_THROW_ON_ERROR);
