<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-template-lifecycle-contract-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLProject;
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

    $request = static function (
        string $method,
        string $path,
        string $username,
        string $password,
        ?array $payload = null,
    ) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => '2001:db8:29::14',
                'HTTPS' => 'on',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
                'CONTENT_TYPE' => 'application/json',
            ],
            content: $payload === null ? null : json_encode($payload, JSON_THROW_ON_ERROR),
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

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $password,
    );
    $sysop = $createUser('sysop', 'sysop-secret');
    $admin = $createUser('admin', 'admin-secret');
    $editor = $createUser('editor', 'editor-secret');
    foreach ([$sysop, $admin, $editor] as $user) {
        $entityManager->persist($user);
    }
    $entityManager->flush();
    $editorId = $editor->getId();

    $setupResponses = [];
    $setupResponses['project'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/admin/language/de',
        'sysop',
        'sysop-secret',
    );
    $projectId = is_array($setupResponses['project']['body']) && is_numeric($setupResponses['project']['body']['id'] ?? null)
        ? (int) $setupResponses['project']['body']['id']
        : 0;
    $setupResponses['foreignProject'] = $request(
        'POST',
        '/api/legacy/sysopCreateProject/admin/language/de',
        'sysop',
        'sysop-secret',
    );
    $foreignProjectId = is_array($setupResponses['foreignProject']['body']) && is_numeric($setupResponses['foreignProject']['body']['id'] ?? null)
        ? (int) $setupResponses['foreignProject']['body']['id']
        : 0;
    if ($projectId <= 0 || $foreignProjectId <= 0) {
        throw new RuntimeException('Template contract projects unavailable.');
    }

    $entityManager->clear();
    $project = $entityManager->find(YLProject::class, $projectId);
    $storedEditor = $entityManager->find(YLUser::class, $editorId);
    if (!$project instanceof YLProject || !$storedEditor instanceof YLUser) {
        throw new RuntimeException('Template contract project or editor could not be loaded.');
    }
    $entityManager->persist(new YLRole($storedEditor, $project, YL_Roles::USER));
    $entityManager->flush();
    $setupResponses['english'] = $request(
        'POST',
        '/api/legacy/adminAddLanguageToProject/project/'.$projectId.'/language/en',
        'admin',
        'admin-secret',
    );

    foreach (glob($notificationService->getOutboxDirectory().'/*.json') ?: [] as $notificationFile) {
        @unlink($notificationFile);
    }

    $insertRecord = static function (
        int $ownerId,
        string $language,
        array $values,
    ) use ($connection): int {
        $connection->insert('ylflexmetadatarecord', [
            'language' => $language,
            'OWNER_id' => $ownerId,
        ]);
        $recordId = (int) $connection->lastInsertId();
        foreach ($values as $key => $value) {
            $connection->insert('keyvaluepair', [
                'keyname' => $key,
                'value' => $value,
                'PARENT_id' => $recordId,
            ]);
        }

        return $recordId;
    };
    $insertObject = static function (int $targetProjectId, int $ordinal) use ($connection): int {
        $connection->insert('ylbase', [
            'uuid' => sprintf('4b000000-0000-4000-8000-%012d', $ordinal),
            'timestamp' => 1722240000000 + $ordinal,
            'project_id' => $targetProjectId,
            'base' => 'YLObject',
        ]);
        $objectId = (int) $connection->lastInsertId();
        $connection->insert('ylobject', [
            'id' => $objectId,
            'sortorder' => '',
            'DEFAULTVIEW_id' => null,
        ]);

        return $objectId;
    };

    $bulkObjectCount = 503;
    $bulkObjectIds = [];
    $firstRecordIds = [];
    $connection->beginTransaction();
    try {
        for ($index = 0; $index < $bulkObjectCount; ++$index) {
            $objectId = $insertObject($projectId, $index + 1);
            $bulkObjectIds[] = $objectId;
            $deRecord = $insertRecord($objectId, 'de', [
                'Sentinel.keep' => 'de-'.$index,
                'Research.materialExtra' => 'keep-extra-'.$index,
            ]);
            if ($index === 0) {
                $firstRecordIds['earlyDe'] = $deRecord;
                $firstRecordIds['lastDe'] = $insertRecord($objectId, 'de', [
                    'Sentinel.keep' => 'last-de',
                ]);
                $firstRecordIds['staleFr'] = $insertRecord($objectId, 'fr', [
                    'Sentinel.keep' => 'stale-fr',
                ]);
            } else {
                $insertRecord($objectId, 'en', ['Sentinel.keep' => 'en-'.$index]);
            }
        }

        $foreignObjectId = $insertObject($foreignProjectId, 900001);
        $foreignRecordId = $insertRecord($foreignObjectId, 'de', [
            'Research.note' => 'foreign-note',
            'Research.material' => 'foreign-material',
            'Sentinel.keep' => 'foreign-sentinel',
        ]);
        $connection->commit();
    } catch (Throwable $exception) {
        if ($connection->isTransactionActive()) {
            $connection->rollBack();
        }
        throw $exception;
    }

    $templateSnapshot = static function (int $targetProjectId, string $prefix) use ($connection): array {
        $template = $connection->fetchAssociative(
            <<<'SQL'
SELECT id, namespaceprefix, namespaceuri, namespaceurl, sortorder
FROM ylflexmetadatatemplate
WHERE PROJECT_id = :project AND namespaceprefix = :prefix
SQL,
            ['project' => $targetProjectId, 'prefix' => $prefix],
        );
        if ($template === false) {
            return ['template' => null, 'sets' => [], 'names' => []];
        }
        $sets = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT id, tagname, richtext
FROM ylflexmetadataset
WHERE TEMPLATE_id = :template
ORDER BY id
SQL,
            ['template' => $template['id']],
        );
        $names = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT n.language, n.displayname, s.tagname
FROM ylflexmetadataname n
INNER JOIN ylflexmetadataset s ON s.id = n.SET_id
WHERE s.TEMPLATE_id = :template
ORDER BY s.id, n.language
SQL,
            ['template' => $template['id']],
        );

        return ['template' => $template, 'sets' => $sets, 'names' => $names];
    };
    $countProjectKey = static function (int $targetProjectId, string $key) use ($connection): int {
        return (int) $connection->fetchOne(
            <<<'SQL'
SELECT COUNT(*)
FROM keyvaluepair kv
INNER JOIN ylflexmetadatarecord r ON r.id = kv.PARENT_id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project AND kv.keyname = :key
SQL,
            ['project' => $targetProjectId, 'key' => $key],
        );
    };
    $countProjectPrefix = static function (int $targetProjectId, string $prefix) use ($connection): int {
        return (int) $connection->fetchOne(
            <<<'SQL'
SELECT COUNT(*)
FROM keyvaluepair kv
INNER JOIN ylflexmetadatarecord r ON r.id = kv.PARENT_id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project
  AND SUBSTR(kv.keyname, 1, :prefixLength) = :prefix
SQL,
            ['project' => $targetProjectId, 'prefix' => $prefix, 'prefixLength' => strlen($prefix)],
        );
    };
    $recordKeys = static function (int $recordId, string $prefix = '') use ($connection): array {
        $parameters = ['record' => $recordId];
        $where = '';
        if ($prefix !== '') {
            $where = ' AND SUBSTR(keyname, 1, :prefixLength) = :prefix';
            $parameters['prefix'] = $prefix;
            $parameters['prefixLength'] = strlen($prefix);
        }

        return $connection->fetchAllAssociative(
            'SELECT keyname, value FROM keyvaluepair WHERE PARENT_id = :record'.$where.' ORDER BY keyname, id',
            $parameters,
        );
    };
    $projectRecordCount = static function (int $targetProjectId) use ($connection): int {
        return (int) $connection->fetchOne(
            <<<'SQL'
SELECT COUNT(*)
FROM ylflexmetadatarecord r
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project AND b.base = 'YLObject'
SQL,
            ['project' => $targetProjectId],
        );
    };

    $responses = [];
    $rollbackPayload = [
        'namespacePrefix' => 'Rollback',
        'namespaceURI' => 'urn:yenda:rollback',
        'namespaceURL' => 'rollback-schema',
        'entries' => [['tagname' => 'fail', 'richText' => false, 'displayNames' => []]],
    ];
    $failureObjectId = $bulkObjectIds[501];
    $failureRecordId = (int) $connection->fetchOne(
        <<<'SQL'
SELECT id
FROM ylflexmetadatarecord
WHERE OWNER_id = :owner AND language = 'de'
ORDER BY id DESC
LIMIT 1
SQL,
        ['owner' => $failureObjectId],
    );
    $connection->executeStatement(sprintf(
        <<<'SQL'
CREATE TRIGGER fail_template_field_insert
BEFORE INSERT ON keyvaluepair
WHEN NEW.keyname = 'Rollback.fail' AND NEW.PARENT_id = %d
BEGIN
    SELECT RAISE(ABORT, 'fixture template insert failure');
END
SQL,
        $failureRecordId,
    ));
    $responses['failedAdd'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'admin',
        'admin-secret',
        $rollbackPayload,
    );
    $connection->executeStatement('DROP TRIGGER fail_template_field_insert');
    $rollbackAfterFailure = [
        'snapshot' => $templateSnapshot($projectId, 'Rollback'),
        'keys' => $countProjectKey($projectId, 'Rollback.fail'),
    ];
    $responses['recoveredAdd'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'admin',
        'admin-secret',
        $rollbackPayload,
    );
    $rollbackTemplate = $templateSnapshot($projectId, 'Rollback');
    $rollbackTemplateId = (int) ($rollbackTemplate['template']['id'] ?? 0);
    $responses['removeRecoveredTemplate'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveTemplateFromProject/'.$rollbackTemplateId,
        'admin',
        'admin-secret',
    );

    $researchPayload = [
        'namespacePrefix' => 'Research',
        'namespaceURI' => 'urn:yenda:research:v1',
        'namespaceURL' => 'research-schema-v1',
        'entries' => [
            [
                'tagname' => 'note',
                'richText' => false,
                'displayNames' => [
                    ['language' => 'de', 'displayName' => 'Notiz'],
                    ['language' => 'en', 'displayName' => 'Note'],
                ],
            ],
            [
                'tagname' => 'summary',
                'richText' => true,
                'displayNames' => [
                    ['language' => 'de', 'displayName' => 'Zusammenfassung'],
                    ['language' => 'en', 'displayName' => 'Summary'],
                ],
            ],
        ],
    ];
    $responses['editorCannotAdd'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'editor',
        'editor-secret',
        $researchPayload,
    );
    $responses['addTemplate'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'admin',
        'admin-secret',
        $researchPayload,
    );
    $responses['duplicateTemplate'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'admin',
        'admin-secret',
        array_replace($researchPayload, ['namespacePrefix' => 'research']),
    );
    $templateAfterAdd = $templateSnapshot($projectId, 'Research');
    $researchTemplateId = (int) ($templateAfterAdd['template']['id'] ?? 0);
    $setIds = [];
    foreach ($templateAfterAdd['sets'] as $set) {
        $setIds[(string) $set['tagname']] = (int) $set['id'];
    }
    $createdEnglishRecord = (int) $connection->fetchOne(
        <<<'SQL'
SELECT id
FROM ylflexmetadatarecord
WHERE OWNER_id = :owner AND language = 'en'
ORDER BY id DESC
LIMIT 1
SQL,
        ['owner' => $bulkObjectIds[0]],
    );
    $fanOutAfterAdd = [
        'objectCount' => $bulkObjectCount,
        'recordCount' => $projectRecordCount($projectId),
        'noteCount' => $countProjectKey($projectId, 'Research.note'),
        'summaryCount' => $countProjectKey($projectId, 'Research.summary'),
        'sentinelCount' => $countProjectKey($projectId, 'Sentinel.keep'),
        'earlyDuplicate' => $recordKeys($firstRecordIds['earlyDe'], 'Research.'),
        'lastDuplicate' => $recordKeys($firstRecordIds['lastDe'], 'Research.'),
        'staleLanguage' => $recordKeys($firstRecordIds['staleFr'], 'Research.'),
        'createdEnglish' => $recordKeys($createdEnglishRecord),
        'foreignNote' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $foreignRecordId, 'key' => 'Research.note'],
        ),
    ];

    $responses['legacyUpdate'] = $request(
        'GET',
        '/api/legacy/adminUpdateTemplate/template/'.$researchTemplateId.'/templateURI/urn-research-v2/templateURL/research-schema-v2',
        'admin',
        'admin-secret',
    );
    $templateAfterLegacyUpdate = $templateSnapshot($projectId, 'Research');
    $responses['patchUpdate'] = $request(
        'PATCH',
        '/api/legacy/adminUpdateTemplate/'.$researchTemplateId,
        'admin',
        'admin-secret',
        [
            'namespaceURI' => 'https://example.test/research/v3',
            'namespaceURL' => 'https://example.test/research-v3.xsd',
        ],
    );
    $customSortOrder = $setIds['summary'].','.$setIds['note'];
    $responses['malformedSortFields'] = $request(
        'PATCH',
        '/api/legacy/adminUpdateTemplateSortOrder/'.$researchTemplateId,
        'admin',
        'admin-secret',
        ['unexpected' => $customSortOrder],
    );
    $templateAfterMalformedSort = $templateSnapshot($projectId, 'Research');
    $responses['sortFields'] = $request(
        'PATCH',
        '/api/legacy/adminUpdateTemplateSortOrder/'.$researchTemplateId,
        'admin',
        'admin-secret',
        ['sortOrder' => $customSortOrder],
    );

    $responses['upsertDisplayName'] = $request(
        'POST',
        '/api/legacy/adminCreateSetDisplayName/set/'.$setIds['summary'],
        'admin',
        'admin-secret',
        ['language' => 'de', 'displayName' => 'Zusammenfassung neu'],
    );
    $responses['createDisplayName'] = $request(
        'POST',
        '/api/legacy/adminCreateSetDisplayName/set/'.$setIds['summary'],
        'admin',
        'admin-secret',
        ['language' => 'fr', 'displayName' => 'Résumé'],
    );
    $responses['updateDisplayName'] = $request(
        'PATCH',
        '/api/legacy/adminUpdateSetDisplayName/set/'.$setIds['summary'],
        'admin',
        'admin-secret',
        ['language' => 'fr', 'displayName' => 'Résumé final'],
    );
    $responses['missingDisplayName'] = $request(
        'PATCH',
        '/api/legacy/adminUpdateSetDisplayName/set/'.$setIds['summary'],
        'admin',
        'admin-secret',
        ['language' => 'it', 'displayName' => 'Riassunto'],
    );

    $lateObjectId = $insertObject($projectId, 800001);
    $lateDeRecordId = $insertRecord($lateObjectId, 'de', [
        'Sentinel.keep' => 'late-de',
        'Research.materialExtra' => 'late-extra',
    ]);
    $responses['addSet'] = $request(
        'POST',
        '/api/legacy/adminAddSetToTemplate/template/'.$researchTemplateId,
        'admin',
        'admin-secret',
        ['tagname' => 'material', 'richText' => false],
    );
    $templateAfterSet = $templateSnapshot($projectId, 'Research');
    $materialSetId = 0;
    foreach ($templateAfterSet['sets'] as $set) {
        if ($set['tagname'] === 'material') {
            $materialSetId = (int) $set['id'];
        }
    }
    $fanOutAfterSet = [
        'recordCount' => $projectRecordCount($projectId),
        'materialCount' => $countProjectKey($projectId, 'Research.material'),
        'earlyDuplicateMaterial' => $recordKeys($firstRecordIds['earlyDe'], 'Research.material'),
        'lastDuplicateMaterial' => $recordKeys($firstRecordIds['lastDe'], 'Research.material'),
        'staleLanguageMaterial' => $recordKeys($firstRecordIds['staleFr'], 'Research.material'),
        'lateDeMaterial' => $recordKeys($lateDeRecordId, 'Research.material'),
        'lateEnglishRecords' => (int) $connection->fetchOne(
            "SELECT COUNT(*) FROM ylflexmetadatarecord WHERE OWNER_id = :owner AND language = 'en'",
            ['owner' => $lateObjectId],
        ),
        'foreignMaterial' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $foreignRecordId, 'key' => 'Research.material'],
        ),
    ];

    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_material_delete
BEFORE DELETE ON keyvaluepair
WHEN OLD.keyname = 'Research.material'
BEGIN
    SELECT RAISE(ABORT, 'fixture metadata set delete failure');
END
SQL,
    );
    $responses['failedRemoveSet'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveSetFromTemplate/'.$materialSetId,
        'admin',
        'admin-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_material_delete');
    $setAfterFailedRemove = [
        'snapshot' => $templateSnapshot($projectId, 'Research'),
        'materialCount' => $countProjectKey($projectId, 'Research.material'),
    ];
    $responses['removeSet'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveSetFromTemplate/'.$materialSetId,
        'admin',
        'admin-secret',
    );
    $setAfterRemove = [
        'snapshot' => $templateSnapshot($projectId, 'Research'),
        'materialCount' => $countProjectKey($projectId, 'Research.material'),
        'materialExtraCount' => $countProjectKey($projectId, 'Research.materialExtra'),
    ];

    $templateBeforeFailedRemove = $templateSnapshot($projectId, 'Research');
    $prefixCountBeforeFailedRemove = $countProjectPrefix($projectId, 'Research.');
    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_research_template_delete
BEFORE DELETE ON ylflexmetadatatemplate
WHEN OLD.namespaceprefix = 'Research'
BEGIN
    SELECT RAISE(ABORT, 'fixture template delete failure');
END
SQL,
    );
    $responses['failedRemoveTemplate'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveTemplateFromProject/'.$researchTemplateId,
        'admin',
        'admin-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_research_template_delete');
    $templateAfterFailedRemove = [
        'snapshot' => $templateSnapshot($projectId, 'Research'),
        'prefixCount' => $countProjectPrefix($projectId, 'Research.'),
    ];
    $responses['removeTemplate'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveTemplateFromProject/'.$researchTemplateId,
        'admin',
        'admin-secret',
    );
    $finalState = [
        'snapshot' => $templateSnapshot($projectId, 'Research'),
        'prefixCount' => $countProjectPrefix($projectId, 'Research.'),
        'sentinelCount' => $countProjectKey($projectId, 'Sentinel.keep'),
        'foreignNote' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $foreignRecordId, 'key' => 'Research.note'],
        ),
        'foreignMaterial' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $foreignRecordId, 'key' => 'Research.material'],
        ),
    ];

    $connection->insert('keyvaluepair', [
        'keyname' => 'Ä_%Extra.keep',
        'value' => 'unicode-similar-prefix',
        'PARENT_id' => $firstRecordIds['earlyDe'],
    ]);
    $connection->insert('keyvaluepair', [
        'keyname' => 'Ä_x.keep',
        'value' => 'unicode-wildcard-lookalike',
        'PARENT_id' => $firstRecordIds['earlyDe'],
    ]);
    $responses['addUnicodeTemplate'] = $request(
        'POST',
        '/api/legacy/adminAddTemplateToProject/project/'.$projectId,
        'admin',
        'admin-secret',
        [
            'namespacePrefix' => 'Ä_%',
            'namespaceURI' => 'urn:yenda:unicode',
            'namespaceURL' => 'unicode-schema',
            'entries' => [['tagname' => 'feld', 'richText' => false, 'displayNames' => []]],
        ],
    );
    $unicodeTemplate = $templateSnapshot($projectId, 'Ä_%');
    $unicodeTemplateId = (int) ($unicodeTemplate['template']['id'] ?? 0);
    $unicodeFieldCount = $countProjectKey($projectId, 'Ä_%.feld');
    $responses['removeUnicodeTemplate'] = $request(
        'DELETE',
        '/api/legacy/adminRemoveTemplateFromProject/'.$unicodeTemplateId,
        'admin',
        'admin-secret',
    );
    $unicodeAfterRemove = [
        'snapshot' => $templateSnapshot($projectId, 'Ä_%'),
        'fieldCount' => $countProjectKey($projectId, 'Ä_%.feld'),
        'similarPrefix' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $firstRecordIds['earlyDe'], 'key' => 'Ä_%Extra.keep'],
        ),
        'wildcardLookalike' => $connection->fetchOne(
            'SELECT value FROM keyvaluepair WHERE PARENT_id = :record AND keyname = :key',
            ['record' => $firstRecordIds['earlyDe'], 'key' => 'Ä_x.keep'],
        ),
    ];

    $notificationEvents = array_map(
        static fn (array $event): array => [
            'message' => $event['payload']['message'] ?? null,
            'projectID' => $event['payload']['projectID'] ?? null,
            'data' => $event['payload']['data'] ?? null,
        ],
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'setupResponses' => $setupResponses,
        'responses' => $responses,
        'bulkObjectCount' => $bulkObjectCount,
        'rollbackAfterFailure' => $rollbackAfterFailure,
        'templateAfterAdd' => $templateAfterAdd,
        'fanOutAfterAdd' => $fanOutAfterAdd,
        'templateAfterLegacyUpdate' => $templateAfterLegacyUpdate,
        'templateAfterMalformedSort' => $templateAfterMalformedSort,
        'templateAfterSet' => $templateAfterSet,
        'fanOutAfterSet' => $fanOutAfterSet,
        'setAfterFailedRemove' => $setAfterFailedRemove,
        'setAfterRemove' => $setAfterRemove,
        'templateBeforeFailedRemove' => $templateBeforeFailedRemove,
        'prefixCountBeforeFailedRemove' => $prefixCountBeforeFailedRemove,
        'templateAfterFailedRemove' => $templateAfterFailedRemove,
        'finalState' => $finalState,
        'unicodeFieldCount' => $unicodeFieldCount,
        'unicodeAfterRemove' => $unicodeAfterRemove,
        'notifications' => $notificationEvents,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
