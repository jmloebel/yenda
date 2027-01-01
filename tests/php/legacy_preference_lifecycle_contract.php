<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-preference-lifecycle-contract-'.bin2hex(random_bytes(6));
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
use App\Entity\legacy\YLPreference;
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
        ?string $content = null,
    ) use ($kernel): array {
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: [
                'REMOTE_ADDR' => '2001:db8:29::19',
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
        $language = new YLLanguage('de');
        $project->getLanguages()->add($language);
        $project->setDefaultLanguage($language);

        return $project;
    };
    $snapshot = static function (int $projectId) use ($connection): array {
        return $connection->fetchAllAssociative(
            'SELECT id, keyname, value FROM ylpreference WHERE PROJECT_id = :project ORDER BY id',
            ['project' => $projectId],
        );
    };

    $sysop = $createUser('sysop', 'sysop-secret');
    $admin = $createUser('admin', 'admin-secret');
    $editor = $createUser('editor', 'editor-secret');
    $guest = $createUser('guest', 'guest-secret');
    $otherAdmin = $createUser('otheradmin', 'other-admin-secret');
    $project = $createProject();
    $otherProject = $createProject();
    foreach ([$sysop, $admin, $editor, $guest, $otherAdmin, $project, $otherProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->persist(new YLRole($admin, $project, YL_Roles::ADMIN));
    $entityManager->persist(new YLRole($editor, $project, YL_Roles::USER));
    $entityManager->persist(new YLRole($guest, $project, YL_Roles::GUEST));
    $entityManager->persist(new YLRole($otherAdmin, $otherProject, YL_Roles::ADMIN));
    $groupSortOrder = new YLPreference('groupSortOrder', '12,11', $project);
    $colors = new YLPreference('colors', '255,0,0', $project);
    $otherPreference = new YLPreference('polygons', 'M 0 0 L 1 1', $otherProject);
    foreach ([$groupSortOrder, $colors, $otherPreference] as $preference) {
        $entityManager->persist($preference);
    }
    $entityManager->flush();

    $projectId = $project->getId();
    $otherProjectId = $otherProject->getId();
    $responses = [];
    $responses['guestCannotCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'guest',
        'guest-secret',
        json_encode(['key' => 'polygons', 'value' => 'guest-value'], JSON_THROW_ON_ERROR),
    );
    $responses['foreignAdminCannotCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'otheradmin',
        'other-admin-secret',
        json_encode(['key' => 'polygons', 'value' => 'foreign-value'], JSON_THROW_ON_ERROR),
    );
    $responses['malformedCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        '{invalid',
    );
    $responses['missingValue'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['key' => 'polygons'], JSON_THROW_ON_ERROR),
    );
    $responses['duplicateCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['key' => 'colors', 'value' => 'must-not-overwrite'], JSON_THROW_ON_ERROR),
    );
    $responses['caseSensitiveCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['key' => 'Colors', 'value' => '0,255,0'], JSON_THROW_ON_ERROR),
    );
    $responses['create'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['key' => 'polygons', 'value' => 'M 0 0 L 2 2'], JSON_THROW_ON_ERROR),
    );
    $createdPreferenceId = is_array($responses['create']['body']) && is_numeric($responses['create']['body']['id'] ?? null)
        ? (int) $responses['create']['body']['id']
        : 0;
    $casePreferenceId = is_array($responses['caseSensitiveCreate']['body']) && is_numeric($responses['caseSensitiveCreate']['body']['id'] ?? null)
        ? (int) $responses['caseSensitiveCreate']['body']['id']
        : 0;
    if ($createdPreferenceId <= 0 || $casePreferenceId <= 0) {
        throw new RuntimeException('Preference creation did not return persisted IDs.');
    }

    $updatedValue = "R 0.1 0.2 0.3 0.4|Ägypten\nsecond line";
    $responses['guestCannotUpdate'] = $request(
        'PATCH',
        '/api/legacy/updatePreference/pref/'.$createdPreferenceId,
        'guest',
        'guest-secret',
        'guest-update',
    );
    $responses['update'] = $request(
        'PATCH',
        '/api/legacy/updatePreference/pref/'.$createdPreferenceId,
        'editor',
        'editor-secret',
        $updatedValue,
    );
    $responses['crossProjectUpdate'] = $request(
        'PATCH',
        '/api/legacy/updatePreference/pref/'.$otherPreference->getId(),
        'editor',
        'editor-secret',
        'cross-project-value',
    );
    $responses['otherAdminUpdate'] = $request(
        'PATCH',
        '/api/legacy/updatePreference/pref/'.$otherPreference->getId(),
        'otheradmin',
        'other-admin-secret',
        'project-two-value',
    );
    $responses['missingUpdate'] = $request(
        'PATCH',
        '/api/legacy/updatePreference/pref/999999',
        'sysop',
        'sysop-secret',
        'missing',
    );

    $responses['protectedDelete'] = $request(
        'DELETE',
        '/api/legacy/deletePreference/'.$groupSortOrder->getId(),
        'editor',
        'editor-secret',
    );
    $responses['guestCannotDelete'] = $request(
        'DELETE',
        '/api/legacy/deletePreference/'.$casePreferenceId,
        'guest',
        'guest-secret',
    );
    $responses['delete'] = $request(
        'DELETE',
        '/api/legacy/deletePreference/'.$casePreferenceId,
        'editor',
        'editor-secret',
    );
    $responses['missingDelete'] = $request(
        'DELETE',
        '/api/legacy/deletePreference/'.$casePreferenceId,
        'editor',
        'editor-secret',
    );

    $snapshotBeforeFailure = $snapshot($projectId);
    $connection->executeStatement(
        <<<'SQL'
CREATE TRIGGER fail_preference_insert
BEFORE INSERT ON ylpreference
WHEN NEW.keyname = 'failure-probe'
BEGIN
    SELECT RAISE(ABORT, 'fixture preference insert failure');
END
SQL,
    );
    $responses['failedCreate'] = $request(
        'POST',
        '/api/legacy/createPreference/project/'.$projectId,
        'editor',
        'editor-secret',
        json_encode(['key' => 'failure-probe', 'value' => 'must-roll-back'], JSON_THROW_ON_ERROR),
    );
    $snapshotAfterFailure = $snapshot($projectId);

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
        'otherProjectId' => $otherProjectId,
        'updatedValue' => $updatedValue,
        'snapshotBeforeFailure' => $snapshotBeforeFailure,
        'snapshotAfterFailure' => $snapshotAfterFailure,
        'otherProjectSnapshot' => $snapshot($otherProjectId),
        'notifications' => $notifications,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
