<?php

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'browser-session-contract-secret',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-browser-session-contract-storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', false);
$kernel->boot();
$container = $kernel->getContainer();
$entityManager = $container->get('doctrine')->getManager();
if (!$entityManager instanceof EntityManagerInterface) {
    throw new RuntimeException('Doctrine entity manager unavailable.');
}

$entityManager->getConfiguration()->getMetadataCache()?->clear();
(new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

$user = new YLUser('Alice', 'Archaeologist', 'alice@example.test', 'alice', 'alice-secret');
$project = new YLProject();
$project->setQuota(1048576);
$language = new YLLanguage('de');
$language->setProject($project);
$project->getLanguages()->add($language);
$project->setDefaultLanguage($language);
$project->getMetadata()->add(new YLProjectMetadata('de', 'Session Project', $project));
$entityManager->persist($user);
$entityManager->persist($project);
$entityManager->flush();
$entityManager->persist(new YLRole($user, $project, YL_Roles::USER));
$entityManager->flush();
$testClientIp = '2001:db8::'.bin2hex(random_bytes(8));

$request = static function (
    string $method,
    string $path,
    ?string $cookieHeader = null,
    ?string $body = null,
    array $headers = [],
) use ($kernel, $testClientIp): array {
    $server = [
        'REMOTE_ADDR' => $testClientIp,
        'HTTPS' => 'on',
        'CONTENT_TYPE' => 'application/json',
    ];
    $cookies = [];
    if ($cookieHeader !== null) {
        $server['HTTP_COOKIE'] = $cookieHeader;
        [$cookieName, $cookieValue] = array_pad(explode('=', $cookieHeader, 2), 2, '');
        if ($cookieName !== '') {
            $cookies[$cookieName] = rawurldecode($cookieValue);
        }
    }
    foreach ($headers as $name => $value) {
        $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
    }
    $httpRequest = Request::create('https://app.example.org'.$path, $method, cookies: $cookies, server: $server, content: $body);
    $response = $kernel->handle($httpRequest);
    $responseCookie = null;
    $responseCookieHeader = null;
    $cookieAttributes = null;
    foreach ($response->headers->getCookies() as $candidate) {
        $candidateValue = $candidate->getValue();
        $responseCookie = is_string($candidateValue) ? $candidateValue : '';
        $responseCookieHeader = $candidate->getName().'='.rawurlencode($responseCookie);
        $cookieAttributes = [
            'name' => $candidate->getName(),
            'secure' => $candidate->isSecure(),
            'httpOnly' => $candidate->isHttpOnly(),
            'sameSite' => $candidate->getSameSite(),
        ];
    }
    $result = [
        'status' => $response->getStatusCode(),
        'body' => $response->getContent(),
        'cookie' => $responseCookie,
        'cookieHeader' => $responseCookieHeader,
        'cookieAttributes' => $cookieAttributes,
        'cacheControl' => $response->headers->get('Cache-Control'),
        'authMode' => $response->headers->get('X-Yenda-Authentication-Mode'),
        'csrfFailure' => $response->headers->get('X-Yenda-CSRF'),
        'authentication' => $response->headers->get('X-Yenda-Authentication'),
        'wwwAuthenticate' => $response->headers->get('WWW-Authenticate'),
        'retryAfter' => $response->headers->get('Retry-After'),
        'rateLimitPolicy' => $response->headers->get('X-Yenda-RateLimit-Policy'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$decode = static function (array $response): array {
    if (!is_string($response['body']) || $response['body'] === '') {
        return [];
    }
    $decoded = json_decode($response['body'], true, 32, JSON_THROW_ON_ERROR);
    return is_array($decoded) ? $decoded : [];
};

$bootstrap = $request('GET', '/api/browser/session');
$bootstrapData = $decode($bootstrap);
$preAuthCookie = $bootstrap['cookieHeader'];
$csrf = $bootstrapData['csrfToken'] ?? '';

$missingCsrf = $request(
    'POST',
    '/api/browser/session',
    $preAuthCookie,
    json_encode(['username' => 'alice', 'password' => 'alice-secret'], JSON_THROW_ON_ERROR),
);
$wrongPassword = $request(
    'POST',
    '/api/browser/session',
    $preAuthCookie,
    json_encode(['username' => 'alice', 'password' => 'wrong-secret'], JSON_THROW_ON_ERROR),
    ['X-Yenda-CSRF-Token' => $csrf],
);
$rateLimitIdentity = 'blocked-'.bin2hex(random_bytes(6));
$rateLimitAttempts = [];
for ($attempt = 0; $attempt < 6; ++$attempt) {
    $rateLimitAttempts[] = $request(
        'POST',
        '/api/browser/session',
        $preAuthCookie,
        json_encode(['username' => $rateLimitIdentity, 'password' => 'guess-'.$attempt], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $csrf],
    );
}
$rateLimitedLogin = $rateLimitAttempts[5];
$login = $request(
    'POST',
    '/api/browser/session',
    $preAuthCookie,
    json_encode(['username' => 'alice', 'password' => 'alice-secret'], JSON_THROW_ON_ERROR),
    ['X-Yenda-CSRF-Token' => $csrf],
);
$loginData = $decode($login);
$authenticatedCookie = $login['cookieHeader'];
$authenticatedCsrf = $loginData['csrfToken'] ?? '';
$notificationToken = $loginData['notificationToken'] ?? '';

$sessionStatus = $request('GET', '/api/browser/session', $authenticatedCookie);
$projectsViaSession = $request(
    'GET',
    '/api/legacy/getProjects',
    $authenticatedCookie,
    null,
    ['X-Yenda-CSRF-Token' => $authenticatedCsrf],
);
$projectsViaSessionWithStaleBasic = $request(
    'GET',
    '/api/legacy/getProjects',
    $authenticatedCookie,
    null,
    [
        'X-Yenda-CSRF-Token' => $authenticatedCsrf,
        'Authorization' => 'Basic '.base64_encode('alice:stale-browser-password'),
    ],
);
$missingMutationCsrf = $request('PATCH', '/api/legacy/updateUser', $authenticatedCookie, '{}');
$acceptedMutationCsrf = $request(
    'PATCH',
    '/api/legacy/updateUser',
    $authenticatedCookie,
    '{}',
    ['X-Yenda-CSRF-Token' => $authenticatedCsrf],
);
$basicStillWorks = $request(
    'GET',
    '/api/legacy/authenticate',
    null,
    null,
    ['Authorization' => 'Basic '.base64_encode('alice:alice-secret')],
);

$notificationService = $container->get('test.service_container')->get(LegacyNotificationService::class);
$notificationUserBeforeLogout = $notificationService->validateCredentials('session:'.$notificationToken);
$logout = $request(
    'DELETE',
    '/api/browser/session',
    $authenticatedCookie,
    null,
    ['X-Yenda-CSRF-Token' => $authenticatedCsrf],
);
$notificationUserAfterLogout = $notificationService->validateCredentials('session:'.$notificationToken);
$legacyAfterLogout = $request(
    'GET',
    '/api/legacy/getProjects',
    $authenticatedCookie,
    null,
    ['Sec-Fetch-Mode' => 'cors', 'Sec-Fetch-Dest' => 'empty'],
);

$kernel->shutdown();

echo json_encode([
    'bootstrap' => [
        'status' => $bootstrap['status'],
        'authenticated' => $bootstrapData['authenticated'] ?? null,
        'csrfLength' => strlen($csrf),
        'cacheControl' => $bootstrap['cacheControl'],
        'cookie' => $bootstrap['cookieAttributes'],
    ],
    'missingCsrf' => [
        'status' => $missingCsrf['status'],
        'header' => $missingCsrf['csrfFailure'],
    ],
    'wrongPassword' => [
        'status' => $wrongPassword['status'],
        'authentication' => $wrongPassword['authentication'],
    ],
    'rateLimitedLogin' => [
        'firstFiveStatuses' => array_map(static fn (array $response): int => $response['status'], array_slice($rateLimitAttempts, 0, 5)),
        'status' => $rateLimitedLogin['status'],
        'authentication' => $rateLimitedLogin['authentication'],
        'policy' => $rateLimitedLogin['rateLimitPolicy'],
        'hasRetryAfter' => is_string($rateLimitedLogin['retryAfter']) && (int) $rateLimitedLogin['retryAfter'] > 0,
    ],
    'login' => [
        'status' => $login['status'],
        'authenticated' => $loginData['authenticated'] ?? null,
        'username' => $loginData['user']['userName'] ?? null,
        'passwordHash' => $loginData['user']['passwordHash'] ?? null,
        'csrfLength' => strlen($authenticatedCsrf),
        'notificationTokenLength' => strlen($notificationToken),
        'authMode' => $login['authMode'],
        'rotatedCookie' => is_string($preAuthCookie) && is_string($authenticatedCookie) && $preAuthCookie !== $authenticatedCookie,
    ],
    'sessionStatus' => [
        'status' => $sessionStatus['status'],
        'authenticated' => $decode($sessionStatus)['authenticated'] ?? null,
    ],
    'projectsViaSession' => [
        'status' => $projectsViaSession['status'],
        'count' => count($decode($projectsViaSession)),
    ],
    'projectsViaSessionWithStaleBasic' => [
        'status' => $projectsViaSessionWithStaleBasic['status'],
        'count' => count($decode($projectsViaSessionWithStaleBasic)),
    ],
    'mutationCsrf' => [
        'missingStatus' => $missingMutationCsrf['status'],
        'missingHeader' => $missingMutationCsrf['csrfFailure'],
        'acceptedStatus' => $acceptedMutationCsrf['status'],
    ],
    'basicStillWorks' => $basicStillWorks['status'],
    'notificationToken' => [
        'beforeLogout' => $notificationUserBeforeLogout?->getUserName(),
        'afterLogout' => $notificationUserAfterLogout?->getUserName(),
    ],
    'logout' => $logout['status'],
    'legacyAfterLogout' => [
        'status' => $legacyAfterLogout['status'],
        'wwwAuthenticate' => $legacyAfterLogout['wwwAuthenticate'],
    ],
], JSON_THROW_ON_ERROR);
