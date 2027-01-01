<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Recoverable state/audit boundary for code and backward-readable schema activation and rollback.
 * Research bytes and DDL execution remain outside this class; it records the
 * exact declared schema-plan identity and outcome only.
 */
final class DockerUpdateLifecycle
{
    private const UPDATE_PATTERN = '/^yenda-update-\d{8}T\d{6}Z-[0-9a-f]{12}$/D';
    private const BACKUP_PATTERN = '/^yenda-backup-\d{8}T\d{6}Z-[0-9a-f]{12}$/D';
    private const IMAGE_PATTERN = '/^[0-9a-f]{64}$/D';

    public function __construct(
        private readonly DockerInstallationStateStore $installation,
        private readonly DockerReleaseContract $release,
        #[Autowire('%kernel.project_dir%/var/installation')]
        private readonly string $directory,
        #[Autowire('%env(string:YENDA_BACKUP_DIR)%')]
        private readonly string $backupDirectory,
    ) {}

    public function hasPendingOperation(): bool
    {
        return is_file($this->journalPath());
    }

    public function pendingOperationID(): ?string
    {
        if (!$this->hasPendingOperation()) { return null; }
        try {
            $record = $this->readJson($this->journalPath());
            $id = (string) ($record['updateId'] ?? '');
            return preg_match(self::UPDATE_PATTERN, $id) === 1 ? $id : null;
        } catch (\Throwable) {
            return null;
        }
    }

    /** @return array<string, mixed> */
    public function prepareUpdate(
        string $updateID,
        string $backupID,
        string $sourceApplicationImage,
        string $sourceDatabaseImage,
        string $targetApplicationImage,
        string $targetDatabaseImage,
    ): array {
        return $this->installation->locked(function () use ($updateID, $backupID, $sourceApplicationImage, $sourceDatabaseImage, $targetApplicationImage, $targetDatabaseImage): array {
            $this->assertUpdateID($updateID);
            foreach ([$sourceApplicationImage, $sourceDatabaseImage, $targetApplicationImage, $targetDatabaseImage] as $image) {
                $this->assertImageID($image);
            }
            if ($sourceApplicationImage === $targetApplicationImage && $sourceDatabaseImage === $targetDatabaseImage) {
                throw new \DomainException('The candidate images are already active; no update was prepared.');
            }
            $this->assertNoOperation();
            if (is_file($this->auditPath($updateID))) {
                throw new \DomainException('The update identifier already has audit history.');
            }
            $state = $this->readyState();
            $sourceVersion = (string) ($state['installedVersion'] ?? '');
            $sourceBuild = (int) ($state['installedBuild'] ?? 0);
            if (!$this->release->accepts($sourceVersion, $sourceBuild)) {
                throw new \DomainException('The installed release is outside the candidate image compatibility range.');
            }
            $target = $this->release->target();
            $automaticSchema = $this->release->automaticSchema();
            $backup = $this->verifiedSafetyBackup($backupID, 'pre-update-safety', $sourceVersion, $sourceBuild);
            $record = [
                'profile' => 'yenda-docker-update-audit-v1',
                'updateId' => $updateID,
                'kind' => 'UPDATE',
                'status' => 'PREPARED',
                'preparedAt' => $this->now(),
                'installationId' => $backup['installationId'],
                'source' => ['version' => $sourceVersion, 'build' => $sourceBuild, 'applicationImage' => 'sha256:'.$sourceApplicationImage, 'databaseImage' => 'sha256:'.$sourceDatabaseImage],
                'target' => ['version' => $target['version'], 'build' => $target['build'], 'applicationImage' => 'sha256:'.$targetApplicationImage, 'databaseImage' => 'sha256:'.$targetDatabaseImage],
                'schema' => ['profile' => (string) $state['schemaProfile'], 'fingerprint' => (string) $state['schemaFingerprint']],
                'safetyBackupId' => $backupID,
                'persistentStructuresChanged' => $automaticSchema['changesPersistentStructures'],
                'automaticSchema' => $automaticSchema,
                'rollbackRule' => 'exact-source-images-while-contract-readable-and-schema-backward-readable',
            ];
            $this->writeJson($this->auditPath($updateID), $record);
            $this->writeJson($this->journalPath(), $record + ['stage' => 'PREPARED']);

            return $record;
        });
    }

    /** @return array<string, mixed> */
    public function commitUpdate(string $updateID): array
    {
        return $this->installation->locked(function () use ($updateID): array {
            $record = $this->journal($updateID, 'UPDATE');
            $state = $this->readyState();
            $source = $this->releaseIdentity($record['source'] ?? null);
            $target = $this->releaseIdentity($record['target'] ?? null);
            $stage = (string) ($record['stage'] ?? '');
            if ($stage === 'PREPARED') {
                $this->assertStateRelease($state, $source);
                $record['stage'] = 'COMMITTING';
                $this->writeJson($this->journalPath(), $record);
                $state['previousVersion'] = $source['version'];
                $state['previousBuild'] = $source['build'];
                $state['installedVersion'] = $target['version'];
                $state['installedBuild'] = $target['build'];
                $state['activeApplicationImage'] = $target['applicationImage'];
                $state['activeDatabaseImage'] = $target['databaseImage'];
                $state['schemaExtensionsProfile'] = (string) $record['automaticSchema']['profile'];
                $state['doctrineMigrationVersion'] = (string) $record['automaticSchema']['doctrineLatest'];
                $state['lastUpdateId'] = $updateID;
                $state['rollbackFloorVersion'] = (string) $this->release->read()['rollbackFloor']['version'];
                $state['rollbackFloorBuild'] = (int) $this->release->read()['rollbackFloor']['build'];
                $this->installation->write($state);
                $record['stage'] = 'STATE_WRITTEN';
                $this->writeJson($this->journalPath(), $record);
            } elseif (!in_array($stage, ['COMMITTING', 'STATE_WRITTEN'], true)) {
                throw new \DomainException('The update journal stage is invalid.');
            }

            return $this->finalizeUpdateRecord($record, $updateID, $target);
        });
    }

    /** @return array<string, mixed> */
    public function recover(string $updateID): array
    {
        return $this->installation->locked(function () use ($updateID): array {
            $record = $this->journal($updateID);
            $state = $this->readyState();
            $source = $this->releaseIdentity($record['source'] ?? null);
            $target = $this->releaseIdentity($record['target'] ?? null);
            if (($record['kind'] ?? null) === 'UPDATE') {
                if ($this->stateMatches($state, $target)) {
                    return $this->finalizeUpdateRecord($record, $updateID, $target);
                }
                if ($this->stateMatches($state, $source)) {
                    return $this->finalizeFailure($record, $updateID, 'INTERRUPTED_BEFORE_ACTIVATION');
                }
            } elseif (($record['kind'] ?? null) === 'ROLLBACK') {
                if ($this->stateMatches($state, $source)) {
                    return $this->finalizeRollbackRecord($record, $updateID, $source);
                }
                if ($this->stateMatches($state, $target)) {
                    return $this->finalizeFailure($record, $updateID, 'ROLLBACK_INTERRUPTED_BEFORE_ACTIVATION', 'COMPLETED');
                }
            }
            throw new \DomainException('The interrupted update cannot be reconciled with the installed release.');
        });
    }

    /** @return array<string, mixed> */
    public function abortUpdate(string $updateID, string $reason): array
    {
        return $this->installation->locked(function () use ($updateID, $reason): array {
            $record = $this->journal($updateID, 'UPDATE');
            $this->assertStateRelease($this->readyState(), $this->releaseIdentity($record['source'] ?? null));
            return $this->finalizeFailure($record, $updateID, $this->reason($reason));
        });
    }

    /** @return array{applicationImage: string, databaseImage: string, sourceVersion: string, sourceBuild: int, targetVersion: string, targetBuild: int} */
    public function rollbackPlan(string $updateID): array
    {
        $this->assertUpdateID($updateID);
        if ($this->hasPendingOperation()) {
            throw new \DomainException('An interrupted update must be recovered before rollback.');
        }
        $record = $this->readJson($this->auditPath($updateID));
        if (($record['profile'] ?? null) !== 'yenda-docker-update-audit-v1'
            || ($record['kind'] ?? null) !== 'UPDATE'
            || ($record['status'] ?? null) !== 'COMPLETED'
            || ($record['automaticSchema'] ?? null) !== $this->release->automaticSchema()
            || !is_bool($record['persistentStructuresChanged'] ?? null)
            || (($record['persistentStructuresChanged'] ?? false) === true
                && ($record['automaticSchema']['backwardReadable'] ?? null) !== true)
        ) {
            throw new \DomainException('The selected update does not permit exact-image rollback.');
        }
        $source = $this->releaseIdentity($record['source'] ?? null);
        $target = $this->releaseIdentity($record['target'] ?? null);
        $this->assertStateRelease($this->readyState(), $target);
        if (!$this->release->accepts($source['version'], $source['build'])) {
            throw new \DomainException('The source release is below the current rollback compatibility floor.');
        }

        return [
            'applicationImage' => substr($source['applicationImage'], 7),
            'databaseImage' => substr($source['databaseImage'], 7),
            'sourceVersion' => $source['version'],
            'sourceBuild' => $source['build'],
            'targetVersion' => $target['version'],
            'targetBuild' => $target['build'],
        ];
    }

    /** @return array<string, mixed> */
    public function prepareRollback(string $updateID, string $backupID): array
    {
        return $this->installation->locked(function () use ($updateID, $backupID): array {
            $plan = $this->rollbackPlan($updateID);
            $record = $this->readJson($this->auditPath($updateID));
            $backup = $this->verifiedSafetyBackup($backupID, 'pre-rollback-safety', $plan['targetVersion'], $plan['targetBuild']);
            $record['kind'] = 'ROLLBACK';
            $record['status'] = 'ROLLBACK_PREPARED';
            $record['rollbackPreparedAt'] = $this->now();
            $record['rollbackSafetyBackupId'] = $backupID;
            $record['rollbackInstallationId'] = $backup['installationId'];
            $this->writeJson($this->auditPath($updateID), $record);
            $this->writeJson($this->journalPath(), $record + ['stage' => 'PREPARED']);
            return $record;
        });
    }

    /** @return array<string, mixed> */
    public function commitRollback(string $updateID): array
    {
        return $this->installation->locked(function () use ($updateID): array {
            $record = $this->journal($updateID, 'ROLLBACK');
            $state = $this->readyState();
            $source = $this->releaseIdentity($record['source'] ?? null);
            $target = $this->releaseIdentity($record['target'] ?? null);
            $stage = (string) ($record['stage'] ?? '');
            if ($stage === 'PREPARED') {
                $this->assertStateRelease($state, $target);
                $record['stage'] = 'COMMITTING';
                $this->writeJson($this->journalPath(), $record);
                $state['previousVersion'] = $target['version'];
                $state['previousBuild'] = $target['build'];
                $state['installedVersion'] = $source['version'];
                $state['installedBuild'] = $source['build'];
                $state['activeApplicationImage'] = $source['applicationImage'];
                $state['activeDatabaseImage'] = $source['databaseImage'];
                $state['lastRollbackUpdateId'] = $updateID;
                $this->installation->write($state);
                $record['stage'] = 'STATE_WRITTEN';
                $this->writeJson($this->journalPath(), $record);
            } elseif (!in_array($stage, ['COMMITTING', 'STATE_WRITTEN'], true)) {
                throw new \DomainException('The rollback journal stage is invalid.');
            }
            return $this->finalizeRollbackRecord($record, $updateID, $source);
        });
    }

    /** @return array<string, mixed> */
    public function abortRollback(string $updateID, string $reason): array
    {
        return $this->installation->locked(function () use ($updateID, $reason): array {
            $record = $this->journal($updateID, 'ROLLBACK');
            $this->assertStateRelease($this->readyState(), $this->releaseIdentity($record['target'] ?? null));
            return $this->finalizeFailure($record, $updateID, $this->reason($reason), 'COMPLETED');
        });
    }

    /** @return array<string, mixed> */
    private function finalizeUpdateRecord(array $record, string $updateID, array $target): array
    {
        $this->assertStateRelease($this->readyState(), $target);
        $record['kind'] = 'UPDATE';
        $record['status'] = 'COMPLETED';
        $record['completedAt'] = $record['completedAt'] ?? $this->now();
        unset($record['stage']);
        $this->writeJson($this->auditPath($updateID), $record);
        $this->removeJournal();
        return $record;
    }

    /** @return array<string, mixed> */
    private function finalizeRollbackRecord(array $record, string $updateID, array $source): array
    {
        $this->assertStateRelease($this->readyState(), $source);
        $record['kind'] = 'UPDATE';
        $record['status'] = 'ROLLED_BACK';
        $record['rolledBackAt'] = $record['rolledBackAt'] ?? $this->now();
        unset($record['stage']);
        $this->writeJson($this->auditPath($updateID), $record);
        $this->removeJournal();
        return $record;
    }

    /** @return array<string, mixed> */
    private function finalizeFailure(array $record, string $updateID, string $reason, string $status = 'FAILED'): array
    {
        $record['kind'] = 'UPDATE';
        $record['status'] = $status;
        $record['lastFailure'] = ['reasonCode' => $reason, 'recordedAt' => $this->now()];
        unset($record['stage']);
        $this->writeJson($this->auditPath($updateID), $record);
        $this->removeJournal();
        return $record;
    }

    /** @return array<string, mixed> */
    private function verifiedSafetyBackup(string $backupID, string $purpose, string $version, int $build): array
    {
        if (preg_match(self::BACKUP_PATTERN, $backupID) !== 1) {
            throw new \InvalidArgumentException('Invalid safety backup identifier.');
        }
        $directory = rtrim($this->backupDirectory, '/').'/'.$backupID;
        if (!is_dir($directory) || is_link($directory)) {
            throw new \DomainException('The completed safety backup is unavailable.');
        }
        $manifestPath = $directory.'/manifest.json';
        $completePath = $directory.'/COMPLETE';
        if (!is_file($manifestPath) || is_link($manifestPath) || !is_file($completePath) || is_link($completePath)) {
            throw new \DomainException('The safety backup has no valid completion evidence.');
        }
        $expectedHash = trim((string) file_get_contents($completePath));
        $actualHash = hash_file('sha256', $manifestPath);
        $manifest = $this->readJson($manifestPath, 16_777_216);
        $installationID = trim((string) @file_get_contents($this->directory.'/installation-id'));
        if (preg_match('/^[0-9a-f]{64}$/D', $expectedHash) !== 1
            || !is_string($actualHash)
            || !hash_equals($expectedHash, $actualHash)
            || ($manifest['format'] ?? null) !== 'yenda-coordinated-backup-v1'
            || ($manifest['backupId'] ?? null) !== $backupID
            || ($manifest['purpose'] ?? null) !== $purpose
            || ($manifest['yendaVersion'] ?? null) !== $version
            || ($manifest['yendaBuild'] ?? null) !== $build
            || ($manifest['installationId'] ?? null) !== $installationID
        ) {
            throw new \DomainException('The safety backup is incompatible with this operation.');
        }
        return $manifest;
    }

    /** @return array<string, mixed> */
    private function readyState(): array
    {
        $state = $this->installation->read();
        $schema = $this->release->schema();
        if (($state['profile'] ?? null) !== DockerInstallationStateStore::PROFILE
            || ($state['state'] ?? null) !== DockerInstallationStateStore::READY
            || ($state['schemaProfile'] ?? null) !== $schema['profile']
            || ($state['schemaFingerprint'] ?? null) !== $schema['fingerprint']
        ) {
            throw new \DomainException('The installed state is not compatible with safe release operations.');
        }
        return $state;
    }

    /** @param mixed $value @return array{version: string, build: int, applicationImage: string, databaseImage: string} */
    private function releaseIdentity(mixed $value): array
    {
        if (!is_array($value)
            || preg_match('/^\d+\.\d+\.\d+$/D', (string) ($value['version'] ?? '')) !== 1
            || !is_int($value['build'] ?? null)
            || preg_match('/^sha256:[0-9a-f]{64}$/D', (string) ($value['applicationImage'] ?? '')) !== 1
            || preg_match('/^sha256:[0-9a-f]{64}$/D', (string) ($value['databaseImage'] ?? '')) !== 1
        ) {
            throw new \DomainException('The release image identity is invalid.');
        }
        return $value;
    }

    /** @param array<string, mixed> $state @param array{version: string, build: int} $release */
    private function assertStateRelease(array $state, array $release): void
    {
        if (!$this->stateMatches($state, $release)) {
            throw new \DomainException('The installed release changed during the operation.');
        }
    }

    /** @param array<string, mixed> $state @param array{version: string, build: int} $release */
    private function stateMatches(array $state, array $release): bool
    {
        return ($state['installedVersion'] ?? null) === $release['version']
            && ($state['installedBuild'] ?? null) === $release['build'];
    }

    /** @return array<string, mixed> */
    private function journal(string $updateID, ?string $kind = null): array
    {
        $this->assertUpdateID($updateID);
        $record = $this->readJson($this->journalPath());
        if (($record['profile'] ?? null) !== 'yenda-docker-update-audit-v1'
            || ($record['updateId'] ?? null) !== $updateID
            || ($kind !== null && ($record['kind'] ?? null) !== $kind)
        ) {
            throw new \DomainException('The active update journal does not match this command.');
        }
        return $record;
    }

    private function assertNoOperation(): void
    {
        if (file_exists($this->journalPath())) {
            throw new \DomainException('An interrupted update requires explicit recovery.');
        }
    }

    private function removeJournal(): void
    {
        if (!is_file($this->journalPath()) || !unlink($this->journalPath())) {
            throw new \RuntimeException('The completed update journal could not be cleared.');
        }
    }

    private function assertUpdateID(string $value): void
    {
        if (preg_match(self::UPDATE_PATTERN, $value) !== 1) {
            throw new \InvalidArgumentException('Invalid update identifier.');
        }
    }

    private function assertImageID(string $value): void
    {
        if (preg_match(self::IMAGE_PATTERN, $value) !== 1) {
            throw new \InvalidArgumentException('Invalid image identifier.');
        }
    }

    private function reason(string $value): string
    {
        $value = strtoupper(trim($value));
        return preg_match('/^[A-Z0-9_]{3,64}$/D', $value) === 1 ? $value : 'ACTIVATION_FAILED';
    }

    /** @return array<string, mixed> */
    private function readJson(string $path, int $maximum = 65_536): array
    {
        if (!is_file($path) || is_link($path) || !is_readable($path) || filesize($path) > $maximum) {
            throw new \DomainException('Required update evidence is unavailable.');
        }
        try {
            $value = json_decode((string) file_get_contents($path), true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException $exception) {
            throw new \DomainException('Required update evidence is malformed.', 0, $exception);
        }
        if (!is_array($value)) {
            throw new \DomainException('Required update evidence is malformed.');
        }
        return $value;
    }

    /** @param array<string, mixed> $value */
    private function writeJson(string $path, array $value): void
    {
        $directory = dirname($path);
        if (!is_dir($directory) && !mkdir($directory, 0700, true)) {
            throw new \RuntimeException('The update audit directory could not be created.');
        }
        if (is_link($directory) || is_link($path)) {
            throw new \DomainException('The update audit path is unsafe.');
        }
        $json = json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
        $temporary = $path.'.part-'.bin2hex(random_bytes(8));
        try {
            if (file_put_contents($temporary, $json, LOCK_EX) !== strlen($json)) {
                throw new \RuntimeException('Update evidence could not be staged.');
            }
            @chmod($temporary, 0600);
            if (!rename($temporary, $path)) {
                throw new \RuntimeException('Update evidence could not be published atomically.');
            }
        } finally {
            if (is_file($temporary)) { @unlink($temporary); }
        }
    }

    private function journalPath(): string
    {
        return rtrim($this->directory, '/').'/update-operation.json';
    }

    private function auditPath(string $updateID): string
    {
        return rtrim($this->directory, '/').'/update-history/'.$updateID.'.json';
    }

    private function now(): string
    {
        return (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format(DATE_ATOM);
    }
}
