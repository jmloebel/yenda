<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\AnyProjectAdminRequired;
use App\Attribute\ProjectAdminRequired;
use App\Controller\LegacyController;
use App\EventListener\LegacyProjectAuthorizationListener;
use App\Security\LegacyProjectAccessChecker;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;

$kernel = new class implements HttpKernelInterface {
    public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
    {
        return new Response();
    }
};

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('CREATE TABLE ylrole (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, project_id INTEGER NOT NULL, type TEXT NOT NULL)');
$roles = [
    [1, 1, 7, '0'],
    [2, 2, 7, '1'],
    [3, 3, 7, '2'],
    [4, 4, 8, 'ADMIN'],
    [5, 5, 7, 'UNKNOWN'],
    [6, 6, 7, 'USER'],
    [7, 6, 8, 'ADMIN'],
];
foreach ($roles as [$id, $userId, $projectId, $type]) {
    $connection->insert('ylrole', compact('id') + ['user_id' => $userId, 'project_id' => $projectId, 'type' => $type]);
}

$listener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($connection));
$brokenConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$unavailableListener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($brokenConnection));

$exercise = static function (
    LegacyProjectAuthorizationListener $authorizationListener,
    string $controllerMethod,
    ?int $userId,
    ?int $projectId,
    string $username = 'contract-user',
) use ($kernel): array {
    $request = Request::create('/api/legacy/contract', 'GET');
    $request->attributes->set('_controller', LegacyController::class.'::'.$controllerMethod);
    if ($userId !== null) {
        $request->attributes->set('yenda.userID', $userId);
    }
    if ($projectId !== null) {
        $request->attributes->set('projectID', $projectId);
    }
    $request->attributes->set('yenda.username', $username);
    $event = new RequestEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST);
    $authorizationListener->onKernelRequest($event);
    $response = $event->getResponse();

    return [
        'status' => $response?->getStatusCode(),
        'cacheControl' => $response?->headers->get('Cache-Control'),
    ];
};

$projectAdminMethods = [
    'adminGetRoleInProject',
    'adminSetProjectRole',
    'adminRemoveUserFromProject',
    'adminGetProjectUsers',
    'adminAddUserToProject',
];
$anyAdminMethods = [
    'adminGetUserByID',
    'adminGetUserByUserName',
    'adminGetUsers',
];
$attributeErrors = [];
foreach ($projectAdminMethods as $methodName) {
    $method = new ReflectionMethod(LegacyController::class, $methodName);
    if ($method->getAttributes(ProjectAdminRequired::class) === []) {
        $attributeErrors[] = $methodName.' lacks ProjectAdminRequired.';
    }
}
foreach ($anyAdminMethods as $methodName) {
    $method = new ReflectionMethod(LegacyController::class, $methodName);
    if ($method->getAttributes(AnyProjectAdminRequired::class) === []) {
        $attributeErrors[] = $methodName.' lacks AnyProjectAdminRequired.';
    }
}

echo json_encode([
    'attributeErrors' => $attributeErrors,
    'project' => [
        'guest' => $exercise($listener, 'adminGetProjectUsers', 1, 7),
        'user' => $exercise($listener, 'adminGetProjectUsers', 2, 7),
        'admin' => $exercise($listener, 'adminGetProjectUsers', 3, 7),
        'crossProjectAdmin' => $exercise($listener, 'adminGetProjectUsers', 4, 7),
        'unknownRole' => $exercise($listener, 'adminGetProjectUsers', 5, 7),
        'sysop' => $exercise($listener, 'adminGetProjectUsers', null, 7, 'sysop'),
        'missingIdentity' => $exercise($listener, 'adminGetProjectUsers', null, 7),
        'missingProjectContext' => $exercise($listener, 'adminGetProjectUsers', 3, null),
        'storageUnavailable' => $exercise($unavailableListener, 'adminGetProjectUsers', 3, 7),
    ],
    'anyProject' => [
        'guest' => $exercise($listener, 'adminGetUsers', 1, null),
        'user' => $exercise($listener, 'adminGetUsers', 2, null),
        'admin' => $exercise($listener, 'adminGetUsers', 3, null),
        'adminInOtherProject' => $exercise($listener, 'adminGetUsers', 4, null),
        'mixedRolesWithAdmin' => $exercise($listener, 'adminGetUsers', 6, null),
        'unknownRole' => $exercise($listener, 'adminGetUsers', 5, null),
        'sysop' => $exercise($listener, 'adminGetUsers', null, null, 'SYSOP'),
    ],
], JSON_THROW_ON_ERROR);
