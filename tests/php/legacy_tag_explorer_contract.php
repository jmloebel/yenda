<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-tag-explorer-contract-'.bin2hex(random_bytes(6));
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

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use App\Security\LegacyCredentialAuthenticator;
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
    $container = $kernel->getContainer();
    $services = $container->get('test.service_container');
    $entityManager = $container->get('doctrine')->getManager();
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
    $projectOne = $createProject('Tag Project');
    $projectTwo = $createProject('Other Project');
    foreach ([$guest, $editor, $admin, $outsider, $sysop, $projectOne, $projectTwo] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    foreach ([
        new YLRole($guest, $projectOne, YL_Roles::GUEST),
        new YLRole($editor, $projectOne, YL_Roles::USER),
        new YLRole($admin, $projectOne, YL_Roles::ADMIN),
        new YLRole($outsider, $projectTwo, YL_Roles::ADMIN),
    ] as $role) {
        $entityManager->persist($role);
    }

    $importGroup = $createGroup($projectOne, GroupTypes::HIGROUP_IMPORT);
    $trashGroup = $createGroup($projectOne, GroupTypes::HIGROUP_TRASH);
    $regularGroup = $createGroup($projectOne, GroupTypes::HIGROUP_REGULAR);
    $tagOne = $createGroup($projectOne, GroupTypes::HIGROUP_TAG);
    $tagTwo = $createGroup($projectOne, GroupTypes::HIGROUP_TAG);
    $otherTag = $createGroup($projectTwo, GroupTypes::HIGROUP_TAG);
    foreach ([$importGroup, $trashGroup, $regularGroup, $tagOne, $tagTwo, $otherTag] as $group) {
        $entityManager->persist($group);
    }
    $entityManager->flush();

    $projectOneId = $projectOne->getId();
    $projectTwoId = $projectTwo->getId();
    $regularGroupId = $regularGroup->getId();
    $tagOneId = $tagOne->getId();
    $tagTwoId = $tagTwo->getId();
    $otherTagId = $otherTag->getId();
    $entityManager->clear();

    $request = static function (
        string $method,
        string $path,
        string $username,
        string $password,
    ) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => '192.0.2.77',
                'HTTPS' => 'on',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            ],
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
            'cacheControl' => $response->headers->get('Cache-Control'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $guestRead = $request('GET', '/api/legacy/getTagGroups/'.$projectOneId, 'guest', 'guest-secret');
    $crossProjectRead = $request('GET', '/api/legacy/getTagGroups/'.$projectOneId, 'outsider', 'outsider-secret');
    $guestCreate = $request('POST', '/api/legacy/createTagGroup/project/'.$projectOneId.'/uuid/11111111-1111-4111-8111-111111111111', 'guest', 'guest-secret');
    $crossProjectCreate = $request('POST', '/api/legacy/createTagGroup/project/'.$projectOneId.'/uuid/22222222-2222-4222-8222-222222222222', 'outsider', 'outsider-secret');
    $editorCreate = $request('POST', '/api/legacy/createTagGroup/project/'.$projectOneId.'/uuid/33333333-3333-4333-8333-333333333333', 'editor', 'editor-secret');
    $createdTagId = is_array($editorCreate['body']) && is_numeric($editorCreate['body']['id'] ?? null)
        ? (int) $editorCreate['body']['id']
        : null;
    $createdTagExists = $createdTagId !== null && $entityManager->find(YLGroup::class, $createdTagId) instanceof YLGroup;

    $guestDelete = $request('DELETE', '/api/legacy/deleteTagGroup/'.$tagOneId, 'guest', 'guest-secret');
    $crossProjectDelete = $request('DELETE', '/api/legacy/deleteTagGroup/'.$tagOneId, 'outsider', 'outsider-secret');
    $nestedTagCopy = $request('GET', '/api/legacy/copyToGroup/'.$tagOneId.'/to/'.$tagTwoId, 'editor', 'editor-secret');
    $nestedTagMove = $request('GET', '/api/legacy/moveToGroup/'.$tagOneId.'/from/'.$regularGroupId.'/to/'.$tagTwoId, 'editor', 'editor-secret');
    $regularGroupTagCopy = $request('GET', '/api/legacy/copyToGroup/'.$regularGroupId.'/to/'.$tagTwoId, 'editor', 'editor-secret');
    $tagMembership = $request('GET', '/api/legacy/getTagIDsForBase/'.$regularGroupId, 'guest', 'guest-secret');
    $removeMembership = $request('GET', '/api/legacy/removeFromGroup/'.$regularGroupId.'/group/'.$tagTwoId, 'editor', 'editor-secret');
    $editorDelete = $request('DELETE', '/api/legacy/deleteTagGroup/'.$tagOneId, 'editor', 'editor-secret');
    $adminDeleteCreatedTag = $request('DELETE', '/api/legacy/deleteTagGroup/'.$createdTagId, 'admin', 'admin-secret');
    $sysopDeleteOtherProject = $request('DELETE', '/api/legacy/deleteTagGroup/'.$otherTagId, 'sysop', 'sysop-secret');

    $createdTagRemoved = $createdTagId !== null && !($entityManager->find(YLGroup::class, $createdTagId) instanceof YLGroup);
    $tagOneRemoved = !($entityManager->find(YLGroup::class, $tagOneId) instanceof YLGroup);
    $otherTagRemoved = !($entityManager->find(YLGroup::class, $otherTagId) instanceof YLGroup);
    $tagTwoReloaded = $entityManager->find(YLGroup::class, $tagTwoId);
    $regularMembershipRemoved = $tagTwoReloaded instanceof YLGroup && !$tagTwoReloaded->contains(
        $entityManager->find(YLGroup::class, $regularGroupId),
    );

    $notificationMessages = array_map(
        static fn (array $event): mixed => $event['payload']['message'] ?? null,
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'ids' => compact('projectOneId', 'projectTwoId', 'regularGroupId', 'tagOneId', 'tagTwoId', 'createdTagId'),
        'read' => compact('guestRead', 'crossProjectRead'),
        'create' => compact('guestCreate', 'crossProjectCreate', 'editorCreate', 'createdTagExists'),
        'delete' => compact(
            'guestDelete',
            'crossProjectDelete',
            'editorDelete',
            'tagOneRemoved',
            'adminDeleteCreatedTag',
            'createdTagRemoved',
            'sysopDeleteOtherProject',
            'otherTagRemoved',
        ),
        'membership' => compact(
            'nestedTagCopy',
            'nestedTagMove',
            'regularGroupTagCopy',
            'tagMembership',
            'removeMembership',
            'regularMembershipRemoved',
        ),
        'notifications' => $notificationMessages,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
