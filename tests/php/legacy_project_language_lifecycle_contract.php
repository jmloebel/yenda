<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-project-language-contract-'.bin2hex(random_bytes(6));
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
use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLLightTable;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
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

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $password,
    );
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
                'REMOTE_ADDR' => '2001:db8:29::8',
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
    $languageSnapshot = static function (int $projectId, string $language) use ($connection): array {
        return [
            'languages' => $connection->fetchAllAssociative(
                'SELECT languageid FROM yllanguage WHERE project_id = :project AND LOWER(languageid) = LOWER(:language) ORDER BY id',
                ['project' => $projectId, 'language' => $language],
            ),
            'projectMetadata' => $connection->fetchAllAssociative(
                'SELECT languageid, title FROM ylprojectmetadata WHERE PROJECT_id = :project AND LOWER(languageid) = LOWER(:language) ORDER BY id',
                ['project' => $projectId, 'language' => $language],
            ),
            'records' => $connection->fetchAllAssociative(
                <<<'SQL'
SELECT r.id, r.OWNER_id, b.base
FROM ylflexmetadatarecord r
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project AND LOWER(r.language) = LOWER(:language)
ORDER BY r.id
SQL,
                ['project' => $projectId, 'language' => $language],
            ),
            'contents' => $connection->fetchAllAssociative(
                <<<'SQL'
SELECT kv.PARENT_id, kv.keyname, kv.value
FROM keyvaluepair kv
INNER JOIN ylflexmetadatarecord r ON r.id = kv.PARENT_id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project AND LOWER(r.language) = LOWER(:language)
ORDER BY kv.PARENT_id, kv.id
SQL,
                ['project' => $projectId, 'language' => $language],
            ),
        ];
    };
    $metadataFields = static function (int $projectId, string $language, array $owners) use ($connection): array {
        $rows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT r.OWNER_id, kv.keyname
FROM ylflexmetadatarecord r
INNER JOIN ylbase b ON b.id = r.OWNER_id
LEFT JOIN keyvaluepair kv ON kv.PARENT_id = r.id
WHERE b.project_id = :project AND LOWER(r.language) = LOWER(:language)
ORDER BY r.OWNER_id, kv.keyname
SQL,
            ['project' => $projectId, 'language' => $language],
        );
        $ownerNames = array_flip($owners);
        $result = [];
        foreach ($rows as $row) {
            $ownerId = (int) $row['OWNER_id'];
            if (!isset($ownerNames[$ownerId])) {
                continue;
            }
            $name = $ownerNames[$ownerId];
            $result[$name] ??= [];
            if (is_string($row['keyname'] ?? null)) {
                $result[$name][] = $row['keyname'];
            }
        }
        ksort($result);

        return $result;
    };

    $sysop = $createUser('sysop', 'sysop-secret');
    $admin = $createUser('admin', 'admin-secret');
    $editor = $createUser('editor', 'editor-secret');
    foreach ([$sysop, $admin, $editor] as $user) {
        $entityManager->persist($user);
    }
    $entityManager->flush();

    $responses = [];
    $responses['createProject'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/admin/language/de',
        'sysop',
        'sysop-secret',
    );
    $projectId = is_array($responses['createProject']['body']) && is_numeric($responses['createProject']['body']['id'] ?? null)
        ? (int) $responses['createProject']['body']['id']
        : 0;
    if ($projectId <= 0) {
        throw new RuntimeException('Language contract project unavailable.');
    }
    $project = $entityManager->find(YLProject::class, $projectId);
    if (!$project instanceof YLProject) {
        throw new RuntimeException('Language contract project could not be loaded.');
    }
    $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));

    $researchTemplate = new YLFlexMetadataTemplate();
    $researchTemplate->setNamespacePrefix('Research');
    $researchTemplate->setNamespaceURI('https://example.test/research');
    $researchTemplate->setNamespaceURL('https://example.test/research.xsd');
    $researchTemplate->setProject($project);
    $researchTemplate->getEntries()->add(new YLFlexMetadataSet('material', $researchTemplate, false));
    $researchTemplate->getEntries()->add(new YLFlexMetadataSet('summary', $researchTemplate, true));
    $project->getTemplates()->add($researchTemplate);
    $entityManager->persist($researchTemplate);

    $regularGroup = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, '2a000000-0000-4000-8000-000000000001');
    $object = new YLObject('2a000000-0000-4000-8000-000000000002');
    $text = new YLText('2a000000-0000-4000-8000-000000000003');
    $url = new YLURL('https://example.test', 'Example', 'Accessed', '2a000000-0000-4000-8000-000000000004');
    $lightTable = new YLLightTable('Table', '<petal:lighttable/>', '2a000000-0000-4000-8000-000000000005');
    foreach ([$regularGroup, $object, $text, $url, $lightTable] as $base) {
        $base->setProject($project);
        $entityManager->persist($base);
    }
    $entityManager->flush();

    $view = new YLView('language.jpg', 'language-hash', 'contract', $object, '2a000000-0000-4000-8000-000000000011');
    $view->setProject($project);
    $inscription = new YLInscription($object, '2a000000-0000-4000-8000-000000000012');
    $inscription->setProject($project);
    foreach ([$view, $inscription] as $content) {
        $entityManager->persist($content);
    }
    $entityManager->flush();
    $object->addView($view);
    $object->addView($inscription);
    $entityManager->flush();

    $entityManager->clear();
    $storedView = $entityManager->find(YLView::class, $view->getId());
    if (!$storedView instanceof YLView) {
        throw new RuntimeException('Language contract view unavailable.');
    }
    $layer = new YLLayer(
        $storedView,
        30,
        60,
        90,
        0.5,
        '2a000000-0000-4000-8000-000000000021',
        'P;0.1#0.1;0.9#0.1;0.9#0.9',
    );
    $layer->setProject($storedView->getProject());
    $entityManager->persist($layer);
    $entityManager->flush();

    $bulkTextCount = 501;
    for ($index = 1; $index <= $bulkTextCount; ++$index) {
        $bulkText = new YLText(sprintf('2b%06x-0000-4000-8000-000000000000', $index));
        $bulkText->setProject($storedView->getProject());
        $entityManager->persist($bulkText);
    }
    $entityManager->flush();

    $systemGroupRows = $connection->fetchAllAssociative(
        'SELECT b.id, g.type FROM ylbase b INNER JOIN ylgroup g ON g.id = b.id WHERE b.project_id = :project AND g.type IN (1, 2) ORDER BY g.type',
        ['project' => $projectId],
    );
    $owners = [
        'regularGroup' => $regularGroup->getId(),
        'object' => $object->getId(),
        'text' => $text->getId(),
        'url' => $url->getId(),
        'lightTable' => $lightTable->getId(),
        'view' => $view->getId(),
        'inscription' => $inscription->getId(),
        'layer' => $layer->getId(),
        'importGroup' => (int) ($systemGroupRows[0]['id'] ?? 0),
        'trashGroup' => (int) ($systemGroupRows[1]['id'] ?? 0),
    ];
    $entityManager->clear();

    $responses['editorCannotAdd'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/en',
        'editor',
        'editor-secret',
    );
    $responses['addEnglish'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/en',
        'admin',
        'admin-secret',
    );
    $englishSnapshot = $languageSnapshot($projectId, 'en');
    $englishFields = $metadataFields($projectId, 'en', $owners);
    $responses['duplicateEnglish'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/EN',
        'admin',
        'admin-secret',
    );
    $responses['cannotRemoveDefault'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveLanguageFromProject/project/'.$projectId.'/language/de',
        'admin',
        'admin-secret',
    );

    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_english_record_delete
BEFORE DELETE ON ylflexmetadatarecord
WHEN LOWER(OLD.language) = 'en'
BEGIN
    SELECT RAISE(ABORT, 'fixture language delete failure');
END
SQL,
    );
    $responses['failedRemove'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveLanguageFromProject/project/'.$projectId.'/language/en',
        'admin',
        'admin-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_english_record_delete');
    $englishAfterFailedRemove = $languageSnapshot($projectId, 'en');

    $responses['removeEnglish'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveLanguageFromProject/project/'.$projectId.'/language/en',
        'admin',
        'admin-secret',
    );
    $englishAfterRemove = $languageSnapshot($projectId, 'en');
    $responses['removeMissingEnglish'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveLanguageFromProject/project/'.$projectId.'/language/en',
        'admin',
        'admin-secret',
    );

    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_french_metadata_insert
BEFORE INSERT ON keyvaluepair
WHEN NEW.keyname = 'HIBase.source'
BEGIN
    SELECT RAISE(ABORT, 'fixture language insert failure');
END
SQL,
    );
    $responses['failedAdd'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/fr',
        'admin',
        'admin-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_french_metadata_insert');
    $frenchAfterFailedAdd = $languageSnapshot($projectId, 'fr');
    $responses['addFrenchAfterFailure'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/fr',
        'admin',
        'admin-secret',
    );
    $frenchAfterRecovery = $languageSnapshot($projectId, 'fr');

    $notificationMessages = array_map(
        static fn (array $event): mixed => $event['payload']['message'] ?? null,
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'responses' => $responses,
        'englishSnapshot' => $englishSnapshot,
        'englishFields' => $englishFields,
        'englishAfterFailedRemove' => $englishAfterFailedRemove,
        'englishAfterRemove' => $englishAfterRemove,
        'frenchAfterFailedAdd' => $frenchAfterFailedAdd,
        'frenchAfterRecovery' => $frenchAfterRecovery,
        'bulkTextCount' => $bulkTextCount,
        'notifications' => $notificationMessages,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
