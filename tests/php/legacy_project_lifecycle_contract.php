<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-project-lifecycle-contract-'.bin2hex(random_bytes(6));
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
use App\Repository\YendaStorageManager;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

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
    $connection = $entityManager->getConnection();

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $password,
    );
    $createProject = static function (string $title): YLProject {
        $project = new YLProject();
        $language = new YLLanguage('de');
        $language->setProject($project);
        $project->getLanguages()->add($language);
        $project->setDefaultLanguage($language);
        $project->getMetadata()->add(new YLProjectMetadata('de', $title, $project));

        return $project;
    };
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
                'REMOTE_ADDR' => '2001:db8:29::7',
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
    $writeMedia = static function (YLView $view, string $contents): array {
        $paths = [
            YendaStorageManager::getOriginal($view),
            YendaStorageManager::getThumbnail($view),
            YendaStorageManager::getPreview($view),
            YendaStorageManager::getNav($view),
            YendaStorageManager::getHiRes($view),
        ];
        if (!is_dir(dirname($paths[0])) && !mkdir(dirname($paths[0]), 0755, true) && !is_dir(dirname($paths[0]))) {
            throw new RuntimeException('Unable to create lifecycle media fixture directory.');
        }
        foreach ($paths as $path) {
            file_put_contents($path, $contents);
        }

        return $paths;
    };
    $countProjectGraph = static function () use ($connection): array {
        $tables = [
            'ylproject',
            'yllanguage',
            'ylprojectmetadata',
            'ylflexmetadatatemplate',
            'ylflexmetadataset',
            'ylpreference',
            'ylrole',
            'ylbase',
            'ylgroup',
        ];
        $counts = [];
        foreach ($tables as $table) {
            $counts[$table] = (int) $connection->fetchOne('SELECT COUNT(*) FROM '.$table);
        }

        return $counts;
    };

    $sysop = $createUser('sysop', 'sysop-secret');
    $curator = $createUser('curator', 'curator-secret');
    $externalAdmin = $createUser('external', 'external-secret');
    $externalProject = $createProject('External project');
    foreach ([$sysop, $curator, $externalAdmin, $externalProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();
    $entityManager->persist(new YLRole($externalAdmin, $externalProject, YL_Roles::ADMIN));
    $entityManager->flush();
    $externalProjectId = $externalProject->getId();

    $responses = [];
    $responses['adminCannotCreate'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/curator/language/en',
        'external',
        'external-secret',
    );
    $responses['unknownAdmin'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/missing/language/en',
        'sysop',
        'sysop-secret',
    );

    $beforeFailedCreate = $countProjectGraph();
    $connection->executeStatement(
        "CREATE TRIGGER fail_project_template BEFORE INSERT ON ylflexmetadatatemplate BEGIN SELECT RAISE(ABORT, 'fixture template failure'); END",
    );
    $responses['failedCreate'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/curator/language/de',
        'sysop',
        'sysop-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_project_template');
    $afterFailedCreate = $countProjectGraph();

    $responses['created'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/curator/language/en',
        'sysop',
        'sysop-secret',
    );
    $createdProjectId = is_array($responses['created']['body']) && is_numeric($responses['created']['body']['id'] ?? null)
        ? (int) $responses['created']['body']['id']
        : 0;
    if ($createdProjectId < 1) {
        throw new RuntimeException('Project creation did not return a generated identifier.');
    }

    $createdGraph = [
        'project' => $connection->fetchAssociative(
            'SELECT id, quota, DEFAULTLANGUAGE_id FROM ylproject WHERE id = :id',
            ['id' => $createdProjectId],
        ),
        'languages' => $connection->fetchAllAssociative(
            'SELECT languageid FROM yllanguage WHERE project_id = :id ORDER BY languageid',
            ['id' => $createdProjectId],
        ),
        'metadata' => $connection->fetchAllAssociative(
            'SELECT languageid, title FROM ylprojectmetadata WHERE PROJECT_id = :id ORDER BY languageid',
            ['id' => $createdProjectId],
        ),
        'groups' => $connection->fetchAllAssociative(
            'SELECT g.type, g.visible, g.sortorder FROM ylgroup g JOIN ylbase b ON b.id = g.id WHERE b.project_id = :id ORDER BY g.type',
            ['id' => $createdProjectId],
        ),
        'preferences' => $connection->fetchAllAssociative(
            'SELECT keyname, value FROM ylpreference WHERE PROJECT_id = :id ORDER BY keyname',
            ['id' => $createdProjectId],
        ),
        'roles' => $connection->fetchAllAssociative(
            'SELECT r.type, u.username FROM ylrole r JOIN yluser u ON u.id = r.user_id WHERE r.project_id = :id',
            ['id' => $createdProjectId],
        ),
        'templates' => $connection->fetchAllAssociative(
            'SELECT namespaceprefix, namespaceuri, namespaceurl, sortorder FROM ylflexmetadatatemplate WHERE PROJECT_id = :id ORDER BY namespaceprefix',
            ['id' => $createdProjectId],
        ),
        'sets' => $connection->fetchAllAssociative(
            'SELECT t.namespaceprefix, s.tagname, s.richtext FROM ylflexmetadataset s JOIN ylflexmetadatatemplate t ON t.id = s.TEMPLATE_id WHERE t.PROJECT_id = :id ORDER BY t.namespaceprefix, s.tagname',
            ['id' => $createdProjectId],
        ),
    ];

    $responses['negativeQuota'] = $request(
        'POST',
        '/api/legacy/sysopUpdateProjectQuota/project/'.$createdProjectId.'/quota/-4096',
        'sysop',
        'sysop-secret',
    );
    $storedQuota = (int) $connection->fetchOne('SELECT quota FROM ylproject WHERE id = :id', ['id' => $createdProjectId]);
    $responses['adminCannotDelete'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteProject/'.$createdProjectId,
        'curator',
        'curator-secret',
    );

    $entityManager->clear();
    $createdProject = $entityManager->find(YLProject::class, $createdProjectId);
    $externalProject = $entityManager->find(YLProject::class, $externalProjectId);
    if (!$createdProject instanceof YLProject || !$externalProject instanceof YLProject) {
        throw new RuntimeException('Lifecycle fixture projects unavailable.');
    }

    $targetObject = new YLObject('29000000-0000-4000-8000-000000000001');
    $targetObject->setProject($createdProject);
    $targetText = new YLText('29000000-0000-4000-8000-000000000002');
    $targetText->setProject($createdProject);
    $externalObject = new YLObject('29000000-0000-4000-8000-000000000003');
    $externalObject->setProject($externalProject);
    $externalGroup = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, '29000000-0000-4000-8000-000000000004');
    $externalGroup->setProject($externalProject);
    foreach ([$targetObject, $targetText, $externalObject, $externalGroup] as $base) {
        $entityManager->persist($base);
    }
    $entityManager->flush();

    $targetView = new YLView(
        'target.jpg',
        'target-lifecycle',
        'contract',
        $targetObject,
        '29000000-0000-4000-8000-000000000011',
    );
    $targetView->setProject($createdProject);
    $externalView = new YLView(
        'external.jpg',
        'external-lifecycle',
        'contract',
        $externalObject,
        '29000000-0000-4000-8000-000000000012',
    );
    $externalView->setProject($externalProject);
    foreach ([$targetView, $externalView] as $view) {
        $entityManager->persist($view);
    }
    $entityManager->flush();
    $targetObject->addView($targetView);
    $externalObject->addView($externalView);
    $externalObject->setDefaultView($externalView);
    $entityManager->flush();

    $targetViewId = $targetView->getId();
    $targetTextId = $targetText->getId();
    $externalObjectId = $externalObject->getId();
    $externalGroupId = $externalGroup->getId();
    $entityManager->clear();
    $storedExternalView = $entityManager->find(YLView::class, $externalView->getId());
    $storedTargetView = $entityManager->find(YLView::class, $targetViewId);
    if (!$storedExternalView instanceof YLView || !$storedTargetView instanceof YLView) {
        throw new RuntimeException('Lifecycle fixture views unavailable.');
    }
    $externalLayer = new YLLayer(
        $storedExternalView,
        10,
        20,
        30,
        0.5,
        '29000000-0000-4000-8000-000000000021',
        'P;0.1#0.1;0.9#0.1;0.9#0.9',
    );
    $externalLayer->setProject($storedExternalView->getProject());
    $entityManager->persist($externalLayer);
    $entityManager->flush();
    $externalLayerId = $externalLayer->getId();
    $successMediaPaths = $writeMedia($storedTargetView, 'delete-after-commit');
    $entityManager->clear();

    // These nullable cross-project links occur in imported/repaired legacy
    // databases even though the normal editor never creates them.
    $connection->update('ylproject', ['STARTOBJECT_id' => $targetTextId], ['id' => $externalProjectId]);
    $connection->update('ylobject', ['DEFAULTVIEW_id' => $targetViewId], ['id' => $externalObjectId]);
    $connection->update('yllayer', ['LINK_id' => $targetTextId], ['id' => $externalLayerId]);
    $connection->insert('ylgroup_ylbase', ['YLGroup_id' => $externalGroupId, 'contents_id' => $targetTextId]);

    $responses['deleted'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteProject/'.$createdProjectId,
        'sysop',
        'sysop-secret',
    );
    $successfulDelete = [
        'projectRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject WHERE id = :id', ['id' => $createdProjectId]),
        'baseRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE project_id = :id', ['id' => $createdProjectId]),
        'languageRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM yllanguage WHERE project_id = :id', ['id' => $createdProjectId]),
        'metadataRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylprojectmetadata WHERE PROJECT_id = :id', ['id' => $createdProjectId]),
        'templateRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylflexmetadatatemplate WHERE PROJECT_id = :id', ['id' => $createdProjectId]),
        'preferenceRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylpreference WHERE PROJECT_id = :id', ['id' => $createdProjectId]),
        'roleRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylrole WHERE project_id = :id', ['id' => $createdProjectId]),
        'externalProjectStart' => $connection->fetchOne('SELECT STARTOBJECT_id FROM ylproject WHERE id = :id', ['id' => $externalProjectId]),
        'externalObjectDefaultView' => $connection->fetchOne('SELECT DEFAULTVIEW_id FROM ylobject WHERE id = :id', ['id' => $externalObjectId]),
        'externalLayerLink' => $connection->fetchOne('SELECT LINK_id FROM yllayer WHERE id = :id', ['id' => $externalLayerId]),
        'externalMemberships' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :group', ['group' => $externalGroupId]),
        'externalBases' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE id IN (:object, :group, :layer)', [
            'object' => $externalObjectId,
            'group' => $externalGroupId,
            'layer' => $externalLayerId,
        ]),
        'mediaRemaining' => count(array_filter($successMediaPaths, 'is_file')),
    ];

    $entityManager->clear();
    $failedProject = $createProject('Rollback project');
    $entityManager->persist($failedProject);
    $entityManager->flush();
    $failedProjectId = $failedProject->getId();
    $failedObject = new YLObject('29000000-0000-4000-8000-000000000031');
    $failedObject->setProject($failedProject);
    $entityManager->persist($failedObject);
    $entityManager->flush();
    $failedView = new YLView(
        'rollback.jpg',
        'rollback-lifecycle',
        'contract',
        $failedObject,
        '29000000-0000-4000-8000-000000000032',
    );
    $failedView->setProject($failedProject);
    $entityManager->persist($failedView);
    $entityManager->flush();
    $failedObject->addView($failedView);
    $failedObject->setDefaultView($failedView);
    $entityManager->flush();
    $failedMediaPaths = $writeMedia($failedView, 'preserve-on-rollback');
    $entityManager->clear();

    $connection->executeStatement(sprintf(
        "CREATE TRIGGER fail_project_base_delete BEFORE DELETE ON ylbase WHEN OLD.project_id = %d BEGIN SELECT RAISE(ABORT, 'fixture base failure'); END",
        $failedProjectId,
    ));
    $responses['failedDelete'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteProject/'.$failedProjectId,
        'sysop',
        'sysop-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_project_base_delete');
    $failedDelete = [
        'projectRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject WHERE id = :id', ['id' => $failedProjectId]),
        'baseRows' => (int) $connection->fetchOne('SELECT COUNT(*) FROM ylbase WHERE project_id = :id', ['id' => $failedProjectId]),
        'mediaRemaining' => count(array_filter($failedMediaPaths, 'is_file')),
    ];
    $responses['unknownDelete'] = $request(
        'DELETE',
        '/api/legacy/sysopDeleteProject/999999',
        'sysop',
        'sysop-secret',
    );

    echo json_encode([
        'responses' => $responses,
        'atomicCreate' => [
            'before' => $beforeFailedCreate,
            'after' => $afterFailedCreate,
        ],
        'createdGraph' => $createdGraph,
        'storedQuota' => $storedQuota,
        'successfulDelete' => $successfulDelete,
        'failedDelete' => $failedDelete,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
