<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-hard-delete-contract-'.bin2hex(random_bytes(6));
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
use App\Repository\YendaStorageManager;
use App\Security\LegacyCredentialAuthenticator;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\DBAL\ArrayParameterType;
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
        $layer = new YLLayer($view, 10, 20, 30, 0.8);
        $layer->setProject($project);

        return $layer;
    };
    $writeMedia = static function (YLView $view, string $contents): array {
        $paths = [
            YendaStorageManager::getOriginal($view),
            YendaStorageManager::getThumbnail($view),
            YendaStorageManager::getNav($view),
            YendaStorageManager::getPreview($view),
            YendaStorageManager::getHiRes($view),
        ];
        if (!is_dir(dirname($paths[0])) && !mkdir(dirname($paths[0]), 0755, true) && !is_dir(dirname($paths[0]))) {
            throw new RuntimeException('Unable to create hard-delete media fixture directory.');
        }
        foreach ($paths as $index => $path) {
            file_put_contents($path, $contents.'-'.$index);
        }

        return $paths;
    };
    $request = static function (string $path, string $username, string $password) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            'DELETE',
            server: [
                'REMOTE_ADDR' => '2001:db8:30::8',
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
            'contentType' => $response->headers->get('Content-Type'),
            'cacheControl' => $response->headers->get('Cache-Control'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };
    $membershipCount = static function (Connection $connection, array $groupIds, array $baseIds): int {
        if ($groupIds === [] || $baseIds === []) {
            return 0;
        }

        return (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id IN (:groups) AND contents_id IN (:bases)',
            ['groups' => $groupIds, 'bases' => $baseIds],
            ['groups' => ArrayParameterType::INTEGER, 'bases' => ArrayParameterType::INTEGER],
        );
    };
    $existingMedia = static fn (array $paths): int => count(array_filter($paths, is_file(...)));

    $editor = new YLUser('Edith', 'Editor', 'editor@example.test', 'editor', 'editor-secret');
    $guest = new YLUser('Greta', 'Guest', 'guest@example.test', 'guest', 'guest-secret');
    $successProject = $createProject('Successful hard delete');
    $rollbackProject = $createProject('Rollback hard delete');
    $damagedProject = $createProject('Damaged hard delete');
    foreach ([$editor, $guest, $successProject, $rollbackProject, $damagedProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    foreach ([$successProject, $rollbackProject, $damagedProject] as $project) {
        $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    }
    $entityManager->persist(new YLRole($guest, $successProject, YL_Roles::GUEST));

    $successImport = $createGroup($successProject, GroupTypes::HIGROUP_IMPORT);
    $successTrash = $createGroup($successProject, GroupTypes::HIGROUP_TRASH);
    $successRegular = $createGroup($successProject, GroupTypes::HIGROUP_REGULAR);
    $successTag = $createGroup($successProject, GroupTypes::HIGROUP_TAG);
    $rollbackImport = $createGroup($rollbackProject, GroupTypes::HIGROUP_IMPORT);
    $rollbackTrash = $createGroup($rollbackProject, GroupTypes::HIGROUP_TRASH);
    $rollbackRegular = $createGroup($rollbackProject, GroupTypes::HIGROUP_REGULAR);
    $rollbackTag = $createGroup($rollbackProject, GroupTypes::HIGROUP_TAG);
    $damagedImport = $createGroup($damagedProject, GroupTypes::HIGROUP_IMPORT);
    foreach ([
        $successImport,
        $successTrash,
        $successRegular,
        $successTag,
        $rollbackImport,
        $rollbackTrash,
        $rollbackRegular,
        $rollbackTag,
        $damagedImport,
    ] as $group) {
        $entityManager->persist($group);
    }

    $successRoot = $createObject($successProject);
    $emptyObject = $createObject($successProject);
    $successLinkOwner = $createObject($successProject);
    $directOwner = $createObject($successProject);
    $rollbackRoot = $createObject($rollbackProject);
    $rollbackLinkOwner = $createObject($rollbackProject);
    foreach ([$successRoot, $emptyObject, $successLinkOwner, $directOwner, $rollbackRoot, $rollbackLinkOwner] as $object) {
        $entityManager->persist($object);
    }
    $entityManager->flush();

    $successView = $createView($successProject, $successRoot, 'success.jpg');
    $successLinkView = $createView($successProject, $successLinkOwner, 'success-links.jpg');
    $directView = $createView($successProject, $directOwner, 'direct.jpg');
    $rollbackView = $createView($rollbackProject, $rollbackRoot, 'rollback.jpg');
    $rollbackLinkView = $createView($rollbackProject, $rollbackLinkOwner, 'rollback-links.jpg');
    foreach ([$successView, $successLinkView, $directView, $rollbackView, $rollbackLinkView] as $view) {
        $entityManager->persist($view);
    }
    $entityManager->flush();

    $successRoot->addView($successView);
    $successLinkOwner->addView($successLinkView);
    $directOwner->addView($directView);
    $directOwner->setDefaultView($directView);
    $rollbackRoot->addView($rollbackView);
    $rollbackLinkOwner->addView($rollbackLinkView);

    $successLayer = $createLayer($successProject, $successView);
    $successObjectLink = $createLayer($successProject, $successLinkView);
    $successViewLink = $createLayer($successProject, $successLinkView);
    $successLayerLink = $createLayer($successProject, $successLinkView);
    $directLayer = $createLayer($successProject, $directView);
    $rollbackLayer = $createLayer($rollbackProject, $rollbackView);
    $rollbackObjectLink = $createLayer($rollbackProject, $rollbackLinkView);
    $rollbackViewLink = $createLayer($rollbackProject, $rollbackLinkView);
    $rollbackLayerLink = $createLayer($rollbackProject, $rollbackLinkView);
    foreach ([
        $successLayer,
        $successObjectLink,
        $successViewLink,
        $successLayerLink,
        $directLayer,
        $rollbackLayer,
        $rollbackObjectLink,
        $rollbackViewLink,
        $rollbackLayerLink,
    ] as $layer) {
        $entityManager->persist($layer);
    }

    $notInTrash = new YLText('40000000-0000-4000-8000-000000000001');
    $notInTrash->setProject($successProject);
    $damagedText = new YLText('40000000-0000-4000-8000-000000000002');
    $damagedText->setProject($damagedProject);
    $entityManager->persist($notInTrash);
    $entityManager->persist($damagedText);
    $entityManager->flush();

    $successObjectLink->setLink($successRoot);
    $successViewLink->setLink($successView);
    $successLayerLink->setLink($successLayer);
    $rollbackObjectLink->setLink($rollbackRoot);
    $rollbackViewLink->setLink($rollbackView);
    $rollbackLayerLink->setLink($rollbackLayer);
    $successProject->setStartObject($successView);
    $rollbackProject->setStartObject($rollbackView);

    $successTrash->addContent($successRoot);
    $successTrash->addContent($directView);
    $successTrash->addContent($emptyObject);
    foreach ([$successRoot, $successView, $successLayer] as $base) {
        $successRegular->addContent($base);
        $successTag->addContent($base);
    }
    $successRegular->addContent($notInTrash);
    $rollbackTrash->addContent($rollbackRoot);
    foreach ([$rollbackRoot, $rollbackView, $rollbackLayer] as $base) {
        $rollbackRegular->addContent($base);
        $rollbackTag->addContent($base);
    }
    $damagedImport->addContent($damagedText);
    $entityManager->flush();

    // Reproduce nullable cross-owner references found in repaired legacy data.
    // The entity setter correctly refuses them, so the fixture writes the two
    // inconsistent rows directly and starts the HTTP requests with a clean EM.
    $connection->update(
        'ylobject',
        ['DEFAULTVIEW_id' => $successView->getId()],
        ['id' => $successLinkOwner->getId()],
    );
    $connection->update(
        'ylobject',
        ['DEFAULTVIEW_id' => $rollbackView->getId()],
        ['id' => $rollbackLinkOwner->getId()],
    );
    $entityManager->clear();

    $successMedia = $writeMedia($successView, 'success-media');
    $directMedia = $writeMedia($directView, 'direct-media');
    $rollbackMedia = $writeMedia($rollbackView, 'rollback-media');

    $ids = [
        'successProject' => $successProject->getId(),
        'successTrash' => $successTrash->getId(),
        'successRegular' => $successRegular->getId(),
        'successTag' => $successTag->getId(),
        'successRoot' => $successRoot->getId(),
        'emptyObject' => $emptyObject->getId(),
        'successView' => $successView->getId(),
        'successLayer' => $successLayer->getId(),
        'successLinkOwner' => $successLinkOwner->getId(),
        'successObjectLink' => $successObjectLink->getId(),
        'successViewLink' => $successViewLink->getId(),
        'successLayerLink' => $successLayerLink->getId(),
        'directOwner' => $directOwner->getId(),
        'directView' => $directView->getId(),
        'directLayer' => $directLayer->getId(),
        'notInTrash' => $notInTrash->getId(),
        'rollbackProject' => $rollbackProject->getId(),
        'rollbackTrash' => $rollbackTrash->getId(),
        'rollbackRegular' => $rollbackRegular->getId(),
        'rollbackTag' => $rollbackTag->getId(),
        'rollbackRoot' => $rollbackRoot->getId(),
        'rollbackView' => $rollbackView->getId(),
        'rollbackLayer' => $rollbackLayer->getId(),
        'rollbackLinkOwner' => $rollbackLinkOwner->getId(),
        'rollbackObjectLink' => $rollbackObjectLink->getId(),
        'rollbackViewLink' => $rollbackViewLink->getId(),
        'rollbackLayerLink' => $rollbackLayerLink->getId(),
        'damagedProject' => $damagedProject->getId(),
        'damagedText' => $damagedText->getId(),
    ];

    $deletePath = static fn (int $projectId, int $baseId): string => sprintf(
        '/api/legacy/deleteFromProject/project/%d/base/%d',
        $projectId,
        $baseId,
    );
    $responses = [];
    $responses['guestDenied'] = $request(
        $deletePath($ids['successProject'], $ids['successRoot']),
        'guest',
        'guest-secret',
    );
    $responses['notInTrash'] = $request(
        $deletePath($ids['successProject'], $ids['notInTrash']),
        'editor',
        'editor-secret',
    );
    $responses['damagedProject'] = $request(
        $deletePath($ids['damagedProject'], $ids['damagedText']),
        'editor',
        'editor-secret',
    );
    $responses['objectDeleted'] = $request(
        $deletePath($ids['successProject'], $ids['successRoot']),
        'editor',
        'editor-secret',
    );
    $responses['objectRepeated'] = $request(
        $deletePath($ids['successProject'], $ids['successRoot']),
        'editor',
        'editor-secret',
    );
    $responses['directViewDeleted'] = $request(
        $deletePath($ids['successProject'], $ids['directView']),
        'editor',
        'editor-secret',
    );
    // Legacy production schemas do not consistently cascade JOINED-inheritance
    // rows. Requiring the subtype row to be removed explicitly reproduces that
    // constraint without depending on a particular MySQL schema revision.
    $connection->executeStatement(sprintf(
        "CREATE TRIGGER require_explicit_empty_object_delete BEFORE DELETE ON ylbase "
        ."WHEN OLD.id = %d AND EXISTS (SELECT 1 FROM ylobject WHERE id = OLD.id) "
        ."BEGIN SELECT RAISE(ABORT, 'legacy subtype row still exists'); END",
        $ids['emptyObject'],
    ));
    $responses['emptyObjectDeleted'] = $request(
        $deletePath($ids['successProject'], $ids['emptyObject']),
        'editor',
        'editor-secret',
    );
    $connection->executeStatement('DROP TRIGGER require_explicit_empty_object_delete');

    $successfulAffected = [$ids['successRoot'], $ids['successView'], $ids['successLayer']];
    $successfulState = [
        'remainingGraph' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id IN (:ids)',
            ['ids' => $successfulAffected],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'remainingMemberships' => $membershipCount(
            $connection,
            [$ids['successTrash'], $ids['successRegular'], $ids['successTag']],
            $successfulAffected,
        ),
        'groupSortOrders' => $connection->fetchAllKeyValue(
            'SELECT id, sortorder FROM ylgroup WHERE id IN (:ids) ORDER BY id',
            ['ids' => [$ids['successTrash'], $ids['successRegular'], $ids['successTag']]],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'projectStart' => $connection->fetchOne(
            'SELECT STARTOBJECT_id FROM ylproject WHERE id = :project',
            ['project' => $ids['successProject']],
        ),
        'externalDefault' => $connection->fetchOne(
            'SELECT DEFAULTVIEW_id FROM ylobject WHERE id = :object',
            ['object' => $ids['successLinkOwner']],
        ),
        'incomingLinks' => $connection->fetchFirstColumn(
            'SELECT LINK_id FROM yllayer WHERE id IN (:ids) ORDER BY id',
            ['ids' => [$ids['successObjectLink'], $ids['successViewLink'], $ids['successLayerLink']]],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'mediaRemaining' => $existingMedia($successMedia),
        'mediaDirectoryExists' => is_dir(dirname($successMedia[0])),
        'notInTrashPreserved' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id = :id',
            ['id' => $ids['notInTrash']],
        ),
        'directGraph' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id IN (:ids)',
            ['ids' => [$ids['directView'], $ids['directLayer']]],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'directOwner' => $connection->fetchAssociative(
            'SELECT DEFAULTVIEW_id, sortorder FROM ylobject WHERE id = :object',
            ['object' => $ids['directOwner']],
        ),
        'directMediaRemaining' => $existingMedia($directMedia),
        'directMediaDirectoryExists' => is_dir(dirname($directMedia[0])),
        'emptyObjectGraph' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id = :id',
            ['id' => $ids['emptyObject']],
        ),
    ];

    $connection->executeStatement(sprintf(
        "CREATE TRIGGER fail_hard_delete BEFORE DELETE ON ylbase "
        ."WHEN OLD.id = %d BEGIN SELECT RAISE(ABORT, 'fixture hard-delete failure'); END",
        $ids['rollbackRoot'],
    ));
    $responses['rolledBack'] = $request(
        $deletePath($ids['rollbackProject'], $ids['rollbackRoot']),
        'editor',
        'editor-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_hard_delete');

    $rollbackAffected = [$ids['rollbackRoot'], $ids['rollbackView'], $ids['rollbackLayer']];
    $rollbackState = [
        'remainingGraph' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id IN (:ids)',
            ['ids' => $rollbackAffected],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'remainingMemberships' => $membershipCount(
            $connection,
            [$ids['rollbackTrash'], $ids['rollbackRegular'], $ids['rollbackTag']],
            $rollbackAffected,
        ),
        'groupSortOrders' => $connection->fetchAllKeyValue(
            'SELECT id, sortorder FROM ylgroup WHERE id IN (:ids) ORDER BY id',
            ['ids' => [$ids['rollbackTrash'], $ids['rollbackRegular'], $ids['rollbackTag']]],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'projectStart' => (int) $connection->fetchOne(
            'SELECT STARTOBJECT_id FROM ylproject WHERE id = :project',
            ['project' => $ids['rollbackProject']],
        ),
        'externalDefault' => (int) $connection->fetchOne(
            'SELECT DEFAULTVIEW_id FROM ylobject WHERE id = :object',
            ['object' => $ids['rollbackLinkOwner']],
        ),
        'incomingLinks' => array_map(
            'intval',
            $connection->fetchFirstColumn(
                'SELECT LINK_id FROM yllayer WHERE id IN (:ids) ORDER BY id',
                ['ids' => [$ids['rollbackObjectLink'], $ids['rollbackViewLink'], $ids['rollbackLayerLink']]],
                ['ids' => ArrayParameterType::INTEGER],
            ),
        ),
        'mediaRemaining' => $existingMedia($rollbackMedia),
        'mediaDirectoryExists' => is_dir(dirname($rollbackMedia[0])),
        'mediaHashes' => array_map(
            static fn (string $path): string => hash_file('sha256', $path),
            $rollbackMedia,
        ),
    ];

    $responses['retrySucceeded'] = $request(
        $deletePath($ids['rollbackProject'], $ids['rollbackRoot']),
        'editor',
        'editor-secret',
    );
    $recoveryState = [
        'remainingGraph' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id IN (:ids)',
            ['ids' => $rollbackAffected],
            ['ids' => ArrayParameterType::INTEGER],
        ),
        'mediaRemaining' => $existingMedia($rollbackMedia),
        'mediaDirectoryExists' => is_dir(dirname($rollbackMedia[0])),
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
        'recoveryState' => $recoveryState,
        'notifications' => $notifications,
        'notificationData' => $notificationData,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
