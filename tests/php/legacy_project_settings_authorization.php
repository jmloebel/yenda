<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\ProjectAccessRequired;
use App\Controller\LegacyController;
use App\Entity\legacy\YL_Roles;
use App\EventListener\LegacyProjectAuthorizationListener;
use App\Security\LegacyProjectAccessChecker;
use App\Security\LegacyProjectResource;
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
$connection->executeStatement('CREATE TABLE ylrole (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, project_id INTEGER NOT NULL, type INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylflexmetadatatemplate (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylflexmetadataset (id INTEGER PRIMARY KEY, TEMPLATE_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylpreference (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL)');
foreach ([
    [1, 1, 7, YL_Roles::GUEST->value],
    [2, 2, 7, YL_Roles::USER->value],
    [3, 3, 7, YL_Roles::ADMIN->value],
    [4, 4, 8, YL_Roles::ADMIN->value],
] as [$id, $userId, $projectId, $type]) {
    $connection->insert('ylrole', compact('id') + ['user_id' => $userId, 'project_id' => $projectId, 'type' => $type]);
}
$connection->insert('ylflexmetadatatemplate', ['id' => 101, 'PROJECT_id' => 7]);
$connection->insert('ylflexmetadatatemplate', ['id' => 102, 'PROJECT_id' => 8]);
$connection->insert('ylflexmetadataset', ['id' => 201, 'TEMPLATE_id' => 101]);
$connection->insert('ylflexmetadataset', ['id' => 202, 'TEMPLATE_id' => 102]);
$connection->insert('ylpreference', ['id' => 301, 'PROJECT_id' => 7]);
$connection->insert('ylpreference', ['id' => 302, 'PROJECT_id' => 8]);

$listener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($connection));
$brokenConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$unavailableListener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($brokenConnection));

$exercise = static function (
    LegacyProjectAuthorizationListener $authorizationListener,
    string $controllerMethod,
    ?int $userId,
    array $attributes = [],
    string $username = 'contract-user',
) use ($kernel): array {
    $request = Request::create('/api/legacy/contract', 'GET');
    $request->attributes->set('_controller', LegacyController::class.'::'.$controllerMethod);
    if ($userId !== null) {
        $request->attributes->set('yenda.userID', $userId);
    }
    $request->attributes->set('yenda.username', $username);
    foreach ($attributes as $key => $value) {
        $request->attributes->set($key, $value);
    }
    $event = new RequestEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST);
    $authorizationListener->onKernelRequest($event);
    $response = $event->getResponse();

    return [
        'status' => $response?->getStatusCode(),
        'cacheControl' => $response?->headers->get('Cache-Control'),
    ];
};

$expectedPolicies = [
    'adminAddLanguageToProject' => [YL_Roles::ADMIN, null, null],
    'adminRemoveLanguageFromProject' => [YL_Roles::ADMIN, null, null],
    'adminAddTemplateToProject' => [YL_Roles::ADMIN, null, null],
    'adminUpdateTemplate' => [YL_Roles::ADMIN, LegacyProjectResource::TEMPLATE, 'templateID'],
    'adminUpdateTemplatePatch' => [YL_Roles::ADMIN, LegacyProjectResource::TEMPLATE, 'templateID'],
    'adminUpdateTemplateSortOrder' => [YL_Roles::ADMIN, LegacyProjectResource::TEMPLATE, 'templateID'],
    'adminRemoveTemplateFromProject' => [YL_Roles::ADMIN, LegacyProjectResource::TEMPLATE, 'templateID'],
    'adminAddSetToTemplate' => [YL_Roles::ADMIN, LegacyProjectResource::TEMPLATE, 'templateID'],
    'adminCreateSetDisplayName' => [YL_Roles::ADMIN, LegacyProjectResource::METADATA_SET, 'setID'],
    'adminUpdateSetDisplayName' => [YL_Roles::ADMIN, LegacyProjectResource::METADATA_SET, 'setID'],
    'adminRemoveSetFromTemplate' => [YL_Roles::ADMIN, LegacyProjectResource::METADATA_SET, 'setID'],
    'getProject' => [YL_Roles::GUEST, null, null],
    'updateProjectMetadata' => [YL_Roles::USER, null, null],
    'updateProjectStartElement' => [YL_Roles::USER, null, null],
    'updateProjectDefaultLanguage' => [YL_Roles::USER, null, null],
    'createPreference' => [YL_Roles::USER, null, null],
    'updatePreference' => [YL_Roles::USER, LegacyProjectResource::PREFERENCE, 'prefID'],
    'deletePreference' => [YL_Roles::USER, LegacyProjectResource::PREFERENCE, 'prefID'],
];
$additionalRoutePolicies = [
    'updateProjectStartElement' => [[YL_Roles::USER, LegacyProjectResource::BASE, 'baseID']],
];
$attributeErrors = [];
foreach ($expectedPolicies as $methodName => [$minimumRole, $resource, $resourceIdParameter]) {
    $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectAccessRequired::class);
    $policies = array_merge(
        [[$minimumRole, $resource, $resourceIdParameter]],
        $additionalRoutePolicies[$methodName] ?? [],
    );
    if (count($attributes) !== count($policies)) {
        $attributeErrors[] = $methodName.' declares the wrong number of ProjectAccessRequired policies.';
        continue;
    }
    foreach ($policies as $index => [$expectedRole, $expectedResource, $expectedParameter]) {
        $policy = $attributes[$index]->newInstance();
        if ($policy->minimumRole !== $expectedRole || $policy->resource !== $expectedResource || $policy->resourceIdParameter !== $expectedParameter) {
            $attributeErrors[] = $methodName.' has the wrong access policy at position '.$index.'.';
        }
    }
}

echo json_encode([
    'attributeErrors' => $attributeErrors,
    'policyCount' => count($expectedPolicies),
    'read' => [
        'guest' => $exercise($listener, 'getProject', 1, ['projectID' => 7]),
        'crossProject' => $exercise($listener, 'getProject', 4, ['projectID' => 7]),
    ],
    'edit' => [
        'guest' => $exercise($listener, 'updateProjectMetadata', 1, ['projectID' => 7]),
        'user' => $exercise($listener, 'updateProjectMetadata', 2, ['projectID' => 7]),
        'admin' => $exercise($listener, 'updateProjectMetadata', 3, ['projectID' => 7]),
        'crossProjectAdmin' => $exercise($listener, 'updateProjectMetadata', 4, ['projectID' => 7]),
    ],
    'admin' => [
        'user' => $exercise($listener, 'adminAddLanguageToProject', 2, ['projectID' => 7]),
        'admin' => $exercise($listener, 'adminAddLanguageToProject', 3, ['projectID' => 7]),
        'crossProjectAdmin' => $exercise($listener, 'adminAddLanguageToProject', 4, ['projectID' => 7]),
    ],
    'template' => [
        'user' => $exercise($listener, 'adminUpdateTemplatePatch', 2, ['templateID' => 101]),
        'admin' => $exercise($listener, 'adminUpdateTemplatePatch', 3, ['templateID' => 101]),
        'crossProjectAdmin' => $exercise($listener, 'adminUpdateTemplatePatch', 4, ['templateID' => 101]),
        'ownProjectAdmin' => $exercise($listener, 'adminUpdateTemplatePatch', 4, ['templateID' => 102]),
        'missing' => $exercise($listener, 'adminUpdateTemplatePatch', 3, ['templateID' => 999]),
    ],
    'metadataSet' => [
        'admin' => $exercise($listener, 'adminUpdateSetDisplayName', 3, ['setID' => 201]),
        'crossProjectAdmin' => $exercise($listener, 'adminUpdateSetDisplayName', 4, ['setID' => 201]),
    ],
    'preference' => [
        'guest' => $exercise($listener, 'updatePreference', 1, ['prefID' => 301]),
        'user' => $exercise($listener, 'updatePreference', 2, ['prefID' => 301]),
        'crossProjectAdmin' => $exercise($listener, 'updatePreference', 4, ['prefID' => 301]),
        'ownProjectAdmin' => $exercise($listener, 'updatePreference', 4, ['prefID' => 302]),
    ],
    'failure' => [
        'missingIdentity' => $exercise($listener, 'updateProjectMetadata', null, ['projectID' => 7]),
        'missingContext' => $exercise($listener, 'updateProjectMetadata', 2),
        'unavailableStorage' => $exercise($unavailableListener, 'updateProjectMetadata', 2, ['projectID' => 7]),
        'sysop' => $exercise($listener, 'adminUpdateTemplatePatch', null, ['templateID' => 999], 'sysop'),
    ],
], JSON_THROW_ON_ERROR);
