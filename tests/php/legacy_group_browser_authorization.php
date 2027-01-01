<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\ProjectAccessRequired;
use App\Attribute\ProjectPayloadAccessRequired;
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
$connection->executeStatement('CREATE TABLE ylbase (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylflexmetadatarecord (id INTEGER PRIMARY KEY, OWNER_id INTEGER NOT NULL)');
foreach ([
    [1, 1, 7, YL_Roles::GUEST->value],
    [2, 2, 7, YL_Roles::USER->value],
    [3, 3, 7, YL_Roles::ADMIN->value],
    [4, 4, 8, YL_Roles::ADMIN->value],
    [5, 5, 7, YL_Roles::USER->value],
    [6, 5, 8, YL_Roles::USER->value],
] as [$id, $userId, $projectId, $type]) {
    $connection->insert('ylrole', compact('id') + ['user_id' => $userId, 'project_id' => $projectId, 'type' => $type]);
}
$connection->insert('ylbase', ['id' => 101, 'project_id' => 7]);
$connection->insert('ylbase', ['id' => 102, 'project_id' => 8]);
$connection->insert('ylflexmetadatarecord', ['id' => 201, 'OWNER_id' => 101]);
$connection->insert('ylflexmetadatarecord', ['id' => 202, 'OWNER_id' => 102]);

$listener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($connection));
$brokenConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$unavailableListener = new LegacyProjectAuthorizationListener(new LegacyProjectAccessChecker($brokenConnection));

$exercise = static function (
    LegacyProjectAuthorizationListener $authorizationListener,
    string $controllerMethod,
    ?int $userId,
    array $attributes = [],
    string $body = '',
    string $username = 'contract-user',
) use ($kernel): array {
    $request = Request::create('/api/legacy/contract', 'PATCH', [], [], [], [], $body);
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

$routePolicies = [
    'getImportGroup' => [YL_Roles::GUEST, null, null],
    'getTrashGroup' => [YL_Roles::GUEST, null, null],
    'deleteFromProject' => [YL_Roles::USER, null, null],
    'createObject' => [YL_Roles::USER, null, null],
    'createView' => [YL_Roles::USER, LegacyProjectResource::BASE, 'objectID'],
    'createURL' => [YL_Roles::USER, null, null],
    'createText' => [YL_Roles::USER, null, null],
    'createLightTable' => [YL_Roles::USER, null, null],
    'getBaseElementByUUID' => [YL_Roles::GUEST, null, null],
    'getBaseElement' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getImage' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getScaledImage' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getTagIDsForBase' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getTagIDsForBaseUUID' => [YL_Roles::GUEST, null, null],
    'getTagCountForBase' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getTagCountForBaseUUID' => [YL_Roles::GUEST, null, null],
    'getGroups' => [YL_Roles::GUEST, null, null],
    'createGroup' => [YL_Roles::USER, null, null],
    'updateGroupSortOrder' => [YL_Roles::USER, LegacyProjectResource::BASE, 'groupID'],
    'deleteGroup' => [YL_Roles::USER, LegacyProjectResource::BASE, 'groupID'],
    'getGroupContentQuickInfo' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'groupID'],
    'getBaseQuickInfo' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
    'getBaseQuickInfoByUUID' => [YL_Roles::GUEST, null, null],
    'moveToGroup' => [YL_Roles::USER, LegacyProjectResource::BASE, 'baseID'],
    'copyToGroup' => [YL_Roles::USER, LegacyProjectResource::BASE, 'baseID'],
    'moveToTrash' => [YL_Roles::USER, LegacyProjectResource::BASE, 'baseID'],
    'removeFromGroup' => [YL_Roles::USER, LegacyProjectResource::BASE, 'baseID'],
    'createFlexMetadataRecord' => [YL_Roles::USER, LegacyProjectResource::BASE, 'baseID'],
    'getFlexMetadataRecords' => [YL_Roles::GUEST, LegacyProjectResource::BASE, 'baseID'],
];
$payloadPolicies = [
    'updateFlexMetadataRecords' => [YL_Roles::USER, LegacyProjectResource::METADATA_RECORD, true],
    'updateFlexMetadataRecord' => [YL_Roles::USER, LegacyProjectResource::METADATA_RECORD, false],
];
$additionalRoutePolicies = [
    'deleteFromProject' => [[YL_Roles::USER, LegacyProjectResource::BASE, 'baseID']],
    'moveToGroup' => [
        [YL_Roles::USER, LegacyProjectResource::BASE, 'fromGroupID'],
        [YL_Roles::USER, LegacyProjectResource::BASE, 'toGroupID'],
    ],
    'copyToGroup' => [[YL_Roles::USER, LegacyProjectResource::BASE, 'groupID']],
    'removeFromGroup' => [[YL_Roles::USER, LegacyProjectResource::BASE, 'groupID']],
];
$attributeErrors = [];
foreach ($routePolicies as $methodName => [$minimumRole, $resource, $resourceIdParameter]) {
    $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectAccessRequired::class);
    $expectedPolicies = array_merge(
        [[$minimumRole, $resource, $resourceIdParameter]],
        $additionalRoutePolicies[$methodName] ?? [],
    );
    if (count($attributes) !== count($expectedPolicies)) {
        $attributeErrors[] = $methodName.' declares the wrong number of route-based project policies.';
        continue;
    }
    foreach ($expectedPolicies as $index => [$expectedRole, $expectedResource, $expectedParameter]) {
        $policy = $attributes[$index]->newInstance();
        if ($policy->minimumRole !== $expectedRole || $policy->resource !== $expectedResource || $policy->resourceIdParameter !== $expectedParameter) {
            $attributeErrors[] = $methodName.' has the wrong route-based project policy at position '.$index.'.';
        }
    }
}
foreach ($payloadPolicies as $methodName => [$minimumRole, $resource, $collection]) {
    $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectPayloadAccessRequired::class);
    if (count($attributes) !== 1) {
        $attributeErrors[] = $methodName.' must declare exactly one payload-based project policy.';
        continue;
    }
    $policy = $attributes[0]->newInstance();
    if ($policy->minimumRole !== $minimumRole || $policy->resource !== $resource || $policy->resourceIdField !== 'id' || $policy->collection !== $collection) {
        $attributeErrors[] = $methodName.' has the wrong payload-based project policy.';
    }
}

echo json_encode([
    'attributeErrors' => $attributeErrors,
    'routePolicyCount' => count($routePolicies),
    'payloadPolicyCount' => count($payloadPolicies),
    'directRead' => [
        'guest' => $exercise($listener, 'getGroups', 1, ['projectID' => 7]),
        'crossProjectAdmin' => $exercise($listener, 'getGroups', 4, ['projectID' => 7]),
    ],
    'resourceRead' => [
        'guest' => $exercise($listener, 'getImage', 1, ['baseID' => 101]),
        'crossProjectAdmin' => $exercise($listener, 'getImage', 4, ['baseID' => 101]),
        'ownProjectAdmin' => $exercise($listener, 'getImage', 4, ['baseID' => 102]),
        'missing' => $exercise($listener, 'getImage', 1, ['baseID' => 999]),
    ],
    'directEdit' => [
        'guest' => $exercise($listener, 'createGroup', 1, ['projectID' => 7]),
        'user' => $exercise($listener, 'createGroup', 2, ['projectID' => 7]),
        'admin' => $exercise($listener, 'createGroup', 3, ['projectID' => 7]),
        'crossProjectAdmin' => $exercise($listener, 'createGroup', 4, ['projectID' => 7]),
    ],
    'resourceEdit' => [
        'guest' => $exercise($listener, 'moveToTrash', 1, ['baseID' => 101]),
        'user' => $exercise($listener, 'moveToTrash', 2, ['baseID' => 101]),
        'admin' => $exercise($listener, 'moveToTrash', 3, ['baseID' => 101]),
        'crossProjectAdmin' => $exercise($listener, 'moveToTrash', 4, ['baseID' => 101]),
    ],
    'payloadEdit' => [
        'guest' => $exercise($listener, 'updateFlexMetadataRecords', 1, body: '[{"id":201}]'),
        'user' => $exercise($listener, 'updateFlexMetadataRecords', 2, body: '[{"id":201}]'),
        'admin' => $exercise($listener, 'updateFlexMetadataRecord', 3, body: '{"id":201}'),
        'crossProjectAdmin' => $exercise($listener, 'updateFlexMetadataRecords', 4, body: '[{"id":201}]'),
        'ownProjectAdmin' => $exercise($listener, 'updateFlexMetadataRecord', 4, body: '{"id":202}'),
        'mixedProjects' => $exercise($listener, 'updateFlexMetadataRecords', 2, body: '[{"id":201},{"id":202}]'),
        'mixedProjectsWithBothRoles' => $exercise($listener, 'updateFlexMetadataRecords', 5, body: '[{"id":201},{"id":202}]'),
        'duplicateOwnRecord' => $exercise($listener, 'updateFlexMetadataRecords', 2, body: '[{"id":201},{"id":"201"}]'),
        'missingRecord' => $exercise($listener, 'updateFlexMetadataRecord', 2, body: '{"id":999}'),
        'missingID' => $exercise($listener, 'updateFlexMetadataRecord', 2, body: '{"language":"de"}'),
        'wrongShape' => $exercise($listener, 'updateFlexMetadataRecord', 2, body: '[{"id":201}]'),
        'emptyCollection' => $exercise($listener, 'updateFlexMetadataRecords', 2, body: '[]'),
        'malformedJSON' => $exercise($listener, 'updateFlexMetadataRecords', 2, body: '{'),
    ],
    'failure' => [
        'missingIdentity' => $exercise($listener, 'getGroups', null, ['projectID' => 7]),
        'unavailableRouteStorage' => $exercise($unavailableListener, 'getGroups', 2, ['projectID' => 7]),
        'unavailablePayloadStorage' => $exercise($unavailableListener, 'updateFlexMetadataRecords', 2, body: '[{"id":201}]'),
        'sysopRoute' => $exercise($listener, 'getImage', null, ['baseID' => 999], username: 'sysop'),
        'sysopPayload' => $exercise($listener, 'updateFlexMetadataRecords', null, body: '{', username: 'SYSOP'),
    ],
], JSON_THROW_ON_ERROR);
