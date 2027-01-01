<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-trash-lifecycle-contract-'.bin2hex(random_bytes(6));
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
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use App\Security\LegacyCredentialAuthenticator;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\DBAL\Connection;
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
    $connection = $entityManager->getConnection();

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
    $createObject = static function (YLProject $project): YLObject {
        $object = new YLObject();
        $object->setProject($project);

        return $object;
    };
    $createView = static function (YLProject $project, YLObject $object, string $filename): YLView {
        $view = new YLView($filename, hash('sha256', $filename), '', $object);
        $view->setProject($project);
        $view->setLayers(new ArrayCollection());

        return $view;
    };
    $createLayer = static function (YLProject $project, YLView $view): YLLayer {
        $layer = new YLLayer($view, 12, 34, 56, 0.75);
        $layer->setProject($project);

        return $layer;
    };
    $request = static function (
        string $path,
        string $username,
        string $password,
    ) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            'GET',
            server: [
                'REMOTE_ADDR' => '2001:db8:30::7',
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
    $membershipCount = static function (Connection $connection, int $groupId, int $baseId): int {
        return (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :group AND contents_id = :base',
            ['group' => $groupId, 'base' => $baseId],
        );
    };

    $editor = new YLUser('Edith', 'Editor', 'editor@example.test', 'editor', 'editor-secret');
    $guest = new YLUser('Greta', 'Guest', 'guest@example.test', 'guest', 'guest-secret');
    $mainProject = $createProject('Object trash project');
    $rollbackProject = $createProject('Rollback project');
    $damagedProject = $createProject('Damaged project');
    foreach ([$editor, $guest, $mainProject, $rollbackProject, $damagedProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    foreach ([$mainProject, $rollbackProject, $damagedProject] as $project) {
        $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    }
    $entityManager->persist(new YLRole($guest, $mainProject, YL_Roles::GUEST));

    $mainImport = $createGroup($mainProject, GroupTypes::HIGROUP_IMPORT);
    $mainTrash = $createGroup($mainProject, GroupTypes::HIGROUP_TRASH);
    $mainRegular = $createGroup($mainProject, GroupTypes::HIGROUP_REGULAR);
    $mainTag = $createGroup($mainProject, GroupTypes::HIGROUP_TAG);
    $rollbackImport = $createGroup($rollbackProject, GroupTypes::HIGROUP_IMPORT);
    $rollbackTrash = $createGroup($rollbackProject, GroupTypes::HIGROUP_TRASH);
    $rollbackRegular = $createGroup($rollbackProject, GroupTypes::HIGROUP_REGULAR);
    $rollbackTag = $createGroup($rollbackProject, GroupTypes::HIGROUP_TAG);
    $damagedImport = $createGroup($damagedProject, GroupTypes::HIGROUP_IMPORT);
    foreach ([
        $mainImport,
        $mainTrash,
        $mainRegular,
        $mainTag,
        $rollbackImport,
        $rollbackTrash,
        $rollbackRegular,
        $rollbackTag,
        $damagedImport,
    ] as $group) {
        $entityManager->persist($group);
    }

    $mainObject = $createObject($mainProject);
    $linkHolder = $createObject($mainProject);
    $standaloneSource = $createObject($mainProject);
    $rollbackHolder = $createObject($rollbackProject);
    foreach ([$mainObject, $linkHolder, $standaloneSource, $rollbackHolder] as $object) {
        $entityManager->persist($object);
    }
    $entityManager->flush();

    $mainView = $createView($mainProject, $mainObject, 'main.jpg');
    $mainInscription = new YLInscription($mainObject);
    $mainInscription->setProject($mainProject);
    $linkView = $createView($mainProject, $linkHolder, 'links.jpg');
    $standaloneView = $createView($mainProject, $standaloneSource, 'standalone.jpg');
    $rollbackView = $createView($rollbackProject, $rollbackHolder, 'rollback-links.jpg');
    foreach ([$mainView, $mainInscription, $linkView, $standaloneView, $rollbackView] as $content) {
        $entityManager->persist($content);
    }
    $entityManager->flush();

    $mainObject->addView($mainView);
    $mainObject->addView($mainInscription);
    $mainObject->setDefaultView($mainView);
    $linkHolder->addView($linkView);
    $standaloneSource->addView($standaloneView);
    $standaloneSource->setDefaultView($standaloneView);
    $rollbackHolder->addView($rollbackView);

    $mainLayer = $createLayer($mainProject, $mainView);
    $standaloneLayer = $createLayer($mainProject, $standaloneView);
    $objectLink = $createLayer($mainProject, $linkView);
    $viewLink = $createLayer($mainProject, $linkView);
    $layerLink = $createLayer($mainProject, $linkView);
    $rollbackLink = $createLayer($rollbackProject, $rollbackView);
    foreach ([$mainLayer, $standaloneLayer, $objectLink, $viewLink, $layerLink, $rollbackLink] as $layer) {
        $entityManager->persist($layer);
    }

    $rollbackText = $createText($rollbackProject, '30000000-0000-4000-8000-000000000001');
    $damagedText = $createText($damagedProject, '30000000-0000-4000-8000-000000000002');
    $entityManager->persist($rollbackText);
    $entityManager->persist($damagedText);
    $entityManager->flush();

    $objectLink->setLink($mainObject);
    $viewLink->setLink($mainView);
    $layerLink->setLink($mainLayer);
    $rollbackLink->setLink($rollbackText);
    $mainProject->setStartObject($mainView);
    $rollbackProject->setStartObject($rollbackText);

    $mainImport->addContent($mainObject);
    foreach ([$mainObject, $mainView, $mainInscription, $mainLayer, $standaloneView, $standaloneLayer] as $base) {
        $mainRegular->addContent($base);
        $mainTag->addContent($base);
    }
    $rollbackImport->addContent($rollbackText);
    $rollbackRegular->addContent($rollbackText);
    $rollbackTag->addContent($rollbackText);
    $damagedImport->addContent($damagedText);
    $entityManager->flush();

    $ids = [
        'mainProject' => $mainProject->getId(),
        'mainImport' => $mainImport->getId(),
        'mainTrash' => $mainTrash->getId(),
        'mainRegular' => $mainRegular->getId(),
        'mainTag' => $mainTag->getId(),
        'mainObject' => $mainObject->getId(),
        'mainView' => $mainView->getId(),
        'mainInscription' => $mainInscription->getId(),
        'mainLayer' => $mainLayer->getId(),
        'objectLink' => $objectLink->getId(),
        'viewLink' => $viewLink->getId(),
        'layerLink' => $layerLink->getId(),
        'standaloneSource' => $standaloneSource->getId(),
        'standaloneView' => $standaloneView->getId(),
        'standaloneLayer' => $standaloneLayer->getId(),
        'rollbackProject' => $rollbackProject->getId(),
        'rollbackImport' => $rollbackImport->getId(),
        'rollbackTrash' => $rollbackTrash->getId(),
        'rollbackRegular' => $rollbackRegular->getId(),
        'rollbackTag' => $rollbackTag->getId(),
        'rollbackText' => $rollbackText->getId(),
        'rollbackLink' => $rollbackLink->getId(),
        'damagedProject' => $damagedProject->getId(),
        'damagedImport' => $damagedImport->getId(),
        'damagedText' => $damagedText->getId(),
    ];

    $responses = [];
    $responses['guestDenied'] = $request(
        '/api/legacy/moveToTrash/'.$ids['mainObject'],
        'guest',
        'guest-secret',
    );
    $responses['objectMoved'] = $request(
        '/api/legacy/moveToTrash/'.$ids['mainObject'],
        'editor',
        'editor-secret',
    );
    $responses['objectRepeated'] = $request(
        '/api/legacy/moveToTrash/'.$ids['mainObject'],
        'editor',
        'editor-secret',
    );
    $responses['viewMoved'] = $request(
        '/api/legacy/moveToTrash/'.$ids['standaloneView'],
        'editor',
        'editor-secret',
    );
    $responses['viewRepeated'] = $request(
        '/api/legacy/moveToTrash/'.$ids['standaloneView'],
        'editor',
        'editor-secret',
    );
    $responses['damagedProject'] = $request(
        '/api/legacy/moveToTrash/'.$ids['damagedText'],
        'editor',
        'editor-secret',
    );

    $wrapperId = (int) $connection->fetchOne(
        'SELECT OBJECT_id FROM ylobjectcontent WHERE id = :view',
        ['view' => $ids['standaloneView']],
    );
    $objectAffectedIds = [
        $ids['mainObject'],
        $ids['mainView'],
        $ids['mainInscription'],
        $ids['mainLayer'],
    ];
    $objectMemberships = [];
    foreach ($objectAffectedIds as $affectedId) {
        $objectMemberships[(string) $affectedId] = [
            'regular' => $membershipCount($connection, $ids['mainRegular'], $affectedId),
            'tag' => $membershipCount($connection, $ids['mainTag'], $affectedId),
        ];
    }
    $successfulState = [
        'objectInTrash' => $membershipCount($connection, $ids['mainTrash'], $ids['mainObject']),
        'objectInImport' => $membershipCount($connection, $ids['mainImport'], $ids['mainObject']),
        'affectedMemberships' => $objectMemberships,
        'projectStart' => $connection->fetchOne(
            'SELECT STARTOBJECT_id FROM ylproject WHERE id = :project',
            ['project' => $ids['mainProject']],
        ),
        'incomingLinks' => $connection->fetchAllAssociative(
            'SELECT id, LINK_id FROM yllayer WHERE id IN (:one, :two, :three) ORDER BY id',
            ['one' => $ids['objectLink'], 'two' => $ids['viewLink'], 'three' => $ids['layerLink']],
        ),
        'wrapperId' => $wrapperId,
        'wrapperInTrash' => $membershipCount($connection, $ids['mainTrash'], $wrapperId),
        'viewDirectlyInTrash' => $membershipCount($connection, $ids['mainTrash'], $ids['standaloneView']),
        'standaloneRegular' => $membershipCount($connection, $ids['mainRegular'], $ids['standaloneView']),
        'standaloneTag' => $membershipCount($connection, $ids['mainTag'], $ids['standaloneView']),
        'standaloneLayerRegular' => $membershipCount($connection, $ids['mainRegular'], $ids['standaloneLayer']),
        'standaloneLayerTag' => $membershipCount($connection, $ids['mainTag'], $ids['standaloneLayer']),
        'sourceObject' => $connection->fetchAssociative(
            'SELECT DEFAULTVIEW_id, sortorder FROM ylobject WHERE id = :object',
            ['object' => $ids['standaloneSource']],
        ),
        'wrapperMetadata' => (int) $connection->fetchOne(
            "SELECT COUNT(*) FROM ylflexmetadatarecord WHERE OWNER_id = :wrapper AND language = 'de'",
            ['wrapper' => $wrapperId],
        ),
        'wrapperCount' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylobject o JOIN ylbase b ON b.id = o.id WHERE b.project_id = :project',
            ['project' => $ids['mainProject']],
        ),
        'damagedImportMembership' => $membershipCount(
            $connection,
            $ids['damagedImport'],
            $ids['damagedText'],
        ),
    ];

    $connection->executeStatement(sprintf(
        "CREATE TRIGGER fail_trash_insert BEFORE INSERT ON ylgroup_ylbase "
        ."WHEN NEW.YLGroup_id = %d AND NEW.contents_id = %d "
        ."BEGIN SELECT RAISE(ABORT, 'fixture trash failure'); END",
        $ids['rollbackTrash'],
        $ids['rollbackText'],
    ));
    $responses['rolledBack'] = $request(
        '/api/legacy/moveToTrash/'.$ids['rollbackText'],
        'editor',
        'editor-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_trash_insert');

    $rollbackState = [
        'import' => $membershipCount($connection, $ids['rollbackImport'], $ids['rollbackText']),
        'regular' => $membershipCount($connection, $ids['rollbackRegular'], $ids['rollbackText']),
        'tag' => $membershipCount($connection, $ids['rollbackTag'], $ids['rollbackText']),
        'trash' => $membershipCount($connection, $ids['rollbackTrash'], $ids['rollbackText']),
        'projectStart' => (int) $connection->fetchOne(
            'SELECT STARTOBJECT_id FROM ylproject WHERE id = :project',
            ['project' => $ids['rollbackProject']],
        ),
        'incomingLink' => (int) $connection->fetchOne(
            'SELECT LINK_id FROM yllayer WHERE id = :layer',
            ['layer' => $ids['rollbackLink']],
        ),
        'sortOrders' => $connection->fetchAllKeyValue(
            'SELECT id, sortorder FROM ylgroup WHERE id IN (:import, :regular, :tag, :trash) ORDER BY id',
            [
                'import' => $ids['rollbackImport'],
                'regular' => $ids['rollbackRegular'],
                'tag' => $ids['rollbackTag'],
                'trash' => $ids['rollbackTrash'],
            ],
        ),
    ];
    $notificationEvents = $notificationService->readQueuedPayloads(0);
    $notifications = array_map(
        static fn (array $event): mixed => $event['payload']['message'] ?? null,
        $notificationEvents,
    );
    $notificationData = array_map(
        static fn (array $event): mixed => $event['payload']['data'] ?? null,
        $notificationEvents,
    );

    echo json_encode([
        'ids' => $ids,
        'responses' => $responses,
        'successfulState' => $successfulState,
        'rollbackState' => $rollbackState,
        'notifications' => $notifications,
        'notificationData' => $notificationData,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
