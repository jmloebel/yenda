<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-content-editor-contract-'.bin2hex(random_bytes(6));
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

use App\Attribute\ProjectAccessRequired;
use App\Attribute\ProjectPayloadAccessRequired;
use App\Controller\LegacyController;
use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLLightTable;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use App\Security\LegacyCredentialAuthenticator;
use App\Security\LegacyProjectResource;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Psr\Log\NullLogger;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Serializer\SerializerInterface;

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
    $services = $kernel->getContainer()->get('test.service_container');
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }

    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

    $credentialAuthenticator = $services->get(LegacyCredentialAuthenticator::class);
    $serializer = $services->get('serializer');
    if (!$credentialAuthenticator instanceof LegacyCredentialAuthenticator || !$serializer instanceof SerializerInterface) {
        throw new RuntimeException('Notification dependencies unavailable.');
    }
    $notificationService = new LegacyNotificationService(
        $credentialAuthenticator,
        $serializer,
        new NullLogger(),
        $testRoot,
    );
    $services->set(LegacyNotificationService::class, $notificationService);

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Tester',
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
    $createGroup = static function (YLProject $project, GroupTypes $type): YLGroup {
        $group = new YLGroup($type, true);
        $group->setProject($project);

        return $group;
    };

    $guest = $createUser('guest', 'guest-secret');
    $editor = $createUser('editor', 'editor-secret');
    $admin = $createUser('admin', 'admin-secret');
    $outsider = $createUser('outsider', 'outsider-secret');
    $sysop = $createUser('sysop', 'sysop-secret');
    $projectOne = $createProject('Editor Project');
    $projectTwo = $createProject('Other Project');
    foreach ([$guest, $editor, $admin, $outsider, $sysop, $projectOne, $projectTwo] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    foreach ([
        new YLRole($guest, $projectOne, YL_Roles::GUEST),
        new YLRole($editor, $projectOne, YL_Roles::USER),
        new YLRole($editor, $projectTwo, YL_Roles::USER),
        new YLRole($admin, $projectOne, YL_Roles::ADMIN),
        new YLRole($outsider, $projectTwo, YL_Roles::ADMIN),
    ] as $role) {
        $entityManager->persist($role);
    }
    $importGroupOne = $createGroup($projectOne, GroupTypes::HIGROUP_IMPORT);
    $trashGroupOne = $createGroup($projectOne, GroupTypes::HIGROUP_TRASH);
    $importGroupTwo = $createGroup($projectTwo, GroupTypes::HIGROUP_IMPORT);
    $trashGroupTwo = $createGroup($projectTwo, GroupTypes::HIGROUP_TRASH);
    foreach ([$importGroupOne, $trashGroupOne, $importGroupTwo, $trashGroupTwo] as $group) {
        $entityManager->persist($group);
    }

    $objectOne = new YLObject('10000000-0000-4000-8000-000000000001');
    $objectTwo = new YLObject('10000000-0000-4000-8000-000000000002');
    $otherObject = new YLObject('20000000-0000-4000-8000-000000000001');
    $objectOne->setProject($projectOne);
    $objectTwo->setProject($projectOne);
    $otherObject->setProject($projectTwo);
    foreach ([$objectOne, $objectTwo, $otherObject] as $object) {
        $entityManager->persist($object);
    }

    $textOne = new YLText('10000000-0000-4000-8000-000000000031');
    $otherText = new YLText('20000000-0000-4000-8000-000000000031');
    $urlOne = new YLURL('https://example.test/legacy', 'Legacy URL', 'Legacy description', '10000000-0000-4000-8000-000000000032');
    $otherUrl = new YLURL('https://other.example.test', 'Other URL', 'Other description', '20000000-0000-4000-8000-000000000032');
    $lightTableOne = new YLLightTable('Legacy light table', '<petal:lighttable xmlns:petal="urn:yenda:petal"/>', '10000000-0000-4000-8000-000000000033');
    $otherLightTable = new YLLightTable('Other light table', '<petal:lighttable xmlns:petal="urn:yenda:petal"/>', '20000000-0000-4000-8000-000000000033');
    foreach ([$textOne, $urlOne, $lightTableOne] as $base) {
        $base->setProject($projectOne);
        $entityManager->persist($base);
    }
    foreach ([$otherText, $otherUrl, $otherLightTable] as $base) {
        $base->setProject($projectTwo);
        $entityManager->persist($base);
    }
    $entityManager->flush();

    $viewOne = new YLView('one.jpg', 'hash-one', 'test', $objectOne, '10000000-0000-4000-8000-000000000011');
    $viewTwo = new YLView('two.jpg', 'hash-two', 'test', $objectTwo, '10000000-0000-4000-8000-000000000012');
    $otherView = new YLView('other.jpg', 'hash-other', 'test', $otherObject, '20000000-0000-4000-8000-000000000011');
    $viewOne->setProject($projectOne);
    $viewTwo->setProject($projectOne);
    $otherView->setProject($projectTwo);
    foreach ([$viewOne, $viewTwo, $otherView] as $view) {
        $entityManager->persist($view);
    }
    $entityManager->flush();
    $objectOne->addView($viewOne);
    $objectTwo->addView($viewTwo);
    $otherObject->addView($otherView);
    $entityManager->flush();

    $projectOneId = $projectOne->getId();
    $projectTwoId = $projectTwo->getId();
    $importGroupOneId = $importGroupOne->getId();
    $objectOneId = $objectOne->getId();
    $objectTwoId = $objectTwo->getId();
    $otherObjectId = $otherObject->getId();
    $textOneId = $textOne->getId();
    $urlOneId = $urlOne->getId();
    $lightTableOneId = $lightTableOne->getId();
    $viewOneId = $viewOne->getId();
    $viewTwoId = $viewTwo->getId();
    $otherViewId = $otherView->getId();
    $entityManager->clear();

    $viewOne = $entityManager->find(YLView::class, $viewOneId);
    $otherView = $entityManager->find(YLView::class, $otherViewId);
    if (!$viewOne instanceof YLView || !$otherView instanceof YLView) {
        throw new RuntimeException('Editor fixture views unavailable.');
    }
    $layerOne = new YLLayer($viewOne, 10, 20, 30, 0.5, '10000000-0000-4000-8000-000000000021', 'legacy-one');
    $otherLayer = new YLLayer($otherView, 40, 50, 60, 0.75, '20000000-0000-4000-8000-000000000021', 'legacy-other');
    $layerOne->setProject($entityManager->find(YLProject::class, $projectOneId));
    $otherLayer->setProject($entityManager->find(YLProject::class, $projectTwoId));
    $entityManager->persist($layerOne);
    $entityManager->persist($otherLayer);
    $entityManager->flush();
    $layerOneId = $layerOne->getId();
    $otherLayerId = $otherLayer->getId();
    $entityManager->clear();

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':1';
    $request = static function (
        string $method,
        string $path,
        string $username,
        string $password,
        ?string $body = null,
    ) use ($kernel, $remoteAddress): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => $remoteAddress,
                'HTTPS' => 'on',
                'CONTENT_TYPE' => 'application/json',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            ],
            content: $body,
        );
        $response = $kernel->handle($httpRequest);
        $content = $response->getContent();
        $decoded = null;
        if (is_string($content) && $content !== '') {
            try {
                $decoded = json_decode($content, true, 512, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                $decoded = $content;
            }
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $decoded,
            'cacheControl' => $response->headers->get('Cache-Control'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $routePolicies = [
        'createObject' => [[null, null]],
        'createURL' => [[null, null]],
        'createText' => [[null, null]],
        'createLightTable' => [[null, null]],
        'createView' => [[LegacyProjectResource::BASE, 'objectID']],
        'updateObjectSortOrder' => [[LegacyProjectResource::BASE, 'objectID']],
        'setDefaultView' => [
            [LegacyProjectResource::BASE, 'objectID'],
            [LegacyProjectResource::BASE, 'contentID'],
        ],
        'updateContentOwner' => [
            [LegacyProjectResource::BASE, 'objectID'],
            [LegacyProjectResource::BASE, 'contentID'],
        ],
        'removeDefaultView' => [[LegacyProjectResource::BASE, 'objectID']],
        'updateViewSortOrder' => [[LegacyProjectResource::BASE, 'viewID']],
        'createInscription' => [[LegacyProjectResource::BASE, 'objectID']],
        'createLayer' => [[LegacyProjectResource::BASE, 'viewID']],
        'removeLayer' => [[LegacyProjectResource::BASE, 'layerID']],
        'setLayerLink' => [
            [LegacyProjectResource::BASE, 'layerID'],
            [LegacyProjectResource::BASE, 'linkID'],
        ],
        'removeLayerLink' => [[LegacyProjectResource::BASE, 'layerID']],
    ];
    $attributeErrors = [];
    foreach ($routePolicies as $methodName => $expectedPolicies) {
        $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectAccessRequired::class);
        if (count($attributes) !== count($expectedPolicies)) {
            $attributeErrors[] = $methodName.' declares the wrong number of route project policies.';
            continue;
        }
        foreach ($expectedPolicies as $index => [$resource, $resourceIdParameter]) {
            $policy = $attributes[$index]->newInstance();
            if ($policy->minimumRole !== YL_Roles::USER || $policy->resource !== $resource || $policy->resourceIdParameter !== $resourceIdParameter) {
                $attributeErrors[] = $methodName.' has the wrong route project policy at index '.$index.'.';
            }
        }
    }
    $readPolicies = ['getProjectTextElements', 'getProjectLightTableElements'];
    foreach ($readPolicies as $methodName) {
        $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectAccessRequired::class);
        $policy = count($attributes) === 1 ? $attributes[0]->newInstance() : null;
        if (!$policy instanceof ProjectAccessRequired || $policy->minimumRole !== YL_Roles::GUEST || $policy->resource !== null) {
            $attributeErrors[] = $methodName.' must require assigned-project Guest access.';
        }
    }
    $payloadPolicies = ['updateLayerProperties', 'updateURL', 'updateLightTable'];
    foreach ($payloadPolicies as $methodName) {
        $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectPayloadAccessRequired::class);
        if (count($attributes) !== 1) {
            $attributeErrors[] = $methodName.' must declare exactly one payload project policy.';
            continue;
        }
        $policy = $attributes[0]->newInstance();
        if ($policy->minimumRole !== YL_Roles::USER || $policy->resource !== LegacyProjectResource::BASE || $policy->resourceIdField !== 'id' || $policy->collection) {
            $attributeErrors[] = $methodName.' has the wrong payload project policy.';
        }
    }

    $denied = [
        'guestObjectSort' => $request('PATCH', '/api/legacy/updateObjectSortOrder/object/'.$objectOneId.'/sortorder/'.$viewOneId, 'guest', 'guest-secret'),
        'crossObjectSort' => $request('PATCH', '/api/legacy/updateObjectSortOrder/object/'.$objectOneId.'/sortorder/'.$viewOneId, 'outsider', 'outsider-secret'),
        'guestCreateView' => $request('POST', '/api/legacy/createView/object/'.$objectOneId.'/filename/test.jpg/repository/test/uuid/30000000-0000-4000-8000-000000000001', 'guest', 'guest-secret'),
        'crossCreateView' => $request('POST', '/api/legacy/createView/object/'.$objectOneId.'/filename/test.jpg/repository/test/uuid/30000000-0000-4000-8000-000000000001', 'outsider', 'outsider-secret'),
        'guestDefault' => $request('PATCH', '/api/legacy/setDefaultView/object/'.$objectOneId.'/content/'.$viewOneId, 'guest', 'guest-secret'),
        'crossOwner' => $request('PATCH', '/api/legacy/updateContentOwner/object/'.$objectOneId.'/content/'.$viewTwoId, 'outsider', 'outsider-secret'),
        'guestRemoveDefault' => $request('DELETE', '/api/legacy/removeDefaultView/object/'.$objectOneId, 'guest', 'guest-secret'),
        'crossViewSort' => $request('PATCH', '/api/legacy/updateViewSortOrder/view/'.$viewOneId.'/sortorder/'.$layerOneId, 'outsider', 'outsider-secret'),
        'guestInscription' => $request('POST', '/api/legacy/createInscription/object/'.$objectOneId.'/uuid/30000000-0000-4000-8000-000000000002', 'guest', 'guest-secret'),
        'crossInscription' => $request('POST', '/api/legacy/createInscription/object/'.$objectOneId.'/uuid/30000000-0000-4000-8000-000000000002', 'outsider', 'outsider-secret'),
        'guestLayerCreate' => $request('POST', '/api/legacy/createLayer/'.$viewOneId, 'guest', 'guest-secret', '{"red":1}'),
        'crossLayerCreate' => $request('POST', '/api/legacy/createLayer/'.$viewOneId, 'outsider', 'outsider-secret', '{"red":1}'),
        'guestLayerUpdate' => $request('PATCH', '/api/legacy/updateLayerProperties', 'guest', 'guest-secret', json_encode(['id' => $layerOneId, 'red' => 99], JSON_THROW_ON_ERROR)),
        'crossLayerUpdate' => $request('PATCH', '/api/legacy/updateLayerProperties', 'outsider', 'outsider-secret', json_encode(['id' => $layerOneId, 'red' => 99], JSON_THROW_ON_ERROR)),
        'guestLayerDelete' => $request('DELETE', '/api/legacy/removeLayer/'.$layerOneId, 'guest', 'guest-secret'),
        'crossLayerDelete' => $request('DELETE', '/api/legacy/removeLayer/'.$layerOneId, 'outsider', 'outsider-secret'),
        'guestLayerLink' => $request('PATCH', '/api/legacy/setLayerLink/layer/'.$layerOneId.'/link/'.$objectTwoId, 'guest', 'guest-secret'),
        'crossLayerLink' => $request('PATCH', '/api/legacy/setLayerLink/layer/'.$layerOneId.'/link/'.$objectTwoId, 'outsider', 'outsider-secret'),
        'guestLayerUnlink' => $request('DELETE', '/api/legacy/removeLayerLink/'.$layerOneId, 'guest', 'guest-secret'),
        'crossLayerUnlink' => $request('DELETE', '/api/legacy/removeLayerLink/'.$layerOneId, 'outsider', 'outsider-secret'),
        'guestCreateURL' => $request('POST', '/api/legacy/createURL/'.$projectOneId, 'guest', 'guest-secret', '{"url":"https://denied.example","title":"Denied","lastAccess":"","uuid":"30000000-0000-4000-8000-000000000040"}'),
        'crossCreateURL' => $request('POST', '/api/legacy/createURL/'.$projectOneId, 'outsider', 'outsider-secret', '{"url":"https://denied.example","title":"Denied","lastAccess":"","uuid":"30000000-0000-4000-8000-000000000040"}'),
        'guestCreateText' => $request('POST', '/api/legacy/createText/project/'.$projectOneId.'/uuid/30000000-0000-4000-8000-000000000041', 'guest', 'guest-secret'),
        'crossCreateText' => $request('POST', '/api/legacy/createText/project/'.$projectOneId.'/uuid/30000000-0000-4000-8000-000000000041', 'outsider', 'outsider-secret'),
        'guestCreateLightTable' => $request('POST', '/api/legacy/createLightTable/'.$projectOneId, 'guest', 'guest-secret', '{"title":"Denied","xml":"","uuid":"30000000-0000-4000-8000-000000000042"}'),
        'crossCreateLightTable' => $request('POST', '/api/legacy/createLightTable/'.$projectOneId, 'outsider', 'outsider-secret', '{"title":"Denied","xml":"","uuid":"30000000-0000-4000-8000-000000000042"}'),
        'guestUpdateURL' => $request('PATCH', '/api/legacy/updateURL', 'guest', 'guest-secret', json_encode(['id' => $urlOneId], JSON_THROW_ON_ERROR)),
        'crossUpdateURL' => $request('PATCH', '/api/legacy/updateURL', 'outsider', 'outsider-secret', json_encode(['id' => $urlOneId], JSON_THROW_ON_ERROR)),
        'guestUpdateLightTable' => $request('PATCH', '/api/legacy/updateLightTable', 'guest', 'guest-secret', json_encode(['id' => $lightTableOneId], JSON_THROW_ON_ERROR)),
        'crossUpdateLightTable' => $request('PATCH', '/api/legacy/updateLightTable', 'outsider', 'outsider-secret', json_encode(['id' => $lightTableOneId], JSON_THROW_ON_ERROR)),
    ];
    $failClosed = [
        'missingObject' => $request('PATCH', '/api/legacy/updateObjectSortOrder/object/999999/sortorder/1', 'editor', 'editor-secret'),
        'missingDefaultContent' => $request('PATCH', '/api/legacy/setDefaultView/object/'.$objectOneId.'/content/999999', 'editor', 'editor-secret'),
        'missingLayer' => $request('PATCH', '/api/legacy/updateLayerProperties', 'editor', 'editor-secret', '{"id":999999,"red":99}'),
        'missingLinkTarget' => $request('PATCH', '/api/legacy/setLayerLink/layer/'.$layerOneId.'/link/999999', 'editor', 'editor-secret'),
        'missingPayloadID' => $request('PATCH', '/api/legacy/updateLayerProperties', 'editor', 'editor-secret', '{"red":99}'),
        'malformedPayload' => $request('PATCH', '/api/legacy/updateLayerProperties', 'editor', 'editor-secret', '{'),
        'missingURL' => $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', '{"id":999999,"url":"https://missing.example","title":"Missing","lastAccess":""}'),
        'missingURLID' => $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', '{"title":"Missing"}'),
        'malformedURL' => $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', '{'),
        'invalidURLFields' => $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', json_encode(['id' => $urlOneId, 'url' => ['invalid'], 'title' => 'Invalid', 'lastAccess' => ''], JSON_THROW_ON_ERROR)),
        'wrongURLType' => $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', json_encode(['id' => $lightTableOneId, 'url' => 'https://wrong.example', 'title' => 'Wrong', 'lastAccess' => ''], JSON_THROW_ON_ERROR)),
        'missingLightTable' => $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', '{"id":999999,"title":"Missing","xml":""}'),
        'missingLightTableID' => $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', '{"title":"Missing","xml":""}'),
        'malformedLightTable' => $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', '{'),
        'invalidLightTableFields' => $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', json_encode(['id' => $lightTableOneId, 'title' => ['invalid'], 'xml' => ''], JSON_THROW_ON_ERROR)),
        'wrongLightTableType' => $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', json_encode(['id' => $urlOneId, 'title' => 'Wrong', 'xml' => ''], JSON_THROW_ON_ERROR)),
        'invalidCreateURLFields' => $request('POST', '/api/legacy/createURL/'.$projectOneId, 'editor', 'editor-secret', json_encode(['url' => ['invalid'], 'title' => 'Invalid', 'lastAccess' => ''], JSON_THROW_ON_ERROR)),
        'invalidCreateLightTableFields' => $request('POST', '/api/legacy/createLightTable/'.$projectOneId, 'editor', 'editor-secret', json_encode(['title' => ['invalid'], 'xml' => ''], JSON_THROW_ON_ERROR)),
    ];

    $createURL = $request('POST', '/api/legacy/createURL/'.$projectOneId, 'editor', 'editor-secret', json_encode([
        'base' => 'YLURL',
        'url' => 'https://created.example.test/resource',
        'title' => 'Created URL',
        'lastAccess' => 'Created description',
        'uuid' => '30000000-0000-4000-8000-000000000050',
    ], JSON_THROW_ON_ERROR));
    $createdURLId = is_array($createURL['body']) && is_numeric($createURL['body']['id'] ?? null) ? (int) $createURL['body']['id'] : null;
    $createText = $request('POST', '/api/legacy/createText/project/'.$projectOneId.'/uuid/30000000-0000-4000-8000-000000000051', 'editor', 'editor-secret');
    $createdTextId = is_array($createText['body']) && is_numeric($createText['body']['id'] ?? null) ? (int) $createText['body']['id'] : null;
    $createLightTable = $request('POST', '/api/legacy/createLightTable/'.$projectOneId, 'editor', 'editor-secret', json_encode([
        'base' => 'YLLightTable',
        'title' => 'Created light table',
        'xml' => '<petal:lighttable xmlns:petal="urn:yenda:petal"><petal:frame id="initial"/></petal:lighttable>',
        'uuid' => '30000000-0000-4000-8000-000000000052',
    ], JSON_THROW_ON_ERROR));
    $createdLightTableId = is_array($createLightTable['body']) && is_numeric($createLightTable['body']['id'] ?? null) ? (int) $createLightTable['body']['id'] : null;

    $textMetadataPayload = is_array($createText['body']) && is_array($createText['body']['metadata'] ?? null)
        ? $createText['body']['metadata']
        : [];
    foreach ($textMetadataPayload as $recordIndex => $record) {
        foreach (($record['contents'] ?? []) as $entryIndex => $entry) {
            if (($entry['key'] ?? null) === 'HIBase.title') {
                $textMetadataPayload[$recordIndex]['contents'][$entryIndex]['value'] = 'Updated text title';
            }
            if (($entry['key'] ?? null) === 'HIBase.content') {
                $textMetadataPayload[$recordIndex]['contents'][$entryIndex]['value'] = '<span class="bold">Legacy text</span>';
            }
        }
    }
    $updateText = $request('PATCH', '/api/legacy/updateFlexMetadataRecords', 'editor', 'editor-secret', json_encode($textMetadataPayload, JSON_THROW_ON_ERROR));
    $updateURL = $request('PATCH', '/api/legacy/updateURL', 'editor', 'editor-secret', json_encode([
        'id' => $urlOneId,
        'base' => 'YLURL',
        'url' => 'https://updated.example.test/resource',
        'title' => 'Updated URL',
        'lastAccess' => '<span class="italic">Updated description</span>',
    ], JSON_THROW_ON_ERROR));
    $updatedLightTableXML = '<petal:lighttable xmlns:petal="urn:yenda:petal"><petal:frame id="updated" x="17"/></petal:lighttable>';
    $updateLightTable = $request('PATCH', '/api/legacy/updateLightTable', 'editor', 'editor-secret', json_encode([
        'id' => $lightTableOneId,
        'base' => 'YLLightTable',
        'title' => 'Updated light table',
        'xml' => $updatedLightTableXML,
        'timestamp' => 1722168000123,
    ], JSON_THROW_ON_ERROR));

    $guestTextList = $request('GET', '/api/legacy/getProjectTextElements/'.$projectOneId, 'guest', 'guest-secret');
    $guestLightTableList = $request('GET', '/api/legacy/getProjectLightTableElements/'.$projectOneId, 'guest', 'guest-secret');
    $crossTextList = $request('GET', '/api/legacy/getProjectTextElements/'.$projectOneId, 'outsider', 'outsider-secret');
    $crossLightTableList = $request('GET', '/api/legacy/getProjectLightTableElements/'.$projectOneId, 'outsider', 'outsider-secret');
    $sysopOtherTextList = $request('GET', '/api/legacy/getProjectTextElements/'.$projectTwoId, 'sysop', 'sysop-secret');
    $sysopOtherLightTableList = $request('GET', '/api/legacy/getProjectLightTableElements/'.$projectTwoId, 'sysop', 'sysop-secret');

    $createdObject = $request('POST', '/api/legacy/createObject/project/'.$projectOneId.'/uuid/30000000-0000-4000-8000-000000000010', 'editor', 'editor-secret');
    $createdObjectId = is_array($createdObject['body']) && is_numeric($createdObject['body']['id'] ?? null)
        ? (int) $createdObject['body']['id']
        : null;
    $adminObjectSort = $request('PATCH', '/api/legacy/updateObjectSortOrder/object/'.$objectOneId.'/sortorder/'.$viewOneId.','.$viewTwoId, 'admin', 'admin-secret');
    $objectSortPersisted = $entityManager->find(YLObject::class, $objectOneId)?->getSortOrder() === $viewOneId.','.$viewTwoId;
    $foreignContentDefault = $request('PATCH', '/api/legacy/setDefaultView/object/'.$objectOneId.'/content/'.$viewTwoId, 'editor', 'editor-secret');
    $setDefault = $request('PATCH', '/api/legacy/setDefaultView/object/'.$objectOneId.'/content/'.$viewOneId, 'editor', 'editor-secret');
    $defaultViewSet = $entityManager->find(YLObject::class, $objectOneId)?->getDefaultView()?->getId() === $viewOneId;
    $removeDefault = $request('DELETE', '/api/legacy/removeDefaultView/object/'.$objectOneId, 'editor', 'editor-secret');
    $defaultViewRemoved = $entityManager->find(YLObject::class, $objectOneId)?->getDefaultView() === null;
    $crossProjectOwner = $request('PATCH', '/api/legacy/updateContentOwner/object/'.$objectOneId.'/content/'.$otherViewId, 'editor', 'editor-secret');
    $moveOwner = $request('PATCH', '/api/legacy/updateContentOwner/object/'.$objectOneId.'/content/'.$viewTwoId, 'editor', 'editor-secret');
    $entityManager->clear();
    $movedView = $entityManager->find(YLView::class, $viewTwoId);
    $contentOwnerMoved = $movedView instanceof YLView && $movedView->getObject()->getId() === $objectOneId;
    $viewSort = $request('PATCH', '/api/legacy/updateViewSortOrder/view/'.$viewOneId.'/sortorder/'.$layerOneId, 'editor', 'editor-secret');
    $inscription = $request('POST', '/api/legacy/createInscription/object/'.$objectOneId.'/uuid/30000000-0000-4000-8000-000000000020', 'editor', 'editor-secret');
    $inscriptionId = is_array($inscription['body']) && is_numeric($inscription['body']['id'] ?? null)
        ? (int) $inscription['body']['id']
        : null;
    $layerCreatePayload = json_encode([
        'red' => 11,
        'green' => 22,
        'blue' => 33,
        'opacity' => 0.6,
        'uuid' => '30000000-0000-4000-8000-000000000030',
    ], JSON_THROW_ON_ERROR);
    $createLayer = $request('POST', '/api/legacy/createLayer/'.$viewOneId, 'editor', 'editor-secret', $layerCreatePayload);
    $createdLayerId = is_array($createLayer['body']) && is_numeric($createLayer['body']['id'] ?? null)
        ? (int) $createLayer['body']['id']
        : null;
    $legacyPolygon = 'R{0.1000,0.2000,0.3000,0.4000}';
    $updateLayer = $request('PATCH', '/api/legacy/updateLayerProperties', 'editor', 'editor-secret', json_encode([
        'id' => $createdLayerId,
        'red' => 101,
        'green' => 102,
        'blue' => 103,
        'opacity' => 0.42,
        'polygons' => $legacyPolygon,
    ], JSON_THROW_ON_ERROR));
    $crossProjectTargetLink = $request('PATCH', '/api/legacy/setLayerLink/layer/'.$createdLayerId.'/link/'.$otherObjectId, 'editor', 'editor-secret');
    $setLink = $request('PATCH', '/api/legacy/setLayerLink/layer/'.$createdLayerId.'/link/'.$objectTwoId, 'editor', 'editor-secret');
    $entityManager->clear();
    $linkedLayer = $entityManager->find(YLLayer::class, $createdLayerId);
    $linkSet = $linkedLayer instanceof YLLayer && $linkedLayer->getLink()?->getId() === $objectTwoId;
    $polygonPreserved = $linkedLayer instanceof YLLayer && $linkedLayer->getPolygons() === $legacyPolygon;
    $removeLink = $request('DELETE', '/api/legacy/removeLayerLink/'.$createdLayerId, 'editor', 'editor-secret');
    $entityManager->clear();
    $unlinkedLayer = $entityManager->find(YLLayer::class, $createdLayerId);
    $linkRemoved = $unlinkedLayer instanceof YLLayer && $unlinkedLayer->getLink() === null;
    $removeLayer = $request('DELETE', '/api/legacy/removeLayer/'.$createdLayerId, 'editor', 'editor-secret');
    $entityManager->clear();
    $layerRemoved = !($entityManager->find(YLLayer::class, $createdLayerId) instanceof YLLayer);
    $sysopViewSort = $request('PATCH', '/api/legacy/updateViewSortOrder/view/'.$otherViewId.'/sortorder/'.$otherLayerId, 'sysop', 'sysop-secret');

    $createdObjectPersisted = $createdObjectId !== null && $entityManager->find(YLObject::class, $createdObjectId) instanceof YLObject;
    $createdObjectInImport = $createdObjectId !== null
        && $entityManager->find(YLGroup::class, $importGroupOneId)?->contains($entityManager->find(YLObject::class, $createdObjectId));
    $createdInscriptionPersisted = $inscriptionId !== null && $entityManager->find(\App\Entity\legacy\YLInscription::class, $inscriptionId) instanceof \App\Entity\legacy\YLInscription;
    $viewSortPersisted = $entityManager->find(YLView::class, $viewOneId)?->getSortOrder() === (string) $layerOneId;
    $sysopSortPersisted = $entityManager->find(YLView::class, $otherViewId)?->getSortOrder() === (string) $otherLayerId;

    $entityManager->clear();
    $createdTextEntity = $createdTextId !== null ? $entityManager->find(YLText::class, $createdTextId) : null;
    $updatedTextTitle = null;
    $updatedTextContent = null;
    if ($createdTextEntity instanceof YLText) {
        foreach ($createdTextEntity->getMetadata() as $record) {
            $updatedTextTitle ??= $record->findValue('HIBase', 'title');
            $updatedTextContent ??= $record->findValue('HIBase', 'content');
        }
    }
    $updatedURLEntity = $entityManager->find(YLURL::class, $urlOneId);
    $updatedLightTableEntity = $entityManager->find(YLLightTable::class, $lightTableOneId);
    $createdURLInImport = $createdURLId !== null
        && $entityManager->find(YLGroup::class, $importGroupOneId)?->contains($entityManager->find(YLURL::class, $createdURLId));
    $createdTextInImport = $createdTextId !== null
        && $entityManager->find(YLGroup::class, $importGroupOneId)?->contains($createdTextEntity);
    $createdLightTableInImport = $createdLightTableId !== null
        && $entityManager->find(YLGroup::class, $importGroupOneId)?->contains($entityManager->find(YLLightTable::class, $createdLightTableId));
    $createdLightTableEntity = $createdLightTableId !== null ? $entityManager->find(YLLightTable::class, $createdLightTableId) : null;
    $createdLightTableUsesDirectFields = $createdLightTableEntity instanceof YLLightTable && $createdLightTableEntity->getMetadata()->count() === 0;
    $urlPersisted = $updatedURLEntity instanceof YLURL
        && $updatedURLEntity->getUrl() === 'https://updated.example.test/resource'
        && $updatedURLEntity->getTitle() === 'Updated URL'
        && $updatedURLEntity->getLastAccess() === '<span class="italic">Updated description</span>';
    $lightTablePersisted = $updatedLightTableEntity instanceof YLLightTable
        && $updatedLightTableEntity->getTitle() === 'Updated light table'
        && $updatedLightTableEntity->getXml() === $updatedLightTableXML
        && $updatedLightTableEntity->getTimestamp() === 1722168000123;

    $notificationMessages = array_map(
        static fn (array $event): mixed => $event['payload']['message'] ?? null,
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'attributeErrors' => $attributeErrors,
        'routePolicyCount' => count($routePolicies),
        'readPolicyCount' => count($readPolicies),
        'payloadPolicyCount' => count($payloadPolicies),
        'ids' => compact('projectOneId', 'projectTwoId', 'objectOneId', 'objectTwoId', 'viewOneId', 'viewTwoId', 'layerOneId', 'textOneId', 'urlOneId', 'lightTableOneId', 'createdObjectId', 'createdLayerId', 'createdURLId', 'createdTextId', 'createdLightTableId'),
        'denied' => $denied,
        'failClosed' => $failClosed,
        'object' => compact(
            'createdObject',
            'createdObjectPersisted',
            'createdObjectInImport',
            'adminObjectSort',
            'objectSortPersisted',
            'foreignContentDefault',
            'setDefault',
            'defaultViewSet',
            'removeDefault',
            'defaultViewRemoved',
            'crossProjectOwner',
            'moveOwner',
            'contentOwnerMoved',
            'inscription',
            'createdInscriptionPersisted',
        ),
        'layer' => compact(
            'viewSort',
            'viewSortPersisted',
            'createLayer',
            'updateLayer',
            'polygonPreserved',
            'crossProjectTargetLink',
            'setLink',
            'linkSet',
            'removeLink',
            'linkRemoved',
            'removeLayer',
            'layerRemoved',
            'sysopViewSort',
            'sysopSortPersisted',
        ),
        'contentFamilies' => compact(
            'createURL',
            'createdURLInImport',
            'createText',
            'createdTextInImport',
            'createLightTable',
            'createdLightTableInImport',
            'createdLightTableUsesDirectFields',
            'updateText',
            'updatedTextTitle',
            'updatedTextContent',
            'updateURL',
            'urlPersisted',
            'updateLightTable',
            'lightTablePersisted',
            'guestTextList',
            'guestLightTableList',
            'crossTextList',
            'crossLightTableList',
            'sysopOtherTextList',
            'sysopOtherLightTableList',
        ),
        'notifications' => $notificationMessages,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
