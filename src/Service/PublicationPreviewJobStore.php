<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Private, release-independent state for cancellable Publication preview builds. */
final class PublicationPreviewJobStore
{
    private const ID_PATTERN = '/\A[0-9a-f]{32}\z/D';

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/publication-preview-jobs')]
        private readonly string $rootDirectory,
    ) {}

    public function create(string $jobId, array $state): array
    {
        $this->assertId($jobId);
        $this->ensureRoot();
        $directory = $this->directory($jobId);
        if (file_exists($directory) || !@mkdir($directory, 0700)) {
            throw new \RuntimeException('Could not create Publication preview job.');
        }
        @chmod($directory, 0700);
        if (@touch($directory.'/job.lock') === false) {
            throw new \RuntimeException('Could not initialize Publication preview job.');
        }
        $this->write($directory, $state);
        return $state;
    }

	/** Atomically create at most one queued/running job for a Publication. */
	public function createIfNoActive(string $jobId, string $publicationUuid, array $state): ?array
	{
		$this->assertId($jobId);
		$this->ensureRoot();
		$lockPath = rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR
			.'publication-'.hash('sha256', $publicationUuid).'.lock';
		$lock = @fopen($lockPath, 'c+');
		if (!is_resource($lock)) {
			throw new \RuntimeException('Could not lock Publication preview jobs.');
		}
		@chmod($lockPath, 0600);
		try {
			if (!flock($lock, LOCK_EX)) {
				throw new \RuntimeException('Could not lock Publication preview jobs.');
			}
			if ($this->findActive($publicationUuid) !== null) {
				return null;
			}
			return $this->create($jobId, $state);
		} finally {
			flock($lock, LOCK_UN);
			fclose($lock);
		}
	}

    public function read(string $jobId, ?int $ownerUserId = null): ?array
    {
        if (!$this->validId($jobId)) { return null; }
        $state = $this->readPath($this->directory($jobId));
        if ($state === null || ($ownerUserId !== null && (int) ($state['ownerUserId'] ?? 0) !== $ownerUserId)) { return null; }
        return $state;
    }

    public function update(string $jobId, ?int $ownerUserId, callable $mutator): ?array
    {
        if (!$this->validId($jobId)) { return null; }
        $directory = $this->directory($jobId);
        $lock = @fopen($directory.'/job.lock', 'c+');
        if (!is_resource($lock)) { return null; }
        try {
            if (!flock($lock, LOCK_EX)) { return null; }
            $state = $this->readPath($directory);
            if ($state === null || ($ownerUserId !== null && (int) ($state['ownerUserId'] ?? 0) !== $ownerUserId)) { return null; }
            $updated = $mutator($state);
            if (!is_array($updated)) { $updated = $state; }
            $this->write($directory, $updated);
            return $updated;
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

	public function findActive(string $publicationUuid, ?int $ownerUserId = null): ?array
	{
		if (!is_dir($this->rootDirectory)) { return null; }
		$found = null;
        foreach (glob($this->rootDirectory.'/*', GLOB_ONLYDIR) ?: [] as $directory) {
            $state = $this->readPath($directory);
            if (is_array($state)
                && hash_equals((string) ($state['publicationUuid'] ?? ''), $publicationUuid)
				&& ($ownerUserId === null || (int) ($state['ownerUserId'] ?? 0) === $ownerUserId)
                && in_array($state['status'] ?? null, ['queued', 'running'], true)) {
				if ($found === null || strcmp((string) ($state['createdAt'] ?? ''), (string) ($found['createdAt'] ?? '')) > 0) { $found = $state; }
            }
        }
		return $found;
	}

    /** @return list<string> */
    public function runnableIds(int $limit = 100): array
    {
        return $this->idsByStatus(['queued'], $limit);
    }

    /** @return list<string> */
    public function interruptedIds(int $limit = 100): array
    {
        return $this->idsByStatus(['running'], $limit);
    }

    /**
     * A preview materialization cannot be resumed without its database lease
     * token. Reconciliation validates any completed immutable candidate; the
     * queue record itself is then terminal so it never blocks a deliberate
     * retry forever.
     */
    public function failInterrupted(string $jobId, string $observedAt): bool
    {
        $updated = $this->update($jobId, null, static function (array $state) use ($observedAt): array {
            if (($state['status'] ?? null) !== 'running') { return $state; }
            $state['status'] = 'failed';
            $state['phase'] = 'failed';
            $state['failureReason'] = 'publication_preview_worker_interrupted';
            $state['updatedAt'] = $observedAt;
            $state['completedAt'] = $observedAt;
            return $state;
        });

        return is_array($updated) && ($updated['status'] ?? null) === 'failed';
    }

    public function logPath(string $jobId): string { return $this->directory($jobId).'/worker.log'; }
    public function jobDirectory(string $jobId): string { return $this->directory($jobId); }

    private function directory(string $jobId): string
    {
        $this->assertId($jobId);
        return rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.$jobId;
    }

    private function ensureRoot(): void
    {
        if (!is_dir($this->rootDirectory) && !@mkdir($this->rootDirectory, 0700, true) && !is_dir($this->rootDirectory)) {
            throw new \RuntimeException('Publication preview job storage is unavailable.');
        }
        @chmod($this->rootDirectory, 0700);
    }

    /** @param list<string> $statuses @return list<string> */
    private function idsByStatus(array $statuses, int $limit): array
    {
        if ($limit < 1 || $limit > 1000 || !is_dir($this->rootDirectory) || !is_readable($this->rootDirectory)) { return []; }
        $jobs = [];
        foreach (glob($this->rootDirectory.'/*', GLOB_ONLYDIR) ?: [] as $directory) {
            $state = $this->readPath($directory);
            $id = basename($directory);
            if (!is_array($state) || !in_array($state['status'] ?? null, $statuses, true)
                || !$this->validId($id) || ($state['id'] ?? null) !== $id) { continue; }
            $jobs[] = ['id' => $id, 'createdAt' => (string) ($state['createdAt'] ?? '')];
        }
        usort($jobs, static fn (array $left, array $right): int => strcmp($left['createdAt'], $right['createdAt']));
        return array_column(array_slice($jobs, 0, $limit), 'id');
    }

    private function write(string $directory, array $state): void
    {
        $json = json_encode($state, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $temporary = $directory.'/state.json.tmp-'.bin2hex(random_bytes(4));
        if (@file_put_contents($temporary, $json, LOCK_EX) === false || !@chmod($temporary, 0600) || !@rename($temporary, $directory.'/state.json')) {
            @unlink($temporary);
            throw new \RuntimeException('Could not persist Publication preview job state.');
        }
    }

    private function readPath(string $directory): ?array
    {
        $path = $directory.'/state.json';
        if (!is_file($path) || is_link($path)) { return null; }
        $json = @file_get_contents($path);
        if (!is_string($json) || $json === '' || strlen($json) > 65536) { return null; }
        try { $state = json_decode($json, true, 32, JSON_THROW_ON_ERROR); }
        catch (\JsonException) { return null; }
        return is_array($state) && !array_is_list($state) ? $state : null;
    }

    private function validId(string $jobId): bool { return preg_match(self::ID_PATTERN, $jobId) === 1; }
    private function assertId(string $jobId): void { if (!$this->validId($jobId)) { throw new \InvalidArgumentException('Invalid Publication preview job identifier.'); } }
}
