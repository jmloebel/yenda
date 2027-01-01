<?php

declare(strict_types=1);

namespace App\Service;

use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Creates and runs one background immutable Revision preview build. */
final class PublicationPreviewJobManager
{
    private const TERMINAL = ['ready', 'failed', 'cancelled'];

    public function __construct(
        private readonly PublicationPreviewJobStore $store,
        private readonly PublicationRevisionMaterializer $materializer,
        private readonly LoggerInterface $logger,
        #[Autowire('%kernel.project_dir%')] private readonly string $projectDirectory,
        #[Autowire('%kernel.environment%')] private readonly string $environment,
        #[Autowire('%env(string:YENDA_BACKGROUND_WORKER_MODE)%')]
        private readonly string $backgroundWorkerMode = 'detached',
        private readonly ?NativeBackgroundWorker $nativeWorker = null,
    ) {}

    public function create(int $projectId, string $publicationUuid, int $draftVersion, int $ownerUserId): array
    {
        if ($projectId < 1 || $draftVersion < 1 || $ownerUserId < 1) {
            throw PublicationRevisionException::conflict('publication_preview_build_in_progress');
        }
        $jobId = bin2hex(random_bytes(16));
        $this->recoverDetached($this->store->findActive($publicationUuid));
        $now = $this->now();
        $state = $this->store->createIfNoActive($jobId, $publicationUuid, [
            'id' => $jobId, 'projectId' => $projectId, 'publicationUuid' => $publicationUuid,
            'draftVersion' => $draftVersion, 'ownerUserId' => $ownerUserId,
            'status' => 'queued', 'phase' => 'queued', 'progress' => 0,
            'completedItems' => 0, 'totalItems' => null, 'cancelRequested' => false,
            'revisionUuid' => null, 'revisionDigest' => null, 'failureReason' => null,
            'performance' => null, 'createdAt' => $now, 'updatedAt' => $now, 'completedAt' => null,
        ]);
		if ($state === null) {
			throw PublicationRevisionException::conflict('publication_preview_build_in_progress');
		}
        if (!$this->launch($jobId)) {
            $this->store->update($jobId, null, function (array $current): array {
                if (($current['status'] ?? null) !== 'queued') { return $current; }
                $current['status'] = 'failed'; $current['phase'] = 'failed';
                $current['failureReason'] = 'publication_preview_worker_unavailable';
                $current['updatedAt'] = $current['completedAt'] = $this->now();
                return $current;
            });
            throw PublicationRevisionException::workerUnavailable();
        }
        return $this->present($state);
    }

    public function get(string $jobId, int $ownerUserId, ?string $publicationUuid = null): ?array
    {
        $state = $this->scopedState($jobId, $ownerUserId, $publicationUuid);
        $state = $this->recoverDetached($state);
        return $state === null ? null : $this->present($state);
    }

	public function active(string $publicationUuid, int $ownerUserId): ?array
	{
		$state = $this->store->findActive($publicationUuid, $ownerUserId);
		$state = $this->recoverDetached($state);
		return $state === null ? null : $this->present($state);
	}

    public function cancel(string $jobId, int $ownerUserId, ?string $publicationUuid = null): ?array
    {
        // Publication ownership is immutable; check it before any state mutation.
        if ($this->scopedState($jobId, $ownerUserId, $publicationUuid) === null) { return null; }
        $state = $this->store->update($jobId, $ownerUserId, function (array $current): array {
            if (in_array($current['status'] ?? null, self::TERMINAL, true)) { return $current; }
            $current['cancelRequested'] = true;
            $current['updatedAt'] = $this->now();
            if (($current['status'] ?? null) === 'queued') {
                $current['status'] = 'cancelled'; $current['phase'] = 'cancelled';
                $current['completedAt'] = $current['updatedAt'];
            } else {
                $current['phase'] = 'cancelling';
            }
            return $current;
        });
        return $state === null ? null : $this->present($state);
    }

    public function run(string $jobId, ?string $startupToken = null): bool
    {
        if ($this->store->read($jobId) === null) { return false; }
        return $this->worker()->run($this->store->jobDirectory($jobId), fn (): bool => $this->runLocked($jobId), $startupToken) === true;
    }

    private function runLocked(string $jobId): bool
    {
        $claimed = false;
        $initial = $this->store->update($jobId, null, function (array $state) use (&$claimed): array {
            if (($state['status'] ?? null) === 'cancelled') { return $state; }
            if (($state['status'] ?? null) !== 'queued') { return $state; }
            $claimed = true;
            $state['status'] = 'running'; $state['phase'] = 'preparing'; $state['progress'] = 1; $state['updatedAt'] = $this->now();
            return $state;
        });
        if (!$claimed) { return ($initial['status'] ?? null) === 'cancelled'; }
        try {
            // Native retries have the same integrity/expired-lease reconciliation as queue startup.
            // Reconciliation never resumes an incomplete immutable build with a new lease token.
            $this->materializer->reconcile(100);
            $result = $this->materializer->materialize(
                (int) $initial['projectId'], (string) $initial['publicationUuid'], (int) $initial['draftVersion'], (int) $initial['ownerUserId'], null,
                function (string $phase, int $completed, int $total, array $context) use ($jobId): void {
                    $state = $this->store->update($jobId, null, function (array $state) use ($phase, $completed, $total, $context): array {
                        if (($state['cancelRequested'] ?? false) === true) { throw new PublicationPreviewCancelledException('cancelled'); }
                        $state['status'] = 'running'; $state['phase'] = $phase;
                        $state['completedItems'] = max(0, $completed); $state['totalItems'] = max(1, $total);
                        $state['progress'] = $this->progress($phase, $completed, $total);
                        if (is_string($context['revisionUuid'] ?? null)) { $state['revisionUuid'] = $context['revisionUuid']; }
                        $state['updatedAt'] = $this->now();
                        return $state;
                    });
                    if ($state === null) { throw new PublicationPreviewCancelledException('job unavailable'); }
                },
            );
            $this->store->update($jobId, null, function (array $state) use ($result): array {
                $state['status'] = 'ready'; $state['phase'] = 'ready'; $state['progress'] = 100;
                $state['cancelRequested'] = false;
                $state['revisionUuid'] = (string) $result['revision']['revisionUuid'];
                $state['revisionDigest'] = (string) $result['integrity']['revisionDigest'];
                $performance = (array) $result['performance'];
                $mediaBytes = (int) ($performance['mediaBytes'] ?? 0);
                $performance['mediaGiB'] = round($mediaBytes / 1073741824, 6);
                $performance['sourceReadBytes'] = $mediaBytes * 8;
                $state['performance'] = $performance;
                $state['updatedAt'] = $state['completedAt'] = $this->now();
                return $state;
            });
            return true;
        } catch (PublicationPreviewCancelledException) {
            $this->terminal($jobId, 'cancelled', null);
            return true;
        } catch (PublicationRevisionException $exception) {
            $this->terminal($jobId, 'failed', $exception->reasonCode, $exception->revisionUuid);
            return false;
        } catch (\Throwable $exception) {
            $this->logger->error('Publication preview worker failed.', ['reason' => 'publication_preview_worker_failed']);
            $this->terminal($jobId, 'failed', 'publication_preview_build_failed');
            return false;
        }
    }

    private function launch(string $jobId): bool
    {
        if ($this->backgroundWorkerMode === 'queue') { return true; }
        return $this->backgroundWorkerMode === 'detached'
            && $this->worker()->launch('app:publication-preview-worker', $jobId, $this->store->jobDirectory($jobId));
    }

    private function worker(): NativeBackgroundWorker
    {
        return $this->nativeWorker ?? new NativeBackgroundWorker($this->projectDirectory, $this->environment);
    }

    private function scopedState(string $jobId, int $ownerUserId, ?string $publicationUuid): ?array
    {
        $state = $this->store->read($jobId, $ownerUserId);
        if ($state !== null && $publicationUuid !== null && !hash_equals($publicationUuid, (string) ($state['publicationUuid'] ?? ''))) { return null; }
        return $state;
    }

    public function recoverInterrupted(string $jobId, string $observedAt): bool
    {
        return $this->worker()->whileIdle($this->store->jobDirectory($jobId),
            fn (): bool => $this->store->failInterrupted($jobId, $observedAt)) === true;
    }

    private function recoverDetached(?array $state): ?array
    {
        if ($state === null || $this->backgroundWorkerMode !== 'detached'
            || !in_array($state['status'] ?? null, ['queued', 'running'], true)) { return $state; }
        $directory = $this->store->jobDirectory((string) $state['id']);
        $queued = ($state['status'] ?? null) === 'queued';
        // Old, never-started queues can be released safely. An old running job without
        // this release's lifetime lock has unknown liveness and is not guessed dead.
        if ($queued ? time() - (strtotime($state['createdAt'] ?? '') ?: time()) < 60 : !is_file($directory.'/worker.lock')) { return $state; }
        return $this->worker()->whileIdle($directory, fn (): ?array => $this->store->update((string) $state['id'], null, function (array $current) use ($state, $queued): array {
            if (($current['status'] ?? null) !== $state['status']) { return $current; }
            $current['status'] = $current['phase'] = ($current['cancelRequested'] ?? false) ? 'cancelled' : 'failed';
            $current['failureReason'] = $current['status'] === 'cancelled' ? null : ($queued ? 'publication_preview_worker_unavailable' : 'publication_preview_worker_interrupted');
            $current['updatedAt'] = $current['completedAt'] = $this->now();
            return $current;
        })) ?? $state;
    }

    private function terminal(string $jobId, string $status, ?string $reason, ?string $revisionUuid = null): void
    {
        $this->store->update($jobId, null, function (array $state) use ($status, $reason, $revisionUuid): array {
            $state['status'] = $status; $state['phase'] = $status; $state['failureReason'] = $reason;
            if ($revisionUuid !== null) { $state['revisionUuid'] = $revisionUuid; }
            $state['updatedAt'] = $state['completedAt'] = $this->now();
            return $state;
        });
    }

    private function progress(string $phase, int $completed, int $total): int
    {
        $fraction = $total > 0 ? max(0.0, min(1.0, $completed / $total)) : 0.0;
        [$start, $span] = match ($phase) {
            'source' => [2, 8], 'media-check' => [10, 18], 'representation' => [28, 22],
            'media-copy' => [50, 30], 'source-verification' => [80, 18], 'ready' => [100, 0],
            default => [1, 0],
        };
        return min(100, (int) round($start + $span * $fraction));
    }

    private function present(array $state): array
    {
        unset($state['ownerUserId']);
        $state['cancellable'] = in_array($state['status'] ?? null, ['queued', 'running'], true) && !($state['cancelRequested'] ?? false);
        unset($state['cancelRequested']);
        return $state;
    }

    private function now(): string { return (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format(DATE_ATOM); }
}
