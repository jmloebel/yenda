<?php

declare(strict_types=1);

use App\Service\LegacyExportJobManager;
use App\Service\LegacyExportJobStore;
use App\Service\LegacyLayerThumbnailRenderer;
use App\Service\PublicationPreviewJobStore;
use Doctrine\Persistence\ManagerRegistry;
use Doctrine\Persistence\ObjectManager;
use Doctrine\Persistence\ObjectRepository;
use Psr\Log\NullLogger;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$root = sys_get_temp_dir().'/yenda-docker-jobs-'.bin2hex(random_bytes(6));
$exportRoot = $root.'/exports';
$previewRoot = $root.'/previews';
$logger = new NullLogger();

$registry = new class implements ManagerRegistry {
    public function getDefaultConnectionName(): string { return 'default'; }
    public function getConnection(?string $name = null): object { return new stdClass(); }
    public function getConnections(): array { return []; }
    public function getConnectionNames(): array { return []; }
    public function getDefaultManagerName(): string { return 'default'; }
    public function getManager(?string $name = null): ObjectManager { throw new LogicException('Not used.'); }
    public function getManagers(): array { return []; }
    public function resetManager(?string $name = null): ObjectManager { throw new LogicException('Not used.'); }
    public function getManagerNames(): array { return []; }
    public function getRepository(string $persistentObject, ?string $persistentManagerName = null): ObjectRepository { throw new LogicException('Not used.'); }
    public function getManagerForClass(string $class): ?ObjectManager { return null; }
};

try {
    $exports = new LegacyExportJobStore($exportRoot);
    $early = str_repeat('a', 32);
    $later = str_repeat('b', 32);
    $done = str_repeat('c', 32);
    $exports->create($later, exportState($later, 'queued', '2026-08-24T12:02:00+00:00'), [], []);
    $exports->create($early, exportState($early, 'running', '2026-08-24T12:01:00+00:00'), [], []);
    $exports->create($done, exportState($done, 'complete', '2026-08-24T12:00:00+00:00'), [], []);

    $dispatcher = @fopen($exports->dispatcherLockPath(), 'c+');
    $secondDispatcher = @fopen($exports->dispatcherLockPath(), 'c+');
    $firstOwns = is_resource($dispatcher) && flock($dispatcher, LOCK_EX | LOCK_NB);
    $secondRejected = is_resource($secondDispatcher) && !flock($secondDispatcher, LOCK_EX | LOCK_NB);

    $queueManager = new LegacyExportJobManager(
        $registry, $exports, new LegacyLayerThumbnailRenderer($logger), $logger,
        dirname(__DIR__, 2), 'test', null, 'queue',
    );

    $previews = new PublicationPreviewJobStore($previewRoot);
    $previewRunning = str_repeat('d', 32);
    $previewQueued = str_repeat('e', 32);
    $previews->create($previewRunning, previewState($previewRunning, 'running', '2026-08-24T12:01:00+00:00'));
    $previews->create($previewQueued, previewState($previewQueued, 'queued', '2026-08-24T12:02:00+00:00'));
    $previews->failInterrupted($previewRunning, '2026-08-24T12:03:00+00:00');
    $interrupted = $previews->read($previewRunning);

    $results = [
        'legacy queue discovers queued and resumable running work oldest first' => $exports->runnableIds() === [$early, $later],
        'terminal legacy work is never redispatched' => !in_array($done, $exports->runnableIds(), true),
        'persistent dispatcher lock rejects concurrent queue owners' => $firstOwns && $secondRejected,
        'container queue launch never forks a web child' => $queueManager->launchWorker(str_repeat('f', 32)),
        'invalid queue identifiers still fail closed' => !$queueManager->launchWorker('../not-a-job'),
        'preview queue dispatches only queued work' => $previews->runnableIds() === [$previewQueued],
        'interrupted preview is terminal and retryable instead of stuck' => ($interrupted['status'] ?? null) === 'failed'
            && ($interrupted['failureReason'] ?? null) === 'publication_preview_worker_interrupted'
            && $previews->interruptedIds() === [],
    ];

    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;

    if ($firstOwns) { flock($dispatcher, LOCK_UN); }
    if (is_resource($dispatcher)) { fclose($dispatcher); }
    if (is_resource($secondDispatcher)) { fclose($secondDispatcher); }
} finally {
    removeTree($root);
}

function exportState(string $id, string $status, string $createdAt): array
{
    return ['id' => $id, 'projectId' => 1, 'ownerUserId' => 1, 'status' => $status,
        'createdAt' => $createdAt, 'updatedAt' => $createdAt, 'expiresAt' => '2026-08-25T12:00:00+00:00'];
}

function previewState(string $id, string $status, string $createdAt): array
{
    return ['id' => $id, 'projectId' => 1, 'publicationUuid' => '00000000-0000-4000-8000-000000000001',
        'draftVersion' => 1, 'ownerUserId' => 1, 'status' => $status, 'phase' => $status,
        'cancelRequested' => false, 'createdAt' => $createdAt, 'updatedAt' => $createdAt, 'completedAt' => null];
}

function removeTree(string $root): void
{
    if (!is_dir($root)) { return; }
    $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($iterator as $entry) { $entry->isDir() ? @rmdir($entry->getPathname()) : @unlink($entry->getPathname()); }
    @rmdir($root);
}
