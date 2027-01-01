<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\Secured;
use App\Attribute\SysopRequired;
use App\Controller\OperationalStatusController;
use App\EventListener\LegacyUserAuthorizationListener;
use App\Repository\YendaStorageManager;
use App\Security\LegacyUserAccessChecker;
use App\Service\LegacyExportJobStore;
use App\Service\OperationalAssuranceEvidenceStore;
use App\Service\OperationalHeartbeatStore;
use App\Service\OperationalIncidentStore;
use App\Service\OperationalStatusService;
use Doctrine\DBAL\DriverManager;
use Doctrine\Persistence\ManagerRegistry;
use Doctrine\Persistence\ObjectManager;
use Doctrine\Persistence\ObjectRepository;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;

$root = sys_get_temp_dir().'/yenda-operational-contract-'.bin2hex(random_bytes(6));
$jobRoot = $root.'/jobs';
$heartbeatRoot = $root.'/status';
$incidentRoot = $root.'/incidents';
$assuranceRoot = $root.'/assurance';
$mediaRoot = $root.'/media';
mkdir($jobRoot, 0700, true);
mkdir($heartbeatRoot, 0700, true);
mkdir($incidentRoot, 0700, true);
mkdir($assuranceRoot, 0700, true);
mkdir($mediaRoot, 0700, true);

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY)');
$connection->executeStatement('CREATE TABLE ylrole (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, project_id INTEGER NOT NULL, type TEXT NOT NULL)');
$connection->executeStatement('CREATE TABLE yluser (id INTEGER PRIMARY KEY)');
$connection->insert('ylproject', ['id' => 7]);
$connection->insert('ylrole', ['id' => 1, 'user_id' => 11, 'project_id' => 7, 'type' => '2']);
$connection->insert('ylrole', ['id' => 2, 'user_id' => 12, 'project_id' => 7, 'type' => '1']);
$connection->insert('ylrole', ['id' => 3, 'user_id' => 13, 'project_id' => 8, 'type' => '2']);
$connection->insert('yluser', ['id' => 11]);

$registry = new class($connection) implements ManagerRegistry {
    public function __construct(private readonly object $connection)
    {
    }

    public function getDefaultConnectionName(): string { return 'default'; }
    public function getConnection(?string $name = null): object { return $this->connection; }
    public function getConnections(): array { return ['default' => $this->connection]; }
    public function getConnectionNames(): array { return ['default' => 'default']; }
    public function getDefaultManagerName(): string { return 'default'; }
    public function getManager(?string $name = null): ObjectManager { throw new RuntimeException('Not used.'); }
    public function getManagers(): array { return []; }
    public function resetManager(?string $name = null): ObjectManager { throw new RuntimeException('Not used.'); }
    public function getManagerNames(): array { return []; }
    public function getRepository(string $persistentObject, ?string $persistentManagerName = null): ObjectRepository { throw new RuntimeException('Not used.'); }
    public function getManagerForClass(string $class): ?ObjectManager { return null; }
};

new YendaStorageManager($mediaRoot);
$store = new LegacyExportJobStore($jobRoot);
$heartbeatStore = new OperationalHeartbeatStore($heartbeatRoot);
$incidentStore = new OperationalIncidentStore($incidentRoot);
$assuranceStore = new OperationalAssuranceEvidenceStore($assuranceRoot, 'restic-production', '', '');
$now = new DateTimeImmutable('2026-07-29T12:00:00+00:00');
$assuranceStore->record('backup', 'success', $now->modify('-1 hour'));
$incidentStore->record('application', 'error', 'request', null, 500, null, $now->modify('-1 hour'));
$incidentStore->record('exportPublication', 'error', 'background', 7, null, null, $now->modify('-2 hours'));
$jobId = str_repeat('a', 32);
$state = [
    'id' => $jobId,
    'projectId' => 7,
    'ownerUserId' => 91,
    'status' => 'failed',
    'updatedAt' => $now->modify('-4 minutes')->format(DATE_ATOM),
    'expiresAt' => $now->modify('+1 day')->format(DATE_ATOM),
    'filename' => 'secret-research-export.zip',
    'message' => 'secret failure detail',
];
$store->create($jobId, $state, [], []);
$statePath = $jobRoot.'/'.$jobId.'/state.json';
$stateBefore = file_get_contents($statePath);
$incidentBefore = array_map('hash_file', array_fill(0, count(glob($incidentRoot.'/*.json') ?: []), 'sha256'), glob($incidentRoot.'/*.json') ?: []);

$writeHeartbeat = static function (string $component, string $state, DateTimeImmutable $observedAt) use ($heartbeatRoot): void {
    file_put_contents(
        $heartbeatRoot.'/'.$component.'.json',
        json_encode([
            'component' => $component,
            'state' => $state,
            'observedAt' => $observedAt->format(DATE_ATOM),
            'metrics' => [],
        ], JSON_THROW_ON_ERROR),
    );
};
$writeHeartbeat('notification-server', 'running', $now->modify('-5 seconds'));

$assuranceBefore = hash_file('sha256', $assuranceRoot.'/backup.json');
$service = new OperationalStatusService($registry, $store, $heartbeatStore, $root.'/development', 'test', $incidentStore, $assuranceStore);
$system = $service->getSystemStatus($now);
$project = $service->getProjectStatus(7, $now);
$writeHeartbeat('notification-server', 'running', $now->modify('-2 minutes'));
$stale = $service->getSystemStatus($now);
$stateAfter = file_get_contents($statePath);
$incidentAfter = array_map('hash_file', array_fill(0, count(glob($incidentRoot.'/*.json') ?: []), 'sha256'), glob($incidentRoot.'/*.json') ?: []);
$assuranceAfter = hash_file('sha256', $assuranceRoot.'/backup.json');

$findCheck = static function (array $status, string $id): ?array {
    foreach ($status['checks'] ?? [] as $check) {
        if (($check['id'] ?? null) === $id) {
            return $check;
        }
    }
    return null;
};

$reflectedClass = new ReflectionClass(OperationalStatusController::class);
$systemMethod = $reflectedClass->getMethod('systemStatus');
$projectMethod = $reflectedClass->getMethod('projectStatus');
$encoded = json_encode([$system, $project], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);

$httpKernel = new class implements HttpKernelInterface {
    public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
    {
        return new Response();
    }
};
$userAuthorization = new LegacyUserAuthorizationListener(new LegacyUserAccessChecker($connection));
$authorize = static function (
    object $listener,
    string $method,
    ?int $userId,
    ?int $projectId,
    string $username = 'contract-user',
) use ($httpKernel): ?int {
    $request = Request::create('/api/legacy/operations/status', 'GET');
    $request->attributes->set('_controller', OperationalStatusController::class.'::'.$method);
    $request->attributes->set('yenda.username', $username);
    if ($userId !== null) {
        $request->attributes->set('yenda.userID', $userId);
    }
    if ($projectId !== null) {
        $request->attributes->set('projectID', $projectId);
    }
    $event = new RequestEvent($httpKernel, $request, HttpKernelInterface::MAIN_REQUEST);
    $listener->onKernelRequest($event);

    return $event->getResponse()?->getStatusCode();
};

echo json_encode([
    'schemaVersion' => $system['schemaVersion'] ?? null,
    'systemScope' => $system['scope'] ?? null,
    'projectScope' => $project['scope'] ?? null,
    'systemCheckIds' => array_column($system['checks'] ?? [], 'id'),
    'projectCheckIds' => array_column($project['checks'] ?? [], 'id'),
    'queueState' => $findCheck($system, 'exportQueue')['state'] ?? null,
    'projectQueueState' => $findCheck($project, 'exportQueue')['state'] ?? null,
    'freshNotificationState' => $findCheck($system, 'notifications')['state'] ?? null,
    'staleNotificationState' => $findCheck($stale, 'notifications')['state'] ?? null,
    'missingWorkerState' => $findCheck($system, 'exportWorker')['state'] ?? null,
    'incidentState' => $findCheck($system, 'recentIncidents')['state'] ?? null,
    'backupEvidenceState' => $findCheck($system, 'backupEvidence')['state'] ?? null,
    'restoreEvidenceConfigured' => $findCheck($system, 'restoreDrillEvidence')['configured'] ?? null,
    'projectOmitsAssurance' => $findCheck($project, 'backupEvidence') === null,
    'systemIncidentTotal' => $system['incidentLog']['total'] ?? null,
    'projectIncidentTotal' => $project['incidentLog']['total'] ?? null,
    'systemIncludesProjectId' => (bool) array_filter(
        $system['incidentLog']['items'] ?? [],
        static fn (array $item): bool => ($item['projectId'] ?? null) === 7,
    ),
    'projectOmitsProjectId' => !array_filter(
        $project['incidentLog']['items'] ?? [],
        static fn (array $item): bool => array_key_exists('projectId', $item),
    ),
    'extensions' => $system['extensions'] ?? [],
    'readOnly' => $stateBefore === $stateAfter && $incidentBefore === $incidentAfter && $assuranceBefore === $assuranceAfter,
    'redacted' => !str_contains($encoded, $root)
        && !str_contains($encoded, $jobId)
        && !str_contains($encoded, 'secret-research-export')
        && !str_contains($encoded, 'secret failure detail')
        && !str_contains($encoded, 'ownerUserId')
        && !str_contains($encoded, 'statusCode'),
    'securityAttributes' => [
        'securedClass' => $reflectedClass->getAttributes(Secured::class) !== [],
        'sysopSystem' => $systemMethod->getAttributes(SysopRequired::class) !== [],
        'sysopProject' => $projectMethod->getAttributes(SysopRequired::class) !== [],
    ],
    'roleScope' => [
        'systemSysop' => $authorize($userAuthorization, 'systemStatus', null, null, 'sysop'),
        'systemAdmin' => $authorize($userAuthorization, 'systemStatus', 11, null),
        'projectAdmin' => $authorize($userAuthorization, 'projectStatus', 11, 7),
        'projectUser' => $authorize($userAuthorization, 'projectStatus', 12, 7),
        'foreignAdmin' => $authorize($userAuthorization, 'projectStatus', 13, 7),
        'projectSysop' => $authorize($userAuthorization, 'projectStatus', null, 7, 'SYSOP'),
    ],
], JSON_THROW_ON_ERROR);

$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (array_diff(scandir($directory) ?: [], ['.', '..']) as $entry) {
        $path = $directory.'/'.$entry;
        is_dir($path) ? $remove($path) : unlink($path);
    }
    rmdir($directory);
};
$remove($root);
