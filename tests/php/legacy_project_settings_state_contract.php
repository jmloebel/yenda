<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-project-settings-state-contract-'.bin2hex(random_bytes(6));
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

use App\Entity\legacy\YLLanguage;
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
                'REMOTE_ADDR' => '2001:db8:29::20',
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
    $createProject = static function (): array {
        $project = new YLProject();
        $german = new YLLanguage('de');
        $english = new YLLanguage('en');
        $german->setProject($project);
        $english->setProject($project);
        $project->getLanguages()->add($german);
        $project->getLanguages()->add($english);
        $project->setDefaultLanguage($german);

        return [$project, $german, $english];
    };
    $metadataSnapshot = static function (int $projectId) use ($connection): array {
        return $connection->fetchAllAssociative(
            'SELECT languageid, title FROM ylprojectmetadata WHERE PROJECT_id = :project ORDER BY id',
            ['project' => $projectId],
        );
    };
    $defaultLanguage = static function (int $projectId) use ($connection): ?string {
        $language = $connection->fetchOne(
            <<<'SQL'
SELECT l.languageid
FROM ylproject p
LEFT JOIN yllanguage l ON l.id = p.DEFAULTLANGUAGE_id
WHERE p.id = :project
SQL,
            ['project' => $projectId],
        );

        return is_string($language) ? $language : null;
    };

    $sysop = $createUser('sysop', 'sysop-secret');
    $admin = $createUser('admin', 'admin-secret');
    $editor = $createUser('editor', 'editor-secret');
    $guest = $createUser('guest', 'guest-secret');
    $otherAdmin = $createUser('otheradmin', 'other-admin-secret');
    [$project] = $createProject();
    [$otherProject] = $createProject();
    foreach ([$sysop, $admin, $editor, $guest, $otherAdmin, $project, $otherProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->persist(new YLRole($admin, $project, YL_Roles::ADMIN));
    $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    $entityManager->persist(new YLRole($guest, $project, YL_Roles::GUEST));
    $entityManager->persist(new YLRole($otherAdmin, $otherProject, YL_Roles::ADMIN));
    $entityManager->persist(new YLProjectMetadata('DE', 'Historischer Titel', $project));
    $entityManager->persist(new YLProjectMetadata('en', 'Old English title', $project));
    $entityManager->flush();

    $projectId = $project->getId();
    $responses = [];
    $metadataPayload = static fn (string $language, string $title): string => json_encode(
        ['languageID' => $language, 'title' => $title],
        JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE,
    );
    $responses['guestCannotUpdateMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'guest',
        'guest-secret',
        $metadataPayload('de', 'Guest title'),
    );
    $responses['foreignAdminCannotUpdateMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'otheradmin',
        'other-admin-secret',
        $metadataPayload('de', 'Foreign title'),
    );
    $responses['malformedMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'editor',
        'editor-secret',
        '{invalid',
    );
    $responses['missingMetadataLanguage'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['title' => 'Missing language'], JSON_THROW_ON_ERROR),
    );
    $responses['createExactLowercaseMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'editor',
        'editor-secret',
        $metadataPayload('de', 'Neuer deutscher Titel'),
    );
    $englishTitle = "Egypt & Nubia – Ägypten\nResearch edition";
    $responses['updateExistingMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'admin',
        'admin-secret',
        $metadataPayload('en', $englishTitle),
    );
    $responses['webAliasMetadata'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['lang' => 'fr', 'title' => 'Titre sans langue de projet'], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
    );

    $responses['guestCannotChangeDefault'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/en',
        'guest',
        'guest-secret',
    );
    $responses['foreignAdminCannotChangeDefault'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/en',
        'otheradmin',
        'other-admin-secret',
    );
    $responses['unknownDefaultLanguage'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/fr',
        'editor',
        'editor-secret',
    );
    $responses['caseInsensitiveDefaultLanguage'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/EN',
        'editor',
        'editor-secret',
    );
    $defaultAfterEnglish = $defaultLanguage($projectId);
    $responses['idempotentDefaultLanguage'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/en',
        'editor',
        'editor-secret',
    );
    $responses['restoreGermanDefault'] = $request(
        'PATCH',
        '/api/legacy/updateProjectDefaultLanguage/project/'.$projectId.'/language/DE',
        'admin',
        'admin-secret',
    );
    $defaultAfterGerman = $defaultLanguage($projectId);

    $metadataBeforeFailure = $metadataSnapshot($projectId);
    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_project_metadata_insert
BEFORE INSERT ON ylprojectmetadata
WHEN NEW.languageid = 'failure-probe'
BEGIN
    SELECT RAISE(ABORT, 'fixture project metadata failure');
END
SQL,
    );
    $responses['failedMetadataCreate'] = $request(
        'PATCH',
        '/api/legacy/updateProjectMetadata/'.$projectId,
        'editor',
        'editor-secret',
        $metadataPayload('failure-probe', 'must roll back'),
    );
    $metadataAfterFailure = $metadataSnapshot($projectId);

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
        'englishTitle' => $englishTitle,
        'metadataBeforeFailure' => $metadataBeforeFailure,
        'metadataAfterFailure' => $metadataAfterFailure,
        'defaultAfterEnglish' => $defaultAfterEnglish,
        'defaultAfterGerman' => $defaultAfterGerman,
        'notifications' => $notifications,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
