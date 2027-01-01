<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-user-account-contract-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\SelfOrSysopRequired;
use App\Attribute\SysopRequired;
use App\Controller\LegacyController;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use App\EventListener\LegacyUserAuthorizationListener;
use App\Kernel;
use App\Security\LegacyUserAccessChecker;
use Doctrine\DBAL\DriverManager;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;

$removeDirectory = static function (string $directory) use (&$removeDirectory): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (scandir($directory) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $path = $directory.'/'.$entry;
        is_dir($path) ? $removeDirectory($path) : @unlink($path);
    }
    @rmdir($directory);
};

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }

    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $password,
    );
    $createProject = static function (string $title): YLProject {
        $project = new YLProject();
        $project->setQuota(1048576);
        $language = new YLLanguage('de');
        $language->setProject($project);
        $project->getLanguages()->add($language);
        $project->setDefaultLanguage($language);
        $project->getMetadata()->add(new YLProjectMetadata('de', $title, $project));

        return $project;
    };

    $alice = $createUser('alice', 'alice-secret');
    $bob = $createUser('bob', 'bob-secret');
    $sysop = $createUser('sysop', 'sysop-secret');
    $project = $createProject('Account Contract Project');
    foreach ([$alice, $bob, $sysop, $project] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();
    $entityManager->persist(new YLRole($alice, $project, YL_Roles::ADMIN));
    $entityManager->flush();

    $aliceId = $alice->getId();
    $bobId = $bob->getId();
    $projectId = $project->getId();
    $entityManager->clear();

    $request = static function (
        string $method,
        string $path,
        ?string $username,
        ?string $password,
        mixed $payload = null,
    ) use ($kernel): array {
        $server = [
            'REMOTE_ADDR' => '192.0.2.83',
            'HTTPS' => 'on',
        ];
        if ($username !== null && $password !== null) {
            $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($username.':'.$password);
        }
        if ($payload !== null) {
            $server['CONTENT_TYPE'] = 'application/json';
        }
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: $server,
            content: $payload === null ? null : json_encode($payload, JSON_THROW_ON_ERROR),
        );
        $response = $kernel->handle($httpRequest);
        $body = $response->getContent();
        $decoded = null;
        if (is_string($body) && $body !== '') {
            try {
                $decoded = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                $decoded = $body;
            }
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $decoded,
            'contentType' => $response->headers->get('Content-Type'),
            'cacheControl' => $response->headers->get('Cache-Control'),
            'authentication' => $response->headers->get('X-Yenda-Authentication'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };
    $profile = static fn (int $id, string $firstName, string $lastName, string $email): array => [
        'id' => $id,
        'firstName' => $firstName,
        'lastName' => $lastName,
        'email' => $email,
    ];

    $responses = [];
    $responses['missingTarget'] = $request('PATCH', '/api/legacy/updateUser', 'alice', 'alice-secret', [
        'firstName' => 'Alice',
        'lastName' => 'Researcher',
        'email' => 'alice@example.test',
    ]);
    $responses['invalidTarget'] = $request('PATCH', '/api/legacy/updateUser', 'alice', 'alice-secret', [
        'id' => 2.5,
        'firstName' => 'Alice',
        'lastName' => 'Researcher',
        'email' => 'alice@example.test',
    ]);
    $responses['foreignProfile'] = $request(
        'PATCH',
        '/api/legacy/updateUser',
        'alice',
        'alice-secret',
        $profile($bobId, 'Compromised', 'User', 'changed@example.test'),
    );
    $responses['unknownProfile'] = $request(
        'PATCH',
        '/api/legacy/updateUser',
        'alice',
        'alice-secret',
        $profile(999999, 'Unknown', 'User', 'unknown@example.test'),
    );
    $responses['ownProfile'] = $request(
        'PATCH',
        '/api/legacy/updateUser',
        'alice',
        'alice-secret',
        $profile($aliceId, 'Alicia', 'Archaeologist', 'alicia@example.test'),
    );
    $responses['blankLastName'] = $request(
        'PATCH',
        '/api/legacy/updateUser',
        'alice',
        'alice-secret',
        $profile($aliceId, 'Invalid', '', 'invalid@example.test'),
    );
    $responses['shortPassword'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$aliceId,
        'alice',
        'alice-secret',
        'short',
    );
    $responses['foreignPassword'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$bobId,
        'alice',
        'alice-secret',
        'foreign-secret',
    );
    $responses['ownPassword'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$aliceId,
        'alice',
        'alice-secret',
        'alicia-secret',
    );
    $responses['oldAlicePassword'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');
    $responses['newAlicePassword'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alicia-secret');

    $responses['sysopUpdatesBob'] = $request(
        'PATCH',
        '/api/legacy/updateUser',
        'sysop',
        'sysop-secret',
        $profile($bobId, 'Robert', 'Builder', 'robert@example.test'),
    );
    $responses['sysopUpdatesBobPassword'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$bobId,
        'sysop',
        'sysop-secret',
        'robert-secret',
    );
    $responses['oldBobPassword'] = $request('GET', '/api/legacy/authenticate', 'bob', 'bob-secret');
    $responses['newBobPassword'] = $request('GET', '/api/legacy/authenticate', 'bob', 'robert-secret');

    $responses['adminCannotListAsSysop'] = $request('GET', '/api/legacy/sysopGetUsers', 'alice', 'alicia-secret');
    $responses['adminCannotDeleteAsSysop'] = $request('DELETE', '/api/legacy/sysopDeleteUser/'.$bobId, 'alice', 'alicia-secret');
    $responses['sysopUsers'] = $request('GET', '/api/legacy/sysopGetUsers', 'sysop', 'sysop-secret');

    $responses['sysopAddsBobToProject'] = $request(
        'POST',
        '/api/legacy/sysopAddUserToProject/project/'.$projectId.'/user/'.$bobId.'/role/USER',
        'sysop',
        'sysop-secret',
    );
    $responses['sysopProjectsForBob'] = $request(
        'GET',
        '/api/legacy/sysopGetProjectsForUser/'.$bobId,
        'sysop',
        'sysop-secret',
    );
    $responses['sysopProjectUsers'] = $request(
        'GET',
        '/api/legacy/sysopGetUsersForProject/'.$projectId,
        'sysop',
        'sysop-secret',
    );
    $responses['sysopRemovesBobFromProject'] = $request(
        'DELETE',
        '/api/legacy/sysopRemoveUserFromProject/project/'.$projectId.'/user/'.$bobId,
        'sysop',
        'sysop-secret',
    );
    $responses['sysopUpdatesQuota'] = $request(
        'POST',
        '/api/legacy/sysopUpdateProjectQuota/project/'.$projectId.'/quota/2097152',
        'sysop',
        'sysop-secret',
    );

    $responses['sysopCreatesUser'] = $request('POST', '/api/legacy/sysopCreateUser', 'sysop', 'sysop-secret', [
        'firstName' => 'Charlie',
        'lastName' => 'Curator',
        'userName' => 'charlie',
        'passwordHash' => str_repeat('a', 64),
        'email' => 'charlie@example.test',
    ]);
    $charlieId = is_array($responses['sysopCreatesUser']['body']) && is_numeric($responses['sysopCreatesUser']['body']['id'] ?? null)
        ? (int) $responses['sysopCreatesUser']['body']['id']
        : null;
    $responses['sysopCreatesBrowserUser'] = $request('POST', '/api/legacy/sysopCreateUser', 'sysop', 'sysop-secret', [
        'firstName' => 'Dana',
        'lastName' => 'Digital',
        'userName' => 'dana',
        'password' => 'dana-secret',
        'email' => 'dana@example.test',
    ]);
    $danaId = is_array($responses['sysopCreatesBrowserUser']['body']) && is_numeric($responses['sysopCreatesBrowserUser']['body']['id'] ?? null)
        ? (int) $responses['sysopCreatesBrowserUser']['body']['id']
        : null;
    $responses['browserUserCanAuthenticate'] = $request('GET', '/api/legacy/authenticate', 'dana', 'dana-secret');
    $responses['sysopDeletesBrowserUser'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteUser/'.($danaId ?? 0),
        'sysop',
        'sysop-secret',
    );
    $responses['sysopDeletesUser'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteUser/'.($charlieId ?? 0),
        'sysop',
        'sysop-secret',
    );
    $responses['missingCredentials'] = $request('PATCH', '/api/legacy/updateUserPassword/'.$aliceId, null, null, 'another-secret');

    $entityManager->clear();
    $storedAlice = $entityManager->find(YLUser::class, $aliceId);
    $storedBob = $entityManager->find(YLUser::class, $bobId);
    $storedProject = $entityManager->find(YLProject::class, $projectId);
    $storedCharlie = $charlieId === null ? null : $entityManager->find(YLUser::class, $charlieId);
    $storedDana = $danaId === null ? null : $entityManager->find(YLUser::class, $danaId);

    $sysopMethods = [
        'sysopCreateUser',
        'sysopDeleteUser',
        'sysopGetProjectsForUser',
        'sysopAddUserToProject',
        'sysopRemoveUserFromProject',
        'sysopGetUsers',
        'sysopGetUsersForProject',
        'sysopCreateProject',
        'sysopUpdateProjectQuota',
        'sysopDeleteProject',
    ];
    $missingSysopPolicies = array_values(array_filter(
        $sysopMethods,
        static fn (string $method): bool => (new ReflectionMethod(LegacyController::class, $method))->getAttributes(SysopRequired::class) === [],
    ));
    $selfPolicies = [];
    foreach (['updateUser', 'updateUserPassword'] as $method) {
        $attributes = (new ReflectionMethod(LegacyController::class, $method))->getAttributes(SelfOrSysopRequired::class);
        $policy = $attributes === [] ? null : $attributes[0]->newInstance();
        $selfPolicies[$method] = $policy === null ? null : [
            'routeParameter' => $policy->routeParameter,
            'payloadField' => $policy->payloadField,
        ];
    }

    $authorizationKernel = new class implements HttpKernelInterface {
        public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
        {
            return new Response();
        }
    };
    $unavailableListener = new LegacyUserAuthorizationListener(new LegacyUserAccessChecker(
        DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]),
    ));
    $unavailableRequest = Request::create(
        '/api/legacy/updateUser',
        'PATCH',
        server: ['CONTENT_TYPE' => 'application/json'],
        content: json_encode($profile($bobId, 'Unavailable', 'Storage', 'unavailable@example.test'), JSON_THROW_ON_ERROR),
    );
    $unavailableRequest->attributes->set('_controller', LegacyController::class.'::updateUser');
    $unavailableRequest->attributes->set('yenda.userID', $aliceId);
    $unavailableRequest->attributes->set('yenda.username', 'alice');
    $unavailableEvent = new RequestEvent($authorizationKernel, $unavailableRequest, HttpKernelInterface::MAIN_REQUEST);
    $unavailableListener->onKernelRequest($unavailableEvent);
    $unavailableResponse = $unavailableEvent->getResponse();

    echo json_encode([
        'ids' => compact('aliceId', 'bobId', 'projectId', 'charlieId', 'danaId'),
        'policies' => compact('missingSysopPolicies', 'selfPolicies') + [
            'storageUnavailable' => [
                'status' => $unavailableResponse?->getStatusCode(),
                'cacheControl' => $unavailableResponse?->headers->get('Cache-Control'),
            ],
        ],
        'responses' => $responses,
        'stored' => [
            'alice' => $storedAlice instanceof YLUser ? [
                'firstName' => $storedAlice->getFirstName(),
                'lastName' => $storedAlice->getLastName(),
                'email' => $storedAlice->getEmail(),
            ] : null,
            'bob' => $storedBob instanceof YLUser ? [
                'firstName' => $storedBob->getFirstName(),
                'lastName' => $storedBob->getLastName(),
                'email' => $storedBob->getEmail(),
            ] : null,
            'projectQuota' => $storedProject instanceof YLProject ? $storedProject->getQuota() : null,
            'charlieExists' => $storedCharlie instanceof YLUser,
            'danaExists' => $storedDana instanceof YLUser,
        ],
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
