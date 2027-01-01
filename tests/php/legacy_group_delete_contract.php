<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-group-delete-contract-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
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

    $project = new YLProject();
    $project->setQuota(1048576);
    $language = new YLLanguage('de');
    $language->setProject($project);
    $project->getLanguages()->add($language);
    $project->setDefaultLanguage($language);
    $project->getMetadata()->add(new YLProjectMetadata('de', 'Group deletion contract', $project));

    $editor = new YLUser('Edith', 'Editor', 'editor@example.test', 'editor', 'editor-secret');
    $guest = new YLUser('Greta', 'Guest', 'guest@example.test', 'guest', 'guest-secret');
    foreach ([$project, $editor, $guest] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();
    $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    $entityManager->persist(new YLRole($guest, $project, YL_Roles::GUEST));

    $makeGroup = static function (YLProject $project, GroupTypes $type): YLGroup {
        $group = new YLGroup($type, true);
        $group->setProject($project);

        return $group;
    };
    $makeObject = static function (YLProject $project): YLObject {
        $object = new YLObject();
        $object->setProject($project);

        return $object;
    };

    $import = $makeGroup($project, GroupTypes::HIGROUP_IMPORT);
    $trash = $makeGroup($project, GroupTypes::HIGROUP_TRASH);
    $target = $makeGroup($project, GroupTypes::HIGROUP_REGULAR);
    $parent = $makeGroup($project, GroupTypes::HIGROUP_REGULAR);
    $other = $makeGroup($project, GroupTypes::HIGROUP_REGULAR);
    $tagParent = $makeGroup($project, GroupTypes::HIGROUP_TAG);
    $childGroup = $makeGroup($project, GroupTypes::HIGROUP_REGULAR);
    $deletableTag = $makeGroup($project, GroupTypes::HIGROUP_TAG);
    $rollbackGroup = $makeGroup($project, GroupTypes::HIGROUP_REGULAR);

    $preexistingImport = $makeObject($project);
    $orphan = $makeObject($project);
    $shared = $makeObject($project);
    $viewOwner = $makeObject($project);
    $tagContent = $makeObject($project);
    $rollbackOrphan = $makeObject($project);
    foreach ([
        $import,
        $trash,
        $target,
        $parent,
        $other,
        $tagParent,
        $childGroup,
        $deletableTag,
        $rollbackGroup,
        $preexistingImport,
        $orphan,
        $shared,
        $viewOwner,
        $tagContent,
        $rollbackOrphan,
    ] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    $view = new YLView('fixture.jpg', hash('sha256', 'fixture.jpg'), '', $viewOwner);
    $view->setProject($project);
    $view->setLayers(new ArrayCollection());
    $entityManager->persist($view);
    $entityManager->flush();
    $viewOwner->addView($view);

    $targetLink = new YLLayer($view, 10, 20, 30, 0.8);
    $targetLink->setProject($project);
    $targetLink->setLink($target);
    $tagLink = new YLLayer($view, 30, 20, 10, 0.8);
    $tagLink->setProject($project);
    $tagLink->setLink($deletableTag);
    $rollbackLink = new YLLayer($view, 20, 30, 10, 0.8);
    $rollbackLink->setProject($project);
    $rollbackLink->setLink($rollbackGroup);
    foreach ([$targetLink, $tagLink, $rollbackLink] as $layer) {
        $entityManager->persist($layer);
    }
    $entityManager->flush();

    $import->addContent($preexistingImport);
    foreach ([$orphan, $shared, $view, $childGroup] as $content) {
        $target->addContent($content);
    }
    $other->addContent($shared);
    $parent->addContent($preexistingImport);
    $parent->addContent($target);
    $parent->addContent($deletableTag);
    $parent->addContent($rollbackGroup);
    $tagParent->addContent($target);
    $deletableTag->addContent($tagContent);
    $rollbackGroup->addContent($rollbackOrphan);

    $targetMetadata = new YLFlexMetadataRecord('de', $target);
    $targetMetadata->addEntry(new YLKeyValue('HIBase.title', 'Target group'));
    $target->getMetadata()->add($targetMetadata);
    $tagMetadata = new YLFlexMetadataRecord('de', $deletableTag);
    $tagMetadata->addEntry(new YLKeyValue('HIBase.title', 'Deletable tag'));
    $deletableTag->getMetadata()->add($tagMetadata);
    $rollbackMetadata = new YLFlexMetadataRecord('de', $rollbackGroup);
    $rollbackMetadata->addEntry(new YLKeyValue('HIBase.title', 'Rollback group'));
    $rollbackGroup->getMetadata()->add($rollbackMetadata);

    $groupSortOrder = new YLPreference(
        'groupSortOrder',
        implode(',', [$target->getId(), $parent->getId(), $rollbackGroup->getId()]),
        $project,
    );
    foreach ([$targetMetadata, $tagMetadata, $rollbackMetadata, $groupSortOrder] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    $ids = [
        'project' => $project->getId(),
        'import' => $import->getId(),
        'trash' => $trash->getId(),
        'target' => $target->getId(),
        'parent' => $parent->getId(),
        'other' => $other->getId(),
        'tagParent' => $tagParent->getId(),
        'child' => $childGroup->getId(),
        'deletableTag' => $deletableTag->getId(),
        'rollback' => $rollbackGroup->getId(),
        'preexistingImport' => $preexistingImport->getId(),
        'orphan' => $orphan->getId(),
        'shared' => $shared->getId(),
        'view' => $view->getId(),
        'tagContent' => $tagContent->getId(),
        'rollbackOrphan' => $rollbackOrphan->getId(),
        'targetLink' => $targetLink->getId(),
        'tagLink' => $tagLink->getId(),
        'rollbackLink' => $rollbackLink->getId(),
        'targetMetadata' => $targetMetadata->getId(),
        'tagMetadata' => $tagMetadata->getId(),
        'rollbackMetadata' => $rollbackMetadata->getId(),
    ];
    $entityManager->clear();

    $requestSequence = 0;
    $request = static function (
        string $path,
        string $username,
        string $password,
    ) use ($kernel, &$requestSequence): array {
        $requestSequence++;
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            'DELETE',
            server: [
                'REMOTE_ADDR' => '2001:db8:41::'.$requestSequence,
                'HTTPS' => 'on',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            ],
        );
        $response = $kernel->handle($httpRequest);
        $body = $response->getContent();
        $decoded = $body;
        if (is_string($body) && $body !== '') {
            try {
                $decoded = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                // The regular-group endpoint intentionally preserves its
                // legacy text/plain boolean response.
            }
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $decoded,
            'contentType' => $response->headers->get('Content-Type'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $membershipCount = static fn (Connection $connection, int $groupID, int $contentID): int => (int) $connection->fetchOne(
        'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :group AND contents_id = :content',
        ['group' => $groupID, 'content' => $contentID],
    );
    $sortOrder = static fn (Connection $connection, int $groupID): string => (string) $connection->fetchOne(
        'SELECT sortorder FROM ylgroup WHERE id = :group',
        ['group' => $groupID],
    );

    // These guards reproduce the no-cascade constraints from the supplied
    // production schema even though Doctrine's generated SQLite schema has
    // newer inheritance cascades.
    foreach (['target', 'deletableTag'] as $fixtureName) {
        $connection->executeStatement(sprintf(
            'CREATE TRIGGER require_explicit_%1$s_cleanup BEFORE DELETE ON ylbase '
            .'WHEN OLD.id = %2$d AND ('
            .'EXISTS (SELECT 1 FROM ylgroup WHERE id = OLD.id) OR '
            .'EXISTS (SELECT 1 FROM ylgroup_ylbase WHERE YLGroup_id = OLD.id OR contents_id = OLD.id) OR '
            .'EXISTS (SELECT 1 FROM ylflexmetadatarecord WHERE OWNER_id = OLD.id) OR '
            .'EXISTS (SELECT 1 FROM yllayer WHERE LINK_id = OLD.id)'
            .') BEGIN SELECT RAISE(ABORT, \'legacy group dependency remains\'); END',
            $fixtureName,
            $ids[$fixtureName],
        ));
    }

    $responses = [];
    $responses['guestDenied'] = $request('/api/legacy/deleteGroup/'.$ids['target'], 'guest', 'guest-secret');
    $responses['protectedImport'] = $request('/api/legacy/deleteGroup/'.$ids['import'], 'editor', 'editor-secret');
    $responses['groupDeleted'] = $request('/api/legacy/deleteGroup/'.$ids['target'], 'editor', 'editor-secret');
    $responses['groupRepeated'] = $request('/api/legacy/deleteGroup/'.$ids['target'], 'editor', 'editor-secret');
    $responses['tagDeleted'] = $request('/api/legacy/deleteTagGroup/'.$ids['deletableTag'], 'editor', 'editor-secret');

    $successfulState = [
        'targetBase' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE id = :id', ['id' => $ids['target']]),
        'targetSubtype' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylgroup WHERE id = :id', ['id' => $ids['target']]),
        'targetMetadata' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylflexmetadatarecord WHERE id = :id', ['id' => $ids['targetMetadata']]),
        'targetKeyValues' => (int) $connection->fetchOne('SELECT COUNT(*) FROM keyvaluepair WHERE PARENT_id = :id', ['id' => $ids['targetMetadata']]),
        'targetMemberships' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :id OR contents_id = :id',
            ['id' => $ids['target']],
        ),
        'orphanImported' => $membershipCount($connection, $ids['import'], $ids['orphan']),
        'sharedImported' => $membershipCount($connection, $ids['import'], $ids['shared']),
        'viewImported' => $membershipCount($connection, $ids['import'], $ids['view']),
        'childImported' => $membershipCount($connection, $ids['import'], $ids['child']),
        'sharedMembership' => $membershipCount($connection, $ids['other'], $ids['shared']),
        'survivingContents' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylbase WHERE id IN (:orphan, :shared, :view, :child)',
            [
                'orphan' => $ids['orphan'],
                'shared' => $ids['shared'],
                'view' => $ids['view'],
                'child' => $ids['child'],
            ],
        ),
        'importSortOrder' => $sortOrder($connection, $ids['import']),
        'parentSortOrder' => $sortOrder($connection, $ids['parent']),
        'tagParentSortOrder' => $sortOrder($connection, $ids['tagParent']),
        'targetLink' => $connection->fetchOne('SELECT LINK_id FROM yllayer WHERE id = :id', ['id' => $ids['targetLink']]),
        'preference' => (string) $connection->fetchOne(
            'SELECT value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key',
            ['project' => $ids['project'], 'key' => 'groupSortOrder'],
        ),
        'tagBase' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE id = :id', ['id' => $ids['deletableTag']]),
        'tagMetadata' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylflexmetadatarecord WHERE id = :id', ['id' => $ids['tagMetadata']]),
        'tagMemberships' => (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :id OR contents_id = :id',
            ['id' => $ids['deletableTag']],
        ),
        'tagContentPreserved' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE id = :id', ['id' => $ids['tagContent']]),
        'tagLink' => $connection->fetchOne('SELECT LINK_id FROM yllayer WHERE id = :id', ['id' => $ids['tagLink']]),
    ];

    $connection->executeStatement(sprintf(
        'CREATE TRIGGER fail_group_delete BEFORE DELETE ON ylbase '
        .'WHEN OLD.id = %d BEGIN SELECT RAISE(ABORT, \'fixture group-delete failure\'); END',
        $ids['rollback'],
    ));
    $responses['rolledBack'] = $request('/api/legacy/deleteGroup/'.$ids['rollback'], 'editor', 'editor-secret');
    $connection->executeStatement('DROP TRIGGER fail_group_delete');

    $rollbackState = [
        'base' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE id = :id', ['id' => $ids['rollback']]),
        'subtype' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylgroup WHERE id = :id', ['id' => $ids['rollback']]),
        'metadata' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylflexmetadatarecord WHERE id = :id', ['id' => $ids['rollbackMetadata']]),
        'membership' => $membershipCount($connection, $ids['rollback'], $ids['rollbackOrphan']),
        'orphanImported' => $membershipCount($connection, $ids['import'], $ids['rollbackOrphan']),
        'parentSortOrder' => $sortOrder($connection, $ids['parent']),
        'preference' => (string) $connection->fetchOne(
            'SELECT value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key',
            ['project' => $ids['project'], 'key' => 'groupSortOrder'],
        ),
        'link' => (int) $connection->fetchOne('SELECT LINK_id FROM yllayer WHERE id = :id', ['id' => $ids['rollbackLink']]),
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
