<?php

namespace App\Service;

use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLView;
use App\Repository\YendaStorageManager;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class LegacyExportJobManager
{
    public const TYPE_PUBLICATION = 'publication';
    public const TYPE_PETAL = 'petal';

    private const STATUS_QUEUED = 'queued';
    private const STATUS_RUNNING = 'running';
    private const STATUS_COMPLETE = 'complete';
    private const STATUS_FAILED = 'failed';
    private const STATUS_CANCELLED = 'cancelled';
    private const TERMINAL_STATUSES = [self::STATUS_COMPLETE, self::STATUS_FAILED, self::STATUS_CANCELLED];
    private const PUBLICATION_BATCH_SIZE = 1;
    private const PETAL_BATCH_SIZE = 5;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly LegacyExportJobStore $store,
        private readonly LegacyLayerThumbnailRenderer $layerThumbnailRenderer,
        private readonly LoggerInterface $logger,
        #[Autowire('%kernel.project_dir%')]
        private readonly string $projectDirectory,
        #[Autowire('%kernel.environment%')]
        private readonly string $environment,
        private readonly ?OperationalIncidentStore $operationalIncidentStore = null,
        #[Autowire('%env(string:YENDA_BACKGROUND_WORKER_MODE)%')]
        private readonly string $backgroundWorkerMode = 'detached',
        private readonly ?NativeBackgroundWorker $nativeWorker = null,
    ) {
    }

    public function createPublicationJob(
        YLProject $project,
        int $ownerUserId,
        string $projectData,
        string $settings,
        array $viewIds,
        ?string $assetsDirectory,
    ): array {
        $tasks = [
            'viewIds' => array_values(array_unique(array_map('intval', $viewIds))),
            'assetsDirectory' => is_string($assetsDirectory) && is_dir($assetsDirectory) ? $assetsDirectory : null,
        ];

        return $this->createJob(
            self::TYPE_PUBLICATION,
            $project,
            $ownerUserId,
            'HI-Export-' . $project->getId() . '.zip',
            [
                'projectdata.json' => $projectData,
                'yendapub.settings.json' => $settings,
            ],
            $tasks,
            count($tasks['viewIds'])
        );
    }

    public function createPeTALJob(
        YLProject $project,
        int $ownerUserId,
        string $projectXML,
        array $imageAssets,
    ): array {
        return $this->createJob(
            self::TYPE_PETAL,
            $project,
            $ownerUserId,
            'HI-PeTAL-' . $project->getId() . '.zip',
            ['project.xml' => $projectXML],
            ['images' => array_values($imageAssets)],
            count($imageAssets)
        );
    }

    public function listJobs(int $projectId, int $ownerUserId): array
    {
        return array_map(
            fn (array $state): array => $this->present($state),
            $this->store->list($projectId, $ownerUserId)
        );
    }

    public function getJob(string $jobId, int $ownerUserId): ?array
    {
        $state = $this->store->read($jobId, $ownerUserId);

        return $state === null ? null : $this->present($state);
    }

    public function advance(string $jobId, ?int $ownerUserId = null): ?array
    {
        $state = $this->store->read($jobId, $ownerUserId);
        if ($state === null) { return null; }
        // Browser fallback and native/queue workers share one lifetime lock.
        // Polling never waits behind an expensive archive batch.
        return $this->worker()->run($this->store->jobDirectory($jobId),
            fn (): ?array => $this->advanceLocked($jobId, $ownerUserId)) ?? $this->present($state);
    }

    private function advanceLocked(string $jobId, ?int $ownerUserId = null): ?array
    {
        $state = $this->store->update(
            $jobId,
            $ownerUserId,
            function (array $state): array {
                if (in_array($state['status'] ?? null, self::TERMINAL_STATUSES, true)) {
                    return $state;
                }

                try {
                    $state['status'] = self::STATUS_RUNNING;
                    $state['phase'] = 'preparing';
                    $state['message'] = 'Exportpaket wird vorbereitet...';
                    $state['updatedAt'] = $this->now();

                    if (($state['fixedPrepared'] ?? false) !== true) {
                        $this->prepareArchive($state);
                        $state['fixedPrepared'] = true;
                        $state['processedItems'] = 1;
                    }

                    $tasks = $this->store->readTasks((string) $state['id']);
                    $taskCount = $this->taskCount($state, $tasks);
                    $cursor = max(0, (int) ($state['cursor'] ?? 0));
                    $batchSize = ($state['type'] ?? null) === self::TYPE_PETAL
                        ? self::PETAL_BATCH_SIZE
                        : self::PUBLICATION_BATCH_SIZE;

                    if ($cursor < $taskCount) {
                        $state['phase'] = 'media';
                        $state['message'] = ($state['type'] ?? null) === self::TYPE_PETAL
                            ? 'Originaldateien werden in das PeTAL-Paket übernommen...'
                            : 'Bilder und Ebenenvorschauen werden archiviert...';
                        $cursor = $this->processBatch($state, $tasks, $cursor, $batchSize);
                        $state['cursor'] = $cursor;
                        $state['processedItems'] = 1 + $cursor;
                    }

                    if ($cursor >= $taskCount) {
                        $this->complete($state);
                    } else {
                        $state['progress'] = $this->calculateProgress($state);
                        $state['updatedAt'] = $this->now();
                    }
                } catch (\Throwable $exception) {
                    $this->fail($state, $exception);
                }

                return $state;
            }
        );

        return $state === null ? null : $this->present($state);
    }

    public function cancel(string $jobId, int $ownerUserId): ?array
    {
        $state = $this->store->update(
            $jobId,
            $ownerUserId,
            function (array $state): array {
                if (in_array($state['status'] ?? null, self::TERMINAL_STATUSES, true)) {
                    return $state;
                }

                $state['status'] = self::STATUS_CANCELLED;
                $state['phase'] = 'cancelled';
                $state['message'] = 'Export wurde abgebrochen. Teildateien wurden entfernt.';
                $state['error'] = null;
                $state['updatedAt'] = $this->now();
                $state['completedAt'] = $state['updatedAt'];
                $state['expiresAt'] = (new \DateTimeImmutable('+1 hour'))->format(DATE_ATOM);
                $this->store->removeArtifacts((string) $state['id']);

                return $state;
            }
        );

        return $state === null ? null : $this->present($state);
    }

    public function getDownload(string $jobId, int $ownerUserId): ?array
    {
        $state = $this->store->read($jobId, $ownerUserId);
        if ($state === null) {
            return null;
        }

        $path = $this->store->archivePath($jobId);

        return [
            'job' => $this->present($state),
            'path' => ($state['status'] ?? null) === self::STATUS_COMPLETE && is_file($path) ? $path : null,
        ];
    }

    public function launchWorker(string $jobId): bool
    {
        if (preg_match('/^[0-9a-f]{32}$/', $jobId) !== 1) {
            return false;
        }

        if ($this->backgroundWorkerMode === 'queue') {
            return true;
        }
        $started = $this->backgroundWorkerMode === 'detached'
            && $this->worker()->launch('app:legacy-export-worker', $jobId, $this->store->jobDirectory($jobId));
        if (!$started) {
            $this->store->update($jobId, null, function (array $state): array {
                if (($state['status'] ?? null) !== self::STATUS_QUEUED) { return $state; }
                $this->fail($state, new \RuntimeException('The native export worker could not start. Check the configured PHP CLI and private worker log.'));
                return $state;
            });
        }
        return $started;
    }

    public function runToCompletion(string $jobId, ?string $startupToken = null): bool
    {
        if ($this->store->read($jobId) === null) { return false; }
        return $this->worker()->run($this->store->jobDirectory($jobId),
            fn (): bool => $this->runLocked($jobId), $startupToken) === true;
    }

    private function worker(): NativeBackgroundWorker
    {
        return $this->nativeWorker ?? new NativeBackgroundWorker($this->projectDirectory, $this->environment);
    }

    private function runLocked(string $jobId): bool
    {
        for ($iteration = 0; $iteration < 100000; $iteration++) {
            $job = $this->advanceLocked($jobId);
            if ($job === null) {
                return false;
            }
            if (in_array($job['status'], self::TERMINAL_STATUSES, true)) {
                return $job['status'] === self::STATUS_COMPLETE;
            }
        }

        return false;
    }

    private function createJob(
        string $type,
        YLProject $project,
        int $ownerUserId,
        string $filename,
        array $payloadFiles,
        array $tasks,
        int $taskCount,
    ): array {
        if (!class_exists(\ZipArchive::class)) {
            throw new \RuntimeException('ZIP support is unavailable.');
        }

        $this->store->cleanupExpired();
        $jobId = bin2hex(random_bytes(16));
        $createdAt = new \DateTimeImmutable();
        $state = [
            'id' => $jobId,
            'type' => $type,
            'projectId' => $project->getId(),
            'ownerUserId' => $ownerUserId,
            'filename' => $filename,
            'status' => self::STATUS_QUEUED,
            'phase' => 'queued',
            'message' => 'Exportauftrag wartet auf Verarbeitung.',
            'error' => null,
            'progress' => 0,
            'cursor' => 0,
            'processedItems' => 0,
            'totalItems' => 1 + max(0, $taskCount),
            'fixedPrepared' => false,
            'createdAt' => $createdAt->format(DATE_ATOM),
            'updatedAt' => $createdAt->format(DATE_ATOM),
            'completedAt' => null,
            'expiresAt' => $createdAt->modify('+24 hours')->format(DATE_ATOM),
        ];

        $this->store->create($jobId, $state, $payloadFiles, $tasks);

        return $this->present($state);
    }

    private function prepareArchive(array $state): void
    {
        $jobId = (string) $state['id'];
        $zip = new \ZipArchive();
        if ($zip->open($this->store->archivePath($jobId), \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
            throw new \RuntimeException('Could not initialize export archive.');
        }

        $entryPoint = null;
        try {
            if (($state['type'] ?? null) === self::TYPE_PUBLICATION) {
                $this->addPayloadFile($zip, $jobId, 'projectdata.json');
                $this->addPayloadFile($zip, $jobId, 'yendapub.settings.json');
                // A queued job may predate a security update; use this release's viewer.
                $assetsDirectory = dirname(__DIR__, 2) . '/public/app/previewer';
                $this->addDirectoryToZip($zip, $assetsDirectory);
                $entryPoint = LegacyPublicationEntryPoint::fromFiles(
                    $assetsDirectory.'/offline.html',
                    $this->store->payloadPath($jobId, 'projectdata.json'),
                    $this->store->payloadPath($jobId, 'yendapub.settings.json'),
                );
                if (!$zip->addFile($entryPoint, 'offline.html')) {
                    throw new \RuntimeException('Could not add local publication entry point.');
                }
            } elseif (($state['type'] ?? null) === self::TYPE_PETAL) {
                $this->addPayloadFile($zip, $jobId, 'project.xml');
            } else {
                throw new \RuntimeException('Unsupported export job type.');
            }
        } finally {
            try {
                if (!$zip->close()) {
                    throw new \RuntimeException('Could not finish publication archive preparation.');
                }
            } finally {
                if ($entryPoint !== null) {
                    @unlink($entryPoint);
                }
            }
        }
    }

    private function processBatch(array $state, array $tasks, int $cursor, int $batchSize): int
    {
        $jobId = (string) $state['id'];
        $zip = new \ZipArchive();
        if ($zip->open($this->store->archivePath($jobId), \ZipArchive::CREATE) !== true) {
            throw new \RuntimeException('Could not continue export archive.');
        }

        try {
            $limit = min($this->taskCount($state, $tasks), $cursor + $batchSize);
            while ($cursor < $limit) {
                if (($state['type'] ?? null) === self::TYPE_PUBLICATION) {
                    $this->addPublicationView($zip, (int) ($tasks['viewIds'][$cursor] ?? 0), (int) $state['projectId']);
                } else {
                    $asset = $tasks['images'][$cursor] ?? null;
                    if (is_array($asset)) {
                        $this->addPeTALAsset($zip, $asset, (int) $state['projectId']);
                    }
                }
                $cursor++;
            }
        } finally {
            $zip->close();
            try {
                $this->doctrine->getManager()->clear();
            } catch (\Throwable) {
                // A failed clear must not hide the actual archive result.
            }
        }

        return $cursor;
    }

    private function addPublicationView(\ZipArchive $zip, int $viewId, int $projectId): void
    {
        $view = $this->doctrine->getManager()->find(YLView::class, $viewId);
        if (!$view instanceof YLView || $view->getProject()->getId() !== $projectId) {
            return;
        }

        $viewUuid = $view->getUUID();
        if (!is_string($viewUuid) || $viewUuid === '') {
            return;
        }

        $this->addFileToZip($zip, YendaStorageManager::getHiRes($view), 'img/' . $viewUuid . '.jpg');
        $this->addFileToZip($zip, YendaStorageManager::getPreview($view), 'img/' . $viewUuid . '_prev.jpg');
        $this->addFileToZip($zip, YendaStorageManager::getThumbnail($view), 'img/' . $viewUuid . '_thumb.jpg');

        foreach ($view->getLayers() as $layer) {
            if (!$layer instanceof YLLayer) {
                continue;
            }
            $layerUuid = $layer->getUUID();
            if (!is_string($layerUuid) || $layerUuid === '') {
                continue;
            }
            $thumbnail = $this->layerThumbnailRenderer->render($layer);
            if (is_string($thumbnail) && $zip->addFromString('img/' . $layerUuid . '_thumb.jpg', $thumbnail) === false) {
                throw new \RuntimeException('Could not add layer preview to publication export.');
            }
        }
    }

    private function addPeTALAsset(\ZipArchive $zip, array $asset, int $projectId): void
    {
        $viewId = is_numeric($asset['baseID'] ?? null) ? (int) $asset['baseID'] : 0;
        $path = is_string($asset['path'] ?? null) ? $asset['path'] : '';
        $view = $this->doctrine->getManager()->find(YLView::class, $viewId);
        if (!$view instanceof YLView || $view->getProject()->getId() !== $projectId || !str_starts_with($path, 'img/')) {
            return;
        }

        $sourcePath = YendaStorageManager::getOriginal($view);
        if (!is_file($sourcePath)) {
            throw new \RuntimeException('Missing original media file for exported view ' . $viewId . '.');
        }
        if ($zip->addFile($sourcePath, $path) === false) {
            throw new \RuntimeException('Could not add original media file to PeTAL export.');
        }
    }

    private function addPayloadFile(\ZipArchive $zip, string $jobId, string $filename): void
    {
        $path = $this->store->payloadPath($jobId, $filename);
        if (!is_file($path) || $zip->addFile($path, $filename) === false) {
            throw new \RuntimeException('Could not add export payload file.');
        }
    }

    private function addDirectoryToZip(\ZipArchive $zip, string $directory): void
    {
        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($directory, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::SELF_FIRST
        );
        $directoryLength = strlen(rtrim($directory, DIRECTORY_SEPARATOR)) + 1;

        foreach ($iterator as $fileInfo) {
            $relativePath = substr($fileInfo->getPathname(), $directoryLength);
            if (!is_string($relativePath) || $relativePath === '') {
                continue;
            }
            $zipPath = str_replace(DIRECTORY_SEPARATOR, '/', $relativePath);
            if ($fileInfo->isDir()) {
                $zip->addEmptyDir(rtrim($zipPath, '/'));
            } elseif ($zip->addFile($fileInfo->getPathname(), $zipPath) === false) {
                throw new \RuntimeException('Could not add publication asset.');
            }
        }
        if (!$zip->addFile($directory . '/offline.html', 'index.html')) {
            throw new \RuntimeException('Could not add publication entry point.');
        }
    }

    private function addFileToZip(\ZipArchive $zip, string $sourcePath, string $zipPath): void
    {
        if (is_file($sourcePath) && $zip->addFile($sourcePath, $zipPath) === false) {
            throw new \RuntimeException('Could not add publication media file.');
        }
    }

    private function complete(array &$state): void
    {
        $archivePath = $this->store->archivePath((string) $state['id']);
        clearstatcache(true, $archivePath);
        if (!is_file($archivePath) || filesize($archivePath) === false || filesize($archivePath) <= 0) {
            throw new \RuntimeException('Export archive is empty.');
        }

        $state['status'] = self::STATUS_COMPLETE;
        $state['phase'] = 'ready';
        $state['message'] = 'Exportpaket ist fertig und kann heruntergeladen werden.';
        $state['progress'] = 100;
        $state['processedItems'] = $state['totalItems'];
        $state['updatedAt'] = $this->now();
        $state['completedAt'] = $state['updatedAt'];
        $state['expiresAt'] = (new \DateTimeImmutable('+24 hours'))->format(DATE_ATOM);

        foreach (['projectdata.json', 'yendapub.settings.json', 'project.xml', 'tasks.json'] as $filename) {
            $path = $this->store->jobDirectory((string) $state['id']) . DIRECTORY_SEPARATOR . $filename;
            if (is_file($path)) {
                @unlink($path);
            }
        }
    }

    private function fail(array &$state, \Throwable $exception): void
    {
        $correlationId = null;
        if ($this->operationalIncidentStore !== null) {
            try {
                $correlationId = $this->operationalIncidentStore->record(
                    category: ($state['type'] ?? null) === self::TYPE_PETAL ? 'exportPetal' : 'exportPublication',
                    severity: 'error',
                    source: 'background',
                    projectId: ($state['projectId'] ?? 0) > 0 ? (int) $state['projectId'] : null,
                );
            } catch (\Throwable) {
                // Operational evidence must never alter the export failure path.
            }
        }
        $state['status'] = self::STATUS_FAILED;
        $state['phase'] = 'failed';
        $state['message'] = 'Export konnte nicht abgeschlossen werden.';
        $state['error'] = 'Der Server konnte das Exportpaket nicht erstellen. Bitte starten Sie den Auftrag erneut.';
        $state['correlationId'] = $correlationId;
        $state['updatedAt'] = $this->now();
        $state['completedAt'] = $state['updatedAt'];
        $state['expiresAt'] = (new \DateTimeImmutable('+1 hour'))->format(DATE_ATOM);
        $this->store->removeArtifacts((string) $state['id']);
        $this->logger->error('Asynchronous legacy export job failed.', [
            'exception' => $exception,
            'jobId' => $state['id'] ?? null,
            'projectId' => $state['projectId'] ?? null,
            'type' => $state['type'] ?? null,
            'correlationId' => $correlationId,
        ]);
    }

    private function taskCount(array $state, array $tasks): int
    {
        return ($state['type'] ?? null) === self::TYPE_PETAL
            ? count(is_array($tasks['images'] ?? null) ? $tasks['images'] : [])
            : count(is_array($tasks['viewIds'] ?? null) ? $tasks['viewIds'] : []);
    }

    private function calculateProgress(array $state): int
    {
        $total = max(1, (int) ($state['totalItems'] ?? 1));
        $processed = max(0, min($total, (int) ($state['processedItems'] ?? 0)));

        return min(99, (int) round(($processed / $total) * 100));
    }

    private function present(array $state): array
    {
        $status = (string) ($state['status'] ?? self::STATUS_FAILED);
        $type = (string) ($state['type'] ?? '');

        return [
            'id' => (string) ($state['id'] ?? ''),
            'type' => $type,
            'typeLabel' => $type === self::TYPE_PETAL ? 'PeTAL-3.0-Paket' : 'Publikation / Backup',
            'projectId' => (int) ($state['projectId'] ?? 0),
            'filename' => (string) ($state['filename'] ?? 'export.zip'),
            'status' => $status,
            'phase' => (string) ($state['phase'] ?? ''),
            'message' => (string) ($state['message'] ?? ''),
            'error' => is_string($state['error'] ?? null) ? $state['error'] : null,
            'correlationId' => OperationalIncidentStore::isCorrelationId($state['correlationId'] ?? null)
                ? $state['correlationId']
                : null,
            'progress' => max(0, min(100, (int) ($state['progress'] ?? 0))),
            'processedItems' => max(0, (int) ($state['processedItems'] ?? 0)),
            'totalItems' => max(1, (int) ($state['totalItems'] ?? 1)),
            'createdAt' => $state['createdAt'] ?? null,
            'updatedAt' => $state['updatedAt'] ?? null,
            'completedAt' => $state['completedAt'] ?? null,
            'expiresAt' => $state['expiresAt'] ?? null,
            'canCancel' => in_array($status, [self::STATUS_QUEUED, self::STATUS_RUNNING], true),
            'canDownload' => $status === self::STATUS_COMPLETE,
        ];
    }

    private function now(): string
    {
        return (new \DateTimeImmutable())->format(DATE_ATOM);
    }
}
