<?php

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class LegacyExportJobStore
{
    private const JOB_ID_PATTERN = '/^[0-9a-f]{32}$/';

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/legacy-export-jobs')]
        private readonly string $rootDirectory,
    ) {
    }

    public function create(string $jobId, array $state, array $payloadFiles, array $tasks): array
    {
        $this->assertJobId($jobId);
        $this->ensureDirectory($this->rootDirectory);

        $jobDirectory = $this->jobDirectory($jobId);
        if (file_exists($jobDirectory) || !mkdir($jobDirectory, 0700, true)) {
            throw new \RuntimeException('Could not create export job directory.');
        }

        try {
            foreach ($payloadFiles as $filename => $contents) {
                $this->assertPayloadFilename($filename);
                if (!is_string($contents) || file_put_contents($jobDirectory . DIRECTORY_SEPARATOR . $filename, $contents, LOCK_EX) === false) {
                    throw new \RuntimeException('Could not persist export job payload.');
                }
            }

            $this->writeJson($jobDirectory . DIRECTORY_SEPARATOR . 'tasks.json', $tasks);
            $this->writeState($jobDirectory, $state);
            touch($jobDirectory . DIRECTORY_SEPARATOR . 'job.lock');
        } catch (\Throwable $exception) {
            $this->removeDirectory($jobDirectory);
            throw $exception;
        }

        return $state;
    }

    public function read(string $jobId, ?int $ownerUserId = null): ?array
    {
        if (!$this->isJobId($jobId)) {
            return null;
        }

        $state = $this->readState($this->jobDirectory($jobId));
        if ($state === null || ($ownerUserId !== null && ($state['ownerUserId'] ?? null) !== $ownerUserId)) {
            return null;
        }

        return $state;
    }

    public function update(string $jobId, ?int $ownerUserId, callable $mutator): ?array
    {
        if (!$this->isJobId($jobId)) {
            return null;
        }

        $jobDirectory = $this->jobDirectory($jobId);
        $lock = @fopen($jobDirectory . DIRECTORY_SEPARATOR . 'job.lock', 'c+');
        if (!is_resource($lock)) {
            return null;
        }

        try {
            if (!flock($lock, LOCK_EX)) {
                return null;
            }

            $state = $this->readState($jobDirectory);
            if ($state === null || ($ownerUserId !== null && ($state['ownerUserId'] ?? null) !== $ownerUserId)) {
                return null;
            }

            $updatedState = $mutator($state, $jobDirectory);
            if (!is_array($updatedState)) {
                $updatedState = $state;
            }

            $this->writeState($jobDirectory, $updatedState);

            return $updatedState;
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    public function list(int $projectId, int $ownerUserId): array
    {
        $this->cleanupExpired();
        if (!is_dir($this->rootDirectory)) {
            return [];
        }

        $jobs = [];
        $directories = glob($this->rootDirectory . DIRECTORY_SEPARATOR . '*', GLOB_ONLYDIR);
        foreach (is_array($directories) ? $directories : [] as $directory) {
            $state = $this->readState($directory);
            if ($state === null
                || ($state['projectId'] ?? null) !== $projectId
                || ($state['ownerUserId'] ?? null) !== $ownerUserId
            ) {
                continue;
            }

            $jobs[] = $state;
        }

        usort($jobs, static fn (array $left, array $right): int => strcmp(
            (string) ($right['createdAt'] ?? ''),
            (string) ($left['createdAt'] ?? '')
        ));

        return $jobs;
    }

    /**
     * Return a bounded, oldest-first work list without consuming or mutating it.
     * Per-job locks in LegacyExportJobManager remain the authority when a job is
     * actually advanced, so a stale observation is harmless.
     *
     * @return list<string>
     */
    public function runnableIds(int $limit = 100): array
    {
        if ($limit < 1 || $limit > 1000 || !is_dir($this->rootDirectory) || !is_readable($this->rootDirectory)) {
            return [];
        }

        $jobs = [];
        foreach (glob($this->rootDirectory.DIRECTORY_SEPARATOR.'*', GLOB_ONLYDIR) ?: [] as $directory) {
            $state = $this->readState($directory);
            if (!is_array($state) || !in_array($state['status'] ?? null, ['queued', 'running'], true)) {
                continue;
            }
            $id = basename($directory);
            if (!$this->isJobId($id) || ($state['id'] ?? null) !== $id) {
                continue;
            }
            $jobs[] = ['id' => $id, 'createdAt' => (string) ($state['createdAt'] ?? '')];
        }
        usort($jobs, static fn (array $left, array $right): int => strcmp($left['createdAt'], $right['createdAt']));

        return array_column(array_slice($jobs, 0, $limit), 'id');
    }

    public function dispatcherLockPath(): string
    {
        $this->ensureDirectory($this->rootDirectory);

        return rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.'container-worker.lock';
    }

    public function readTasks(string $jobId): array
    {
        $this->assertJobId($jobId);
        $tasks = $this->readJson($this->jobDirectory($jobId) . DIRECTORY_SEPARATOR . 'tasks.json');

        return is_array($tasks) ? $tasks : [];
    }

    public function jobDirectory(string $jobId): string
    {
        $this->assertJobId($jobId);

        return rtrim($this->rootDirectory, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $jobId;
    }

    public function archivePath(string $jobId): string
    {
        return $this->jobDirectory($jobId) . DIRECTORY_SEPARATOR . 'export.zip';
    }

    public function payloadPath(string $jobId, string $filename): string
    {
        $this->assertPayloadFilename($filename);

        return $this->jobDirectory($jobId) . DIRECTORY_SEPARATOR . $filename;
    }

    public function removeArtifacts(string $jobId): void
    {
        if (!$this->isJobId($jobId)) {
            return;
        }

        foreach (['export.zip', 'projectdata.json', 'yendapub.settings.json', 'project.xml', 'tasks.json'] as $filename) {
            $path = $this->jobDirectory($jobId) . DIRECTORY_SEPARATOR . $filename;
            if (is_file($path)) {
                @unlink($path);
            }
        }
    }

    public function cleanupExpired(?\DateTimeImmutable $now = null): void
    {
        if (!is_dir($this->rootDirectory)) {
            return;
        }

        $timestamp = ($now ?? new \DateTimeImmutable())->getTimestamp();
        $directories = glob($this->rootDirectory . DIRECTORY_SEPARATOR . '*', GLOB_ONLYDIR);
        foreach (is_array($directories) ? $directories : [] as $directory) {
            $state = $this->readState($directory);
            $expiresAt = is_array($state) ? strtotime((string) ($state['expiresAt'] ?? '')) : false;
            if ($expiresAt !== false && $expiresAt <= $timestamp) {
                $this->removeDirectory($directory);
            }
        }
    }

    /**
     * Read-only, redacted queue evidence for the operational dashboard.
     *
     * Unlike list(), this method never runs expiry cleanup and never returns
     * job, user, file or error-message data.
     *
     * @return array{available: bool, counts: array<string, int>, stalled: int, latestUpdatedAt: ?string}
     */
    public function summarize(?int $projectId = null, ?\DateTimeImmutable $now = null): array
    {
        $counts = [
            'queued' => 0,
            'running' => 0,
            'complete' => 0,
            'failed' => 0,
            'cancelled' => 0,
        ];
        $latestTimestamp = null;
        $latestUpdatedAt = null;
        $stalled = 0;
        $timestamp = ($now ?? new \DateTimeImmutable())->getTimestamp();

        if (!is_dir($this->rootDirectory)) {
            $parent = dirname($this->rootDirectory);

            return [
                'available' => is_dir($parent) && is_readable($parent),
                'counts' => $counts,
                'stalled' => 0,
                'latestUpdatedAt' => null,
            ];
        }
        if (!is_readable($this->rootDirectory)) {
            return ['available' => false, 'counts' => $counts, 'stalled' => 0, 'latestUpdatedAt' => null];
        }

        $directories = glob($this->rootDirectory.DIRECTORY_SEPARATOR.'*', GLOB_ONLYDIR);
        foreach (is_array($directories) ? $directories : [] as $directory) {
            $state = $this->readState($directory);
            if ($state === null || ($projectId !== null && (int) ($state['projectId'] ?? 0) !== $projectId)) {
                continue;
            }
            $status = $state['status'] ?? null;
            if (!is_string($status) || !array_key_exists($status, $counts)) {
                continue;
            }
            ++$counts[$status];
            $updatedAt = is_string($state['updatedAt'] ?? null) ? $state['updatedAt'] : null;
            $updatedTimestamp = $updatedAt === null ? false : strtotime($updatedAt);
            if ($updatedTimestamp !== false && ($latestTimestamp === null || $updatedTimestamp > $latestTimestamp)) {
                $latestTimestamp = $updatedTimestamp;
                $latestUpdatedAt = $updatedAt;
            }
            if (in_array($status, ['queued', 'running'], true)
                && ($updatedTimestamp === false || ($timestamp - $updatedTimestamp) > 1800)
            ) {
                ++$stalled;
            }
        }

        return [
            'available' => true,
            'counts' => $counts,
            'stalled' => $stalled,
            'latestUpdatedAt' => $latestUpdatedAt,
        ];
    }

    private function writeState(string $jobDirectory, array $state): void
    {
        $this->writeJson($jobDirectory . DIRECTORY_SEPARATOR . 'state.json', $state);
    }

    private function readState(string $jobDirectory): ?array
    {
        $state = $this->readJson($jobDirectory . DIRECTORY_SEPARATOR . 'state.json');

        return is_array($state) ? $state : null;
    }

    private function writeJson(string $path, array $value): void
    {
        $json = json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $temporaryPath = $path . '.tmp-' . bin2hex(random_bytes(4));
        if (file_put_contents($temporaryPath, $json, LOCK_EX) === false || !rename($temporaryPath, $path)) {
            @unlink($temporaryPath);
            throw new \RuntimeException('Could not persist export job state.');
        }
    }

    private function readJson(string $path): ?array
    {
        if (!is_file($path)) {
            return null;
        }

        $contents = file_get_contents($path);
        if (!is_string($contents) || $contents === '') {
            return null;
        }

        try {
            $decoded = json_decode($contents, true, flags: JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($decoded) ? $decoded : null;
    }

    private function ensureDirectory(string $directory): void
    {
        if (is_dir($directory)) {
            return;
        }
        if (!mkdir($directory, 0700, true) && !is_dir($directory)) {
            throw new \RuntimeException('Could not create export job storage.');
        }
    }

    private function removeDirectory(string $directory): void
    {
        if (!is_dir($directory)) {
            return;
        }

        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($directory, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($iterator as $entry) {
            if ($entry->isDir()) {
                @rmdir($entry->getPathname());
            } else {
                @unlink($entry->getPathname());
            }
        }
        @rmdir($directory);
    }

    private function isJobId(string $jobId): bool
    {
        return preg_match(self::JOB_ID_PATTERN, $jobId) === 1;
    }

    private function assertJobId(string $jobId): void
    {
        if (!$this->isJobId($jobId)) {
            throw new \InvalidArgumentException('Invalid export job identifier.');
        }
    }

    private function assertPayloadFilename(string $filename): void
    {
        if (preg_match('/^[a-zA-Z0-9._-]+$/', $filename) !== 1 || str_contains($filename, '..')) {
            throw new \InvalidArgumentException('Invalid export job payload filename.');
        }
    }
}
