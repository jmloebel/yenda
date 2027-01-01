<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-flex-metadata-lifecycle-contract-'.bin2hex(random_bytes(6));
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
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLURL;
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
        ?string $content = null,
    ) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => '2001:db8:29::30',
                'HTTPS' => 'on',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
                'CONTENT_TYPE' => 'application/json; charset=utf-8',
            ],
            content: $content,
        );
        $response = $kernel->handle($httpRequest);
        $rawBody = $response->getContent();
        $body = $rawBody;
        if (is_string($rawBody) && $rawBody !== '') {
            try {
                $body = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                // Plain-text legacy responses intentionally remain strings.
            }
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $body,
            'rawBody' => $rawBody,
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
    $createProject = static function (): YLProject {
        $project = new YLProject();
        $german = new YLLanguage('de');
        $english = new YLLanguage('en');
        $german->setProject($project);
        $english->setProject($project);
        $project->getLanguages()->add($german);
        $project->getLanguages()->add($english);
        $project->setDefaultLanguage($german);

        return $project;
    };
    $createRecord = static function (YLGroup $owner, string $language, string $title, string $comment): YLFlexMetadataRecord {
        $record = new YLFlexMetadataRecord($language, $owner);
        $record->addEntry(new YLKeyValue('HIBase.title', $title));
        $record->addEntry(new YLKeyValue('HIBase.comment', $comment));
        $owner->getMetadata()->add($record);

        return $record;
    };
    $metadataSnapshot = static function (int $baseId) use ($connection): array {
        return $connection->fetchAllAssociative(
            <<<'SQL'
SELECT r.id, r.language, kv.keyname, kv.value
FROM ylflexmetadatarecord r
JOIN keyvaluepair kv ON kv.PARENT_id = r.id
WHERE r.OWNER_id = :base
ORDER BY r.language, kv.keyname
SQL,
            ['base' => $baseId],
        );
    };
    $recordPayload = static function (array $record, array $values, ?string $language = null): array {
        $contents = [];
        foreach (($record['contents'] ?? []) as $entry) {
            $key = $entry['key'] ?? '';
            $contents[] = [
                'id' => $entry['id'] ?? null,
                'key' => $key,
                'value' => array_key_exists($key, $values) ? $values[$key] : ($entry['value'] ?? ''),
            ];
        }

        return [
            'id' => $record['id'] ?? null,
            'language' => $language ?? ($record['language'] ?? ''),
            'contents' => $contents,
        ];
    };

    $sysop = $createUser('sysop', 'sysop-secret');
    $editor = $createUser('editor', 'editor-secret');
    $guest = $createUser('guest', 'guest-secret');
    $otherAdmin = $createUser('otheradmin', 'other-admin-secret');
    $project = $createProject();
    $otherProject = $createProject();
    $group = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, '60000000-0000-4000-8000-000000000001');
    $group->setProject($project);
    $germanRecord = $createRecord($group, 'de', 'Historischer Titel', '<span class="italic">Notiz</span>');
    $url = new YLURL('https://example.test', 'Direct title', 'Direct description', '60000000-0000-4000-8000-000000000002');
    $url->setProject($project);

    foreach ([$sysop, $editor, $guest, $otherAdmin, $project, $otherProject, $group, $url] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    $entityManager->persist(new YLRole($guest, $project, YL_Roles::GUEST));
    $entityManager->persist(new YLRole($otherAdmin, $otherProject, YL_Roles::ADMIN));
    $entityManager->flush();

    $projectId = $project->getId();
    $groupId = $group->getId();
    $urlId = $url->getId();
    $responses = [];
    $responses['guestCannotCreate'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$groupId.'/language/en', 'guest', 'guest-secret');
    $responses['foreignAdminCannotCreate'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$groupId.'/language/en', 'otheradmin', 'other-admin-secret');
    $responses['unknownLanguage'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$groupId.'/language/DE', 'editor', 'editor-secret');
    $responses['guestCanRead'] = $request('GET', '/api/legacy/getFlexMetadataRecords/'.$groupId, 'guest', 'guest-secret');
    $responses['foreignAdminCannotRead'] = $request('GET', '/api/legacy/getFlexMetadataRecords/'.$groupId, 'otheradmin', 'other-admin-secret');
    $responses['missingRead'] = $request('GET', '/api/legacy/getFlexMetadataRecords/999999', 'sysop', 'sysop-secret');
    $responses['idempotentCreate'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$groupId.'/language/de', 'editor', 'editor-secret');
    $responses['createEnglish'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$groupId.'/language/en', 'editor', 'editor-secret');
    $responses['unsupportedURLCreate'] = $request('POST', '/api/legacy/createFlexMetadataRecord/'.$urlId.'/language/en', 'editor', 'editor-secret');

    if (!is_array($responses['idempotentCreate']['body']) || !is_array($responses['createEnglish']['body'])) {
        throw new RuntimeException('Metadata creation did not return record payloads.');
    }
    $germanPayload = $recordPayload(
        $responses['idempotentCreate']['body'],
        [
            'HIBase.title' => '',
            'HIBase.comment' => "Ägypten & Nubien\n<span class=\"bold\">Fundnotiz</span>",
        ],
        'en',
    );
    $germanPayload['contents'][] = ['key' => 'Injected.unknown', 'value' => 'must be ignored'];
    $responses['guestCannotUpdate'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecord',
        'guest',
        'guest-secret',
        json_encode($germanPayload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
    );
    $responses['singleUpdate'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecord',
        'editor',
        'editor-secret',
        json_encode($germanPayload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
    );
    $afterSingleUpdate = $metadataSnapshot($groupId);

    $batchPayload = [
        $recordPayload($responses['idempotentCreate']['body'], [
            'HIBase.title' => 'Deutscher Titel',
            'HIBase.comment' => '<span class="underline">Kommentar DE</span>',
        ]),
        $recordPayload($responses['createEnglish']['body'], [
            'HIBase.title' => 'English title',
            'HIBase.comment' => '<span class="literal">Field code</span>',
        ]),
    ];
    $responses['batchUpdate'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecords',
        'editor',
        'editor-secret',
        json_encode($batchPayload, JSON_THROW_ON_ERROR),
    );
    $afterBatchUpdate = $metadataSnapshot($groupId);
    $responses['malformedBatch'] = $request('PATCH', '/api/legacy/updateFlexMetadataRecords', 'editor', 'editor-secret', '{');
    $responses['missingRecord'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecords',
        'editor',
        'editor-secret',
        '[{"id":999999,"language":"de","contents":[]}]',
    );

    $beforeFailedBatch = $metadataSnapshot($groupId);
    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_flex_metadata_update
BEFORE UPDATE ON keyvaluepair
WHEN NEW.value = '__FAIL_METADATA__'
BEGIN
    SELECT RAISE(ABORT, 'fixture flex metadata update failure');
END
SQL,
    );
    $failedBatchPayload = [
        $recordPayload($responses['idempotentCreate']['body'], [
            'HIBase.title' => 'must roll back',
            'HIBase.comment' => 'must roll back too',
        ]),
        $recordPayload($responses['createEnglish']['body'], [
            'HIBase.title' => 'also rolled back',
            'HIBase.comment' => '__FAIL_METADATA__',
        ]),
    ];
    $responses['failedBatch'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecords',
        'editor',
        'editor-secret',
        json_encode($failedBatchPayload, JSON_THROW_ON_ERROR),
    );
    $afterFailedBatch = $metadataSnapshot($groupId);
    $failedSinglePayload = $recordPayload($responses['createEnglish']['body'], [
        'HIBase.title' => 'single must roll back',
        'HIBase.comment' => '__FAIL_METADATA__',
    ]);
    $responses['failedSingle'] = $request(
        'PATCH',
        '/api/legacy/updateFlexMetadataRecord',
        'editor',
        'editor-secret',
        json_encode($failedSinglePayload, JSON_THROW_ON_ERROR),
    );
    $afterFailedSingle = $metadataSnapshot($groupId);

    $notifications = array_map(
        static fn (array $event): array => [
            'message' => $event['payload']['message'] ?? null,
            'projectID' => $event['payload']['projectID'] ?? null,
        ],
        $notificationService->readQueuedPayloads(0),
    );

    echo json_encode([
        'responses' => $responses,
        'projectId' => $projectId,
        'groupId' => $groupId,
        'germanRecordId' => $germanRecord->getId(),
        'afterSingleUpdate' => $afterSingleUpdate,
        'afterBatchUpdate' => $afterBatchUpdate,
        'beforeFailedBatch' => $beforeFailedBatch,
        'afterFailedBatch' => $afterFailedBatch,
        'afterFailedSingle' => $afterFailedSingle,
        'notifications' => $notifications,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
