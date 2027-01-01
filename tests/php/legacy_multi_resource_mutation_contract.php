<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-multi-resource-contract-'.bin2hex(random_bytes(6));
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
use App\Entity\legacy\YLText;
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
    $createGroup = static function (YLProject $project, GroupTypes $type): YLGroup {
        $group = new YLGroup($type, true);
        $group->setProject($project);

        return $group;
    };
    $createText = static function (YLProject $project, string $uuid): YLText {
        $text = new YLText($uuid);
        $text->setProject($project);

        return $text;
    };

    $guest = $createUser('guest', 'guest-secret');
    $editor = $createUser('editor', 'editor-secret');
    $projectOne = $createProject('Membership Project');
    $projectTwo = $createProject('Other Membership Project');
    foreach ([$guest, $editor, $projectOne, $projectTwo] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    foreach ([
        new YLRole($guest, $projectOne, YL_Roles::GUEST),
        new YLRole($editor, $projectOne, YL_Roles::USER),
        // Both roles are deliberate: cross-project combinations must be
        // rejected even when the caller may edit each project separately.
        new YLRole($editor, $projectTwo, YL_Roles::USER),
    ] as $role) {
        $entityManager->persist($role);
    }

    $importOne = $createGroup($projectOne, GroupTypes::HIGROUP_IMPORT);
    $trashOne = $createGroup($projectOne, GroupTypes::HIGROUP_TRASH);
    $groupOne = $createGroup($projectOne, GroupTypes::HIGROUP_REGULAR);
    $groupTwo = $createGroup($projectOne, GroupTypes::HIGROUP_REGULAR);
    $importOther = $createGroup($projectTwo, GroupTypes::HIGROUP_IMPORT);
    $trashOther = $createGroup($projectTwo, GroupTypes::HIGROUP_TRASH);
    $groupOther = $createGroup($projectTwo, GroupTypes::HIGROUP_REGULAR);
    foreach ([$importOne, $trashOne, $groupOne, $groupTwo, $importOther, $trashOther, $groupOther] as $group) {
        $entityManager->persist($group);
    }

    $movable = $createText($projectOne, '10000000-0000-4000-8000-000000000001');
    $startCandidate = $createText($projectOne, '10000000-0000-4000-8000-000000000002');
    $deletable = $createText($projectOne, '10000000-0000-4000-8000-000000000003');
    $otherText = $createText($projectTwo, '20000000-0000-4000-8000-000000000001');
    foreach ([$movable, $startCandidate, $deletable, $otherText] as $text) {
        $entityManager->persist($text);
    }
    $entityManager->flush();

    $importOne->addContent($movable);
    $groupOne->addContent($startCandidate);
    $trashOne->addContent($deletable);
    $groupOther->addContent($otherText);
    foreach ([$importOne, $groupOne, $trashOne, $groupOther] as $group) {
        $entityManager->persist($group);
    }
    $entityManager->flush();

    $ids = [
        'projectOne' => $projectOne->getId(),
        'projectTwo' => $projectTwo->getId(),
        'importOne' => $importOne->getId(),
        'groupOne' => $groupOne->getId(),
        'groupTwo' => $groupTwo->getId(),
        'groupOther' => $groupOther->getId(),
        'movable' => $movable->getId(),
        'startCandidate' => $startCandidate->getId(),
        'deletable' => $deletable->getId(),
        'otherText' => $otherText->getId(),
    ];
    $entityManager->clear();

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':4';
    $request = static function (
        string $method,
        string $path,
        string $username,
        string $password,
    ) use ($kernel, $remoteAddress): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => $remoteAddress,
                'HTTPS' => 'on',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            ],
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

    $denied = [
        'guestMove' => $request('GET', '/api/legacy/moveToGroup/'.$ids['movable'].'/from/'.$ids['importOne'].'/to/'.$ids['groupOne'], 'guest', 'guest-secret'),
        'crossTargetCopy' => $request('GET', '/api/legacy/copyToGroup/'.$ids['movable'].'/to/'.$ids['groupOther'], 'editor', 'editor-secret'),
        'crossSourceMove' => $request('GET', '/api/legacy/moveToGroup/'.$ids['movable'].'/from/'.$ids['groupOther'].'/to/'.$ids['groupOne'], 'editor', 'editor-secret'),
        'crossTargetMove' => $request('GET', '/api/legacy/moveToGroup/'.$ids['movable'].'/from/'.$ids['importOne'].'/to/'.$ids['groupOther'], 'editor', 'editor-secret'),
        'crossRemove' => $request('GET', '/api/legacy/removeFromGroup/'.$ids['movable'].'/group/'.$ids['groupOther'], 'editor', 'editor-secret'),
        'crossDelete' => $request('DELETE', '/api/legacy/deleteFromProject/project/'.$ids['projectOne'].'/base/'.$ids['otherText'], 'editor', 'editor-secret'),
        'crossStart' => $request('PATCH', '/api/legacy/updateProjectStartElement/project/'.$ids['projectOne'].'/base/'.$ids['otherText'], 'editor', 'editor-secret'),
    ];
    $missingTarget = $request('GET', '/api/legacy/copyToGroup/'.$ids['movable'].'/to/999999', 'editor', 'editor-secret');

    $valid = [
        'move' => $request('GET', '/api/legacy/moveToGroup/'.$ids['movable'].'/from/'.$ids['importOne'].'/to/'.$ids['groupOne'], 'editor', 'editor-secret'),
        'copy' => $request('GET', '/api/legacy/copyToGroup/'.$ids['movable'].'/to/'.$ids['groupTwo'], 'editor', 'editor-secret'),
        'remove' => $request('GET', '/api/legacy/removeFromGroup/'.$ids['movable'].'/group/'.$ids['groupTwo'], 'editor', 'editor-secret'),
        'start' => $request('PATCH', '/api/legacy/updateProjectStartElement/project/'.$ids['projectOne'].'/base/'.$ids['startCandidate'], 'editor', 'editor-secret'),
        'delete' => $request('DELETE', '/api/legacy/deleteFromProject/project/'.$ids['projectOne'].'/base/'.$ids['deletable'], 'editor', 'editor-secret'),
    ];

    $entityManager->clear();
    $storedMovable = $entityManager->find(YLText::class, $ids['movable']);
    $storedProject = $entityManager->find(YLProject::class, $ids['projectOne']);
    $storedGroupOne = $entityManager->find(YLGroup::class, $ids['groupOne']);
    $storedGroupTwo = $entityManager->find(YLGroup::class, $ids['groupTwo']);
    $storedImportOne = $entityManager->find(YLGroup::class, $ids['importOne']);
    $storedOtherGroup = $entityManager->find(YLGroup::class, $ids['groupOther']);

    $state = [
        'movableInGroupOne' => $storedMovable instanceof YLText && $storedGroupOne?->contains($storedMovable) === true,
        'movableRemovedFromGroupTwo' => $storedMovable instanceof YLText && $storedGroupTwo?->contains($storedMovable) === false,
        'movableRemovedFromImport' => $storedMovable instanceof YLText && $storedImportOne?->contains($storedMovable) === false,
        'crossProjectGroupUntouched' => $storedMovable instanceof YLText && $storedOtherGroup?->contains($storedMovable) === false,
        'startObjectPersisted' => $storedProject?->getStartObject()?->getId() === $ids['startCandidate'],
        'trashElementDeleted' => !($entityManager->find(YLText::class, $ids['deletable']) instanceof YLText),
        'otherElementPreserved' => $entityManager->find(YLText::class, $ids['otherText']) instanceof YLText,
    ];

    $notificationMessages = array_map(
        static fn (array $event): mixed => $event['payload']['message'] ?? null,
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'ids' => $ids,
        'denied' => $denied,
        'missingTarget' => $missingTarget,
        'valid' => $valid,
        'state' => $state,
        'notifications' => $notificationMessages,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
