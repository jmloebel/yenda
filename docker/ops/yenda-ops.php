#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Offline half of the coordinated Docker backup/restore workflow.
 *
 * The host-side bin/yenda-docker coordinator owns service stop/start. This
 * program owns format validation, byte copying, encryption, fixity and the
 * recoverable filesystem switch. It deliberately has no Docker socket access.
 */
final class YendaDockerOperations
{
    private const FORMAT = 'yenda-coordinated-backup-v1';
    private const SECRET_MAGIC = "YENDA-SECRETS-V1\n";
    private const BACKUP_PATTERN = '/^yenda-backup-\d{8}T\d{6}Z-[0-9a-f]{12}$/';
    private const MAX_MANIFEST_BYTES = 16_777_216;
    private const MAX_SECRET_BYTES = 16_777_216;
    private const PBKDF2_ITERATIONS = 600_000;
    private const MIN_FREE_MARGIN = 67_108_864;
    private const MIN_UPDATE_FREE_BYTES = 536_870_912;
    private const REQUIRED_TREES = [
        'database',
        'media',
        'publications',
        'application-state/installation',
        'application-state/browser-session-revocations',
        'application-state/browser-mfa',
        'application-state/browser-passkeys',
        'application-state/account-security-events',
    ];
    private const EMPTY_STATE_TREES = [
        'application-state/sessions',
        'application-state/account-recovery-tokens',
        'application-state/browser-notification-tokens',
        'application-state/security-rate-limits',
        'application-state/legacy-notifications',
        'application-state/legacy-export-jobs',
        'application-state/publication-preview-jobs',
        'application-state/research-search',
        'application-state/operational/assurance',
        'application-state/operational/status',
        'application-state/operational/incidents',
        'application-state/operational/logs',
    ];

    private readonly string $data;
    private readonly string $keyFile;
    private readonly string $version;
    private readonly int $build;

    public function __construct()
    {
        $data = getenv('YENDA_DATA_ROOT') ?: '/data';
        $this->data = $this->canonicalDirectory($data);
        $this->keyFile = getenv('YENDA_BACKUP_KEY_FILE') ?: '/run/yenda-backup-key';
        $this->version = getenv('YENDA_VERSION') ?: 'development';
        $this->build = max(0, (int) (getenv('YENDA_BUILD') ?: 0));
    }

    public function run(array $arguments): int
    {
        $command = $arguments[1] ?? 'help';
        try {
            return match ($command) {
                'backup-dump' => $this->backupDump($arguments),
                'backup-finalize' => $this->backupFinalize($arguments),
                'verify' => $this->verifyCommand($arguments),
                'restore-offline' => $this->restoreOffline($arguments),
                'recover' => $this->recoverCommand($arguments),
                'abort' => $this->abortCommand($arguments),
                'current-id' => $this->currentIdCommand(),
                'preflight' => $this->preflightCommand(),
                'help', '--help', '-h' => $this->help(),
                default => throw new InvalidArgumentException('Unknown Yenda operations command.'),
            };
        } catch (InvalidArgumentException|DomainException $exception) {
            fwrite(STDERR, 'Refused: '.$exception->getMessage().PHP_EOL);
            return 64;
        } catch (Throwable $exception) {
            fwrite(STDERR, 'Yenda operation failed safely: '.$exception->getMessage().PHP_EOL);
            return 1;
        }
    }

    private function help(): int
    {
        fwrite(STDOUT, "Yenda Docker operations are coordinated by bin/yenda-docker.\n");
        return 0;
    }

    private function backupDump(array $arguments): int
    {
        $id = $this->backupId($arguments[2] ?? '');
        $purpose = $arguments[3] ?? 'scheduled';
        if (!in_array($purpose, ['scheduled', 'manual', 'pre-restore-safety', 'pre-update-safety', 'pre-rollback-safety'], true)) {
            throw new InvalidArgumentException('Invalid backup purpose.');
        }
        $this->assertReadyInstallation();
        $this->acquireOperation($id, 'backup');
        $draft = $this->draftPath($id);
        if (file_exists($draft)) {
            throw new DomainException('The incomplete backup identifier already exists.');
        }
        $this->makeDirectory($draft, 0700);
        $this->writeJson($draft.'/draft.json', [
            'format' => self::FORMAT,
            'backupId' => $id,
            'purpose' => $purpose,
            'startedAt' => $this->now(),
            'installationId' => $this->installationId(),
            'imageIdentities' => $this->imageIdentities(),
            'schemaProfiles' => $this->schemaProfiles(),
        ], 0600);

        $password = $this->readBoundedFile($this->data.'/secrets/operations/database-password', 32, 256);
        $dump = $draft.'/database.sql.part';
        $stderr = $draft.'/database-dump.stderr';
        $command = [
            'mariadb-dump', '--host=database', '--port=3306', '--user=yenda_maintenance',
            '--single-transaction', '--quick', '--hex-blob', '--routines', '--events',
            '--triggers', '--no-tablespaces', '--skip-comments', '--databases', 'yenda',
        ];
        $status = $this->process($command, $dump, $stderr, ['MYSQL_PWD' => trim($password)]);
        unset($password);
        if ($status !== 0 || !is_file($dump) || filesize($dump) < 512) {
            @unlink($dump);
            throw new RuntimeException('The consistent logical database dump did not complete.');
        }
        $contents = file_get_contents($dump, false, null, 0, min(1_048_576, (int) filesize($dump)));
        if (!is_string($contents) || !str_contains($contents, 'CREATE TABLE')) {
            @unlink($dump);
            throw new RuntimeException('The logical database dump failed structural validation.');
        }
        @unlink($stderr);
        $this->publishFile($dump, $draft.'/database.sql', 0600);
        fwrite(STDOUT, "Logical database capture completed.\n");
        return 0;
    }

    private function backupFinalize(array $arguments): int
    {
        $id = $this->backupId($arguments[2] ?? '');
        $this->assertOperation($id, 'backup');
        $this->assertDatabaseOffline();
        $draft = $this->draftPath($id);
        $draftRecord = $this->readJson($draft.'/draft.json', 4096);
        if (($draftRecord['backupId'] ?? null) !== $id || !is_file($draft.'/database.sql')) {
            throw new DomainException('The backup draft is incomplete.');
        }
        $payload = $draft.'/payload';
        $this->makeDirectory($payload, 0700);
        foreach (self::REQUIRED_TREES as $relative) {
            $source = $this->safeDataPath($relative);
            if (!is_dir($source) || is_link($source)) {
                throw new DomainException('A required persistent tree is unavailable: '.$relative);
            }
            $this->copyTree($source, $payload.'/'.$relative);
        }
        $this->encryptSecrets($draft.'/secrets.bin', $id);
        @unlink($draft.'/draft.json');

        $records = $this->artifactRecords($draft);
        $installedRelease = $this->installedRelease();
        $manifest = [
            'format' => self::FORMAT,
            'backupId' => $id,
            'purpose' => $draftRecord['purpose'],
            'startedAt' => $draftRecord['startedAt'],
            'completedAt' => $this->now(),
            'yendaVersion' => $installedRelease['version'],
            'yendaBuild' => $installedRelease['build'],
            'captureRelease' => ['version' => $this->version, 'build' => $this->build],
            'installationId' => $draftRecord['installationId'],
            'imageIdentities' => $draftRecord['imageIdentities'],
            'schemaProfiles' => $draftRecord['schemaProfiles'],
            'database' => ['kind' => 'mariadb-logical-and-offline-physical', 'schema' => 'yenda'],
            'excludedState' => [
                'sessions', 'short-lived security tokens', 'rate limits',
                'recoverable job queues', 'operational logs', 'derived search index',
            ],
            'directories' => $this->directoryRecords($payload),
            'artifacts' => $records,
            'totalArtifactBytes' => array_sum(array_column($records, 'size')),
        ];
        $this->writeJson($draft.'/manifest.json', $manifest, 0600);
        $manifestHash = hash_file('sha256', $draft.'/manifest.json');
        if (!is_string($manifestHash)) {
            throw new RuntimeException('The backup manifest could not be hashed.');
        }
        $this->writeFile($draft.'/COMPLETE', $manifestHash."\n", 0400);
        $this->verifyBackupDirectory($draft, true, true);

        $final = $this->backupPath($id);
        if (file_exists($final) || !rename($draft, $final)) {
            throw new RuntimeException('The verified backup could not be published atomically.');
        }
        $this->recordEvidence('backup', 'success');
        $this->releaseOperation($id);
        fwrite(STDOUT, "Verified coordinated backup completed: {$id}\n");
        return 0;
    }

    private function verifyCommand(array $arguments): int
    {
        $id = $this->backupId($arguments[2] ?? '');
        $manifest = $this->verifyBackupDirectory($this->backupPath($id), true);
        fwrite(STDOUT, sprintf(
            "Verified %s (%d artifacts, %d bytes, installation %s).\n",
            $id,
            count($manifest['artifacts']),
            $manifest['totalArtifactBytes'],
            $manifest['installationId'],
        ));
        return 0;
    }

    private function restoreOffline(array $arguments): int
    {
        $sourceId = $this->backupId($arguments[2] ?? '');
        $safetyId = $this->backupId($arguments[3] ?? '');
        $confirmation = $arguments[4] ?? '';
        $this->acquireOperation($sourceId, 'restore');
        try {
            $this->assertDatabaseOffline();
            $source = $this->verifyBackupDirectory($this->backupPath($sourceId), true);
            $safety = $this->verifyBackupDirectory($this->backupPath($safetyId), true);
            $currentId = $this->installationId();
            if ($confirmation !== 'REPLACE YENDA INSTALLATION '.$currentId) {
                throw new DomainException('Typed confirmation does not match the current installation.');
            }
            if (($safety['purpose'] ?? null) !== 'pre-restore-safety'
                || ($safety['installationId'] ?? null) !== $currentId
                || $safetyId === $sourceId
            ) {
                throw new DomainException('A distinct verified pre-restore safety backup is required.');
            }
            if (($source['yendaVersion'] ?? null) !== $this->version) {
                throw new DomainException('This release restores only backups from the exact same Yenda version.');
            }
            $required = (int) $source['totalArtifactBytes'] + self::MIN_FREE_MARGIN;
            $free = disk_free_space($this->data);
            if (!is_float($free) || $free < $required) {
                throw new DomainException('Insufficient free space for a staged restore.');
            }

            $stage = $this->data.'/.restore-stage-'.$sourceId;
            $rollback = $this->data.'/.restore-rollback-'.$sourceId;
            if (file_exists($stage) || file_exists($rollback) || file_exists($this->journalPath())) {
                throw new DomainException('A prior restore requires explicit recovery.');
            }
            $this->makeDirectory($stage, 0700);
            $this->stageRestore($this->backupPath($sourceId), $source, $stage);
            $this->verifyStagedRestore($this->backupPath($sourceId), $source, $stage);
            $this->switchTrees($sourceId, $stage, $rollback);
            $this->recordEvidence('restoreDrill', 'success');
            $this->writeJson(
                $this->data.'/application-state/operational/status/last-restore.json',
                [
                    'schemaVersion' => 1,
                    'backupId' => $sourceId,
                    'safetyBackupId' => $safetyId,
                    'restoredAt' => $this->now(),
                    'installationId' => $source['installationId'],
                ],
                0600,
            );
            $this->removeTree($rollback);
            @unlink($this->journalPath());
            $this->releaseOperation($sourceId);
            fwrite(STDOUT, "Verified restore completed: {$sourceId}\n");
            return 0;
        } catch (Throwable $exception) {
            $this->recoverSwitch();
            throw $exception;
        }
    }

    private function recoverCommand(array $arguments): int
    {
        $id = $this->backupId($arguments[2] ?? '');
        $this->recoverSwitch();
        $this->releaseOperation($id, true);
        fwrite(STDOUT, "Restore recovery completed; the previous installation is active.\n");
        return 0;
    }

    private function abortCommand(array $arguments): int
    {
        $id = $this->backupId($arguments[2] ?? '');
        if (file_exists($this->journalPath())) {
            throw new DomainException('A restore journal exists; run recovery instead.');
        }
        $this->releaseOperation($id, true);
        fwrite(STDOUT, "Incomplete operation released; incomplete backup evidence was retained.\n");
        return 0;
    }

    private function currentIdCommand(): int
    {
        fwrite(STDOUT, $this->installationId().PHP_EOL);
        return 0;
    }

    private function preflightCommand(): int
    {
        $this->assertReadyInstallation();
        if (is_file($this->data.'/.operation.json') || is_file($this->data.'/.restore-transaction.json')) {
            throw new DomainException('An interrupted coordinated data operation requires recovery.');
        }
        $this->installationId();
        $this->schemaProfiles();
        $this->imageIdentities();
        foreach (['database', 'media', 'publications', 'backups', 'application-state/installation', 'secrets'] as $relative) {
            $path = $this->safeDataPath($relative);
            if (!is_dir($path) || is_link($path) || !is_readable($path)) {
                throw new DomainException('A required persistent store is unavailable: '.$relative);
            }
        }
        foreach ([
            'application/app-secret', 'application/password-rollback-key',
            'application/browser-mfa-key', 'application/passkey-key',
            'application/database-password', 'database/root-password',
            'database/runtime-password', 'database/maintenance-password',
            'operations/database-password',
        ] as $secret) {
            $path = $this->safeDataPath('secrets/'.$secret);
            if (!is_file($path) || is_link($path) || filesize($path) < 32 || filesize($path) > 512) {
                throw new DomainException('A required secret class is unavailable: '.$secret);
            }
        }
        $configuredMinimum = filter_var(getenv('YENDA_OPS_MIN_UPDATE_FREE_BYTES') ?: self::MIN_UPDATE_FREE_BYTES, FILTER_VALIDATE_INT);
        $minimum = is_int($configuredMinimum) ? max(self::MIN_UPDATE_FREE_BYTES, $configuredMinimum) : self::MIN_UPDATE_FREE_BYTES;
        $free = disk_free_space($this->data);
        if (!is_float($free) || $free < $minimum) {
            throw new DomainException('At least 512 MiB free space is required before release activation.');
        }
        fwrite(STDOUT, sprintf(
            "Persistent stores, secret classes and free-space gate passed (%d MiB available).\n",
            (int) floor($free / 1_048_576),
        ));
        return 0;
    }

    private function stageRestore(string $backup, array $manifest, string $stage): void
    {
        foreach (['database', 'media', 'publications', 'application-state', 'secrets'] as $tree) {
            $this->makeDirectory($stage.'/'.$tree, 0700);
        }
        foreach ($manifest['directories'] as $record) {
            $relative = $this->safeRelative((string) $record['path'], 'payload/');
            $target = $stage.'/'.substr($relative, strlen('payload/'));
            $this->makeDirectory($target, (int) $record['mode']);
            $this->applyMetadata($target, $record);
        }
        foreach ($manifest['artifacts'] as $record) {
            $relative = (string) $record['path'];
            if (!str_starts_with($relative, 'payload/')) {
                continue;
            }
            $safe = $this->safeRelative($relative, 'payload/');
            $target = $stage.'/'.substr($safe, strlen('payload/'));
            $this->copyFile($backup.'/'.$safe, $target, (int) $record['mode']);
            $this->applyMetadata($target, $record);
        }
        $this->decryptSecrets($backup.'/secrets.bin', (string) $manifest['backupId'], $stage.'/secrets');
        foreach (self::EMPTY_STATE_TREES as $relative) {
            $path = $stage.'/'.$relative;
            if (!is_dir($path)) {
                $this->makeDirectory($path, 0700);
                @chown($path, 10001);
                @chgrp($path, 10001);
            }
        }
    }

    private function switchTrees(string $id, string $stage, string $rollback): void
    {
        $trees = ['database', 'media', 'publications', 'application-state', 'secrets'];
        $this->makeDirectory($rollback, 0700);
        $journal = [
            'schemaVersion' => 1,
            'operationId' => $id,
            'stage' => basename($stage),
            'rollback' => basename($rollback),
            'trees' => $trees,
            'switched' => [],
        ];
        $this->writeJson($this->journalPath(), $journal, 0600);
        foreach ($trees as $index => $tree) {
            $old = $this->data.'/'.$tree;
            $saved = $rollback.'/'.$tree;
            $new = $stage.'/'.$tree;
            if (!rename($old, $saved)) {
                throw new RuntimeException('Could not stage the previous '.$tree.' tree.');
            }
            if (!rename($new, $old)) {
                rename($saved, $old);
                throw new RuntimeException('Could not activate the restored '.$tree.' tree.');
            }
            $journal['switched'][] = $tree;
            $this->writeJson($this->journalPath(), $journal, 0600);
            if ((int) (getenv('YENDA_OPS_INJECT_RESTORE_FAILURE_AFTER') ?: -1) === $index + 1) {
                throw new RuntimeException('Injected restore switch failure.');
            }
        }
        $this->removeTree($stage);
    }

    private function recoverSwitch(): void
    {
        if (!is_file($this->journalPath())) {
            return;
        }
        $journal = $this->readJson($this->journalPath(), 8192);
        $id = $this->backupId((string) ($journal['operationId'] ?? ''));
        $stage = $this->data.'/.restore-stage-'.$id;
        $rollback = $this->data.'/.restore-rollback-'.$id;
        $switched = array_reverse(is_array($journal['switched'] ?? null) ? $journal['switched'] : []);
        foreach ($switched as $tree) {
            if (!in_array($tree, ['database', 'media', 'publications', 'application-state', 'secrets'], true)) {
                throw new DomainException('The restore journal is invalid.');
            }
            $active = $this->data.'/'.$tree;
            $failed = $stage.'/'.$tree;
            $saved = $rollback.'/'.$tree;
            if (is_dir($active) && !is_dir($failed) && !rename($active, $failed)) {
                throw new RuntimeException('Could not move failed restored state aside.');
            }
            if (is_dir($saved) && !rename($saved, $active)) {
                throw new RuntimeException('Could not reactivate previous persistent state.');
            }
        }
        $this->removeTree($stage);
        $this->removeTree($rollback);
        @unlink($this->journalPath());
    }

    private function verifyStagedRestore(string $backup, array $manifest, string $stage): void
    {
        foreach ($manifest['artifacts'] as $record) {
            $relative = (string) $record['path'];
            if (!str_starts_with($relative, 'payload/')) {
                continue;
            }
            $target = $stage.'/'.substr($this->safeRelative($relative, 'payload/'), strlen('payload/'));
            $this->assertArtifact($target, $record);
        }
        if ($this->installationId($stage) !== $manifest['installationId']) {
            throw new RuntimeException('The staged installation identity does not match the manifest.');
        }
        $this->validateSecretTree($stage.'/secrets');
    }

    private function verifyBackupDirectory(string $backup, bool $decryptSecrets, bool $acceptIncompleteName = false): array
    {
        if (!is_dir($backup) || is_link($backup)) {
            throw new DomainException('The completed backup directory is unavailable.');
        }
        $manifest = $this->readJson($backup.'/manifest.json', self::MAX_MANIFEST_BYTES);
        $images = $manifest['imageIdentities'] ?? null;
        $schema = $manifest['schemaProfiles'] ?? null;
        $captureRelease = $manifest['captureRelease'] ?? null;
        $captureReleaseValid = $captureRelease === null
            || (is_array($captureRelease)
                && preg_match('/^\d+\.\d+\.\d+$/D', (string) ($captureRelease['version'] ?? '')) === 1
                && is_int($captureRelease['build'] ?? null)
                && $captureRelease['build'] > 0);
        if (($manifest['format'] ?? null) !== self::FORMAT
            || preg_match(self::BACKUP_PATTERN, (string) ($manifest['backupId'] ?? '')) !== 1
            || (basename($backup) !== $manifest['backupId']
                && (!$acceptIncompleteName || basename($backup) !== '.incomplete-'.$manifest['backupId']))
            || !is_array($manifest['artifacts'] ?? null)
            || !is_array($manifest['directories'] ?? null)
            || !is_int($manifest['totalArtifactBytes'] ?? null)
            || !is_string($manifest['yendaVersion'] ?? null)
            || strlen($manifest['yendaVersion']) < 1
            || strlen($manifest['yendaVersion']) > 64
            || !is_int($manifest['yendaBuild'] ?? null)
            || $manifest['yendaBuild'] < 0
            || !$captureReleaseValid
            || preg_match('/^[0-9a-f]{64}$/', (string) ($manifest['installationId'] ?? '')) !== 1
            || !is_array($images)
            || array_keys($images) !== ['application', 'database']
            || preg_match('/^sha256:[0-9a-f]{64}$/', (string) ($images['application'] ?? '')) !== 1
            || preg_match('/^sha256:[0-9a-f]{64}$/', (string) ($images['database'] ?? '')) !== 1
            || !is_array($schema)
            || array_keys($schema) !== ['installation', 'legacy', 'fingerprint']
            || preg_match('/^[a-z0-9._-]{1,128}$/', (string) ($schema['installation'] ?? '')) !== 1
            || preg_match('/^[a-z0-9._-]{1,128}$/', (string) ($schema['legacy'] ?? '')) !== 1
            || preg_match('/^[0-9a-f]{64}$/', (string) ($schema['fingerprint'] ?? '')) !== 1
        ) {
            throw new DomainException('The backup manifest is invalid or unsupported.');
        }
        $expectedManifestHash = trim($this->readBoundedFile($backup.'/COMPLETE', 64, 65));
        if (!hash_equals($expectedManifestHash, (string) hash_file('sha256', $backup.'/manifest.json'))) {
            throw new DomainException('The backup completion marker is invalid.');
        }
        $seen = [];
        $total = 0;
        foreach ($manifest['artifacts'] as $record) {
            if (!is_array($record)) {
                throw new DomainException('The backup artifact list is invalid.');
            }
            $path = $this->safeRelative((string) ($record['path'] ?? ''));
            if (!$this->allowedArtifactPath($path)
                || isset($seen[$path])
                || !is_int($record['size'] ?? null)
                || !is_string($record['sha256'] ?? null)
                || preg_match('/^[0-9a-f]{64}$/', $record['sha256']) !== 1
                || !is_int($record['mode'] ?? null)
                || !is_int($record['uid'] ?? null)
                || !is_int($record['gid'] ?? null)
            ) {
                throw new DomainException('The backup contains duplicate or incomplete artifact records.');
            }
            $seen[$path] = true;
            $this->assertArtifact($backup.'/'.$path, $record);
            $total += (int) $record['size'];
        }
        $directorySeen = [];
        foreach ($manifest['directories'] as $record) {
            if (!is_array($record)
                || !is_int($record['mode'] ?? null)
                || !is_int($record['uid'] ?? null)
                || !is_int($record['gid'] ?? null)
            ) {
                throw new DomainException('The backup directory list is invalid.');
            }
            $path = $this->safeRelative((string) ($record['path'] ?? ''), 'payload/');
            if (!$this->allowedDirectoryPath($path) || isset($directorySeen[$path])) {
                throw new DomainException('The backup contains an unsafe or duplicate directory record.');
            }
            $directorySeen[$path] = true;
            $directoryPath = $backup.'/'.$path;
            $stat = lstat($directoryPath);
            if (!is_array($stat)
                || !is_dir($directoryPath)
                || is_link($directoryPath)
                || ($stat['mode'] & 0777) !== $record['mode']
                || $stat['uid'] !== $record['uid']
                || $stat['gid'] !== $record['gid']
            ) {
                throw new DomainException('A backup directory failed its metadata verification.');
            }
        }
        foreach (self::REQUIRED_TREES as $tree) {
            if (!isset($directorySeen['payload/'.$tree])) {
                throw new DomainException('The backup omits a required persistent tree.');
            }
        }
        if ($total !== $manifest['totalArtifactBytes']) {
            throw new DomainException('The backup byte total is inconsistent.');
        }
        $actual = [];
        $actualDirectories = [];
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($backup, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::SELF_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink() || (!$item->isFile() && !$item->isDir())) {
                throw new DomainException('The backup contains an unsafe filesystem entry.');
            }
            if ($item->isFile()) {
                $relative = substr($item->getPathname(), strlen($backup) + 1);
                if (!in_array($relative, ['manifest.json', 'COMPLETE', 'draft.json'], true)) {
                    $actual[$relative] = true;
                }
            } elseif ($item->isDir()) {
                $relative = substr($item->getPathname(), strlen($backup) + 1);
                if ($relative !== 'payload') {
                    $actualDirectories[$relative] = true;
                }
            }
        }
        $actualPaths = array_keys($actual);
        $seenPaths = array_keys($seen);
        sort($actualPaths, SORT_STRING);
        sort($seenPaths, SORT_STRING);
        if ($actualPaths !== $seenPaths) {
            throw new DomainException('The backup contains missing or unexpected artifacts.');
        }
        $actualDirectoryPaths = array_keys($actualDirectories);
        $manifestDirectoryPaths = array_keys($directorySeen);
        sort($actualDirectoryPaths, SORT_STRING);
        sort($manifestDirectoryPaths, SORT_STRING);
        if ($actualDirectoryPaths !== $manifestDirectoryPaths) {
            throw new DomainException('The backup contains missing or unexpected directories.');
        }
        if ($decryptSecrets) {
            $temporary = $this->data.'/.verify-secrets-'.bin2hex(random_bytes(6));
            $this->makeDirectory($temporary, 0700);
            try {
                $this->decryptSecrets($backup.'/secrets.bin', (string) $manifest['backupId'], $temporary);
                $this->validateSecretTree($temporary);
            } finally {
                $this->removeTree($temporary);
            }
        }
        return $manifest;
    }

    private function artifactRecords(string $draft): array
    {
        $records = [];
        foreach (['database.sql', 'secrets.bin'] as $path) {
            $records[] = $this->fileRecord($draft, $path);
        }
        $payload = $draft.'/payload';
        $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($payload, FilesystemIterator::SKIP_DOTS));
        foreach ($iterator as $item) {
            if ($item->isLink() || (!$item->isFile() && !$item->isDir())) {
                throw new DomainException('Persistent state contains a symlink or special file.');
            }
            if ($item->isFile()) {
                $records[] = $this->fileRecord($draft, substr($item->getPathname(), strlen($draft) + 1));
            }
        }
        usort($records, static fn (array $a, array $b): int => strcmp($a['path'], $b['path']));
        return $records;
    }

    private function directoryRecords(string $payload): array
    {
        $records = [];
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($payload, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::SELF_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink() || (!$item->isFile() && !$item->isDir())) {
                throw new DomainException('Persistent state contains an unsafe filesystem entry.');
            }
            if ($item->isDir()) {
                $records[] = [
                    'path' => 'payload/'.substr($item->getPathname(), strlen($payload) + 1),
                    'mode' => $item->getPerms() & 0777,
                    'uid' => $item->getOwner(),
                    'gid' => $item->getGroup(),
                ];
            }
        }
        usort($records, static fn (array $a, array $b): int => strcmp($a['path'], $b['path']));
        return $records;
    }

    private function fileRecord(string $root, string $relative): array
    {
        $relative = $this->safeRelative($relative);
        $path = $root.'/'.$relative;
        $stat = lstat($path);
        $hash = hash_file('sha256', $path);
        if (!is_array($stat) || !is_string($hash) || !is_file($path) || is_link($path)) {
            throw new RuntimeException('Could not fingerprint a backup artifact.');
        }
        return [
            'path' => $relative,
            'size' => (int) $stat['size'],
            'sha256' => $hash,
            'mode' => (int) ($stat['mode'] & 0777),
            'uid' => (int) $stat['uid'],
            'gid' => (int) $stat['gid'],
        ];
    }

    private function assertArtifact(string $path, array $record): void
    {
        if (!is_file($path) || is_link($path)) {
            throw new DomainException('A backup artifact is missing or unsafe.');
        }
        $size = filesize($path);
        $hash = hash_file('sha256', $path);
        $stat = lstat($path);
        if (!is_int($size)
            || $size !== $record['size']
            || !is_string($hash)
            || !hash_equals((string) $record['sha256'], $hash)
            || !is_array($stat)
            || ($stat['mode'] & 0777) !== $record['mode']
            || $stat['uid'] !== $record['uid']
            || $stat['gid'] !== $record['gid']
        ) {
            throw new DomainException('A backup artifact failed its SHA-256 verification.');
        }
    }

    private function encryptSecrets(string $target, string $backupId): void
    {
        $root = $this->safeDataPath('secrets');
        $entries = [];
        $directories = [];
        $total = 0;
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::SELF_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink() || (!$item->isFile() && !$item->isDir())) {
                throw new DomainException('The secret store contains an unsafe filesystem entry.');
            }
            $relative = $this->safeRelative(substr($item->getPathname(), strlen($root) + 1));
            if ($item->isDir()) {
                $directories[] = [
                    'path' => $relative,
                    'mode' => $item->getPerms() & 0777,
                    'uid' => $item->getOwner(),
                    'gid' => $item->getGroup(),
                ];
                continue;
            }
            $bytes = file_get_contents($item->getPathname());
            if (!is_string($bytes)) {
                throw new RuntimeException('A secret could not be read for backup.');
            }
            $total += strlen($bytes);
            if ($total > self::MAX_SECRET_BYTES) {
                throw new DomainException('The secret store exceeds the bounded backup format.');
            }
            $stat = lstat($item->getPathname());
            $entries[] = [
                'path' => $relative,
                'mode' => (int) ($stat['mode'] & 0777),
                'uid' => (int) $stat['uid'],
                'gid' => (int) $stat['gid'],
                'bytes' => base64_encode($bytes),
            ];
        }
        if (count($directories) > 512 || count($entries) > 512) {
            throw new DomainException('The secret tree exceeds the bounded backup format.');
        }
        usort($directories, static fn (array $a, array $b): int => strcmp($a['path'], $b['path']));
        usort($entries, static fn (array $a, array $b): int => strcmp($a['path'], $b['path']));
        $plaintext = json_encode(
            ['format' => 'yenda-secret-tree-v1', 'directories' => $directories, 'entries' => $entries],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES,
        );
        $passphrase = $this->passphrase();
        $salt = random_bytes(32);
        $iv = random_bytes(12);
        $key = hash_pbkdf2('sha256', $passphrase, $salt, self::PBKDF2_ITERATIONS, 32, true);
        $aad = self::FORMAT.'|'.$backupId.'|'.base64_encode($salt).'|'.base64_encode($iv);
        $tag = '';
        $ciphertext = openssl_encrypt($plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, $aad, 16);
        unset($passphrase, $key, $plaintext);
        if (!is_string($ciphertext) || strlen($tag) !== 16) {
            throw new RuntimeException('The secret backup could not be encrypted.');
        }
        $header = json_encode([
            'format' => 'yenda-secret-envelope-v1',
            'kdf' => 'pbkdf2-hmac-sha256',
            'iterations' => self::PBKDF2_ITERATIONS,
            'cipher' => 'aes-256-gcm',
            'salt' => base64_encode($salt),
            'iv' => base64_encode($iv),
            'tag' => base64_encode($tag),
            'backupId' => $backupId,
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        $this->writeFile($target, self::SECRET_MAGIC.$header."\n".$ciphertext, 0400);
    }

    private function decryptSecrets(string $source, string $backupId, string $target): void
    {
        $envelope = $this->readBoundedFile($source, strlen(self::SECRET_MAGIC) + 10, self::MAX_SECRET_BYTES * 2);
        if (!str_starts_with($envelope, self::SECRET_MAGIC)) {
            throw new DomainException('The encrypted secret envelope is unsupported.');
        }
        $offset = strlen(self::SECRET_MAGIC);
        $newline = strpos($envelope, "\n", $offset);
        if ($newline === false || $newline - $offset > 4096) {
            throw new DomainException('The encrypted secret envelope header is invalid.');
        }
        $header = json_decode(substr($envelope, $offset, $newline - $offset), true, flags: JSON_THROW_ON_ERROR);
        if (!is_array($header)
            || ($header['format'] ?? null) !== 'yenda-secret-envelope-v1'
            || ($header['kdf'] ?? null) !== 'pbkdf2-hmac-sha256'
            || ($header['iterations'] ?? null) !== self::PBKDF2_ITERATIONS
            || ($header['cipher'] ?? null) !== 'aes-256-gcm'
            || ($header['backupId'] ?? null) !== $backupId
        ) {
            throw new DomainException('The encrypted secret envelope contract is invalid.');
        }
        $salt = base64_decode((string) ($header['salt'] ?? ''), true);
        $iv = base64_decode((string) ($header['iv'] ?? ''), true);
        $tag = base64_decode((string) ($header['tag'] ?? ''), true);
        if (!is_string($salt) || strlen($salt) !== 32 || !is_string($iv) || strlen($iv) !== 12 || !is_string($tag) || strlen($tag) !== 16) {
            throw new DomainException('The encrypted secret envelope parameters are invalid.');
        }
        $passphrase = $this->passphrase();
        $key = hash_pbkdf2('sha256', $passphrase, $salt, self::PBKDF2_ITERATIONS, 32, true);
        $aad = self::FORMAT.'|'.$backupId.'|'.$header['salt'].'|'.$header['iv'];
        $plaintext = openssl_decrypt(substr($envelope, $newline + 1), 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, $aad);
        unset($passphrase, $key, $envelope);
        if (!is_string($plaintext)) {
            throw new DomainException('The backup key is incorrect or the secret envelope is damaged.');
        }
        $data = json_decode($plaintext, true, flags: JSON_THROW_ON_ERROR);
        unset($plaintext);
        if (!is_array($data)
            || ($data['format'] ?? null) !== 'yenda-secret-tree-v1'
            || !is_array($data['directories'] ?? null)
            || !is_array($data['entries'] ?? null)
            || count($data['directories']) > 512
            || count($data['entries']) > 512
        ) {
            throw new DomainException('The decrypted secret tree is invalid.');
        }
        $this->makeDirectory($target, 0700);
        $seen = [];
        foreach ($data['directories'] as $directory) {
            if (!is_array($directory)
                || !is_int($directory['mode'] ?? null)
                || !is_int($directory['uid'] ?? null)
                || !is_int($directory['gid'] ?? null)
            ) {
                throw new DomainException('A decrypted secret directory is invalid.');
            }
            $relative = $this->safeRelative((string) ($directory['path'] ?? ''));
            if (isset($seen[$relative])) {
                throw new DomainException('The decrypted secret tree contains duplicate paths.');
            }
            $seen[$relative] = true;
            $path = $target.'/'.$relative;
            $this->makeDirectory($path, (int) $directory['mode']);
            $this->applyMetadata($path, $directory);
        }
        foreach ($data['entries'] as $entry) {
            if (!is_array($entry)) {
                throw new DomainException('The decrypted secret entry is invalid.');
            }
            $relative = $this->safeRelative((string) ($entry['path'] ?? ''));
            if (isset($seen[$relative])) {
                throw new DomainException('The decrypted secret tree contains duplicate paths.');
            }
            $seen[$relative] = true;
            $bytes = base64_decode((string) ($entry['bytes'] ?? ''), true);
            if (!is_string($bytes)) {
                throw new DomainException('A decrypted secret has invalid encoding.');
            }
            $path = $target.'/'.$relative;
            $this->makeDirectory(dirname($path), 0700);
            $this->writeFile($path, $bytes, (int) ($entry['mode'] ?? 0400));
            $this->applyMetadata($path, $entry);
        }
    }

    private function validateSecretTree(string $root): void
    {
        foreach ([
            'application/app-secret', 'application/password-rollback-key',
            'application/browser-mfa-key', 'application/passkey-key',
            'application/database-password', 'database/root-password',
            'database/runtime-password', 'database/maintenance-password',
            'operations/database-password',
        ] as $relative) {
            $path = $root.'/'.$relative;
            if (!is_file($path) || is_link($path) || filesize($path) < 32 || filesize($path) > 64) {
                throw new DomainException('The decrypted backup omits a required secret class.');
            }
        }
    }

    private function copyTree(string $source, string $target): void
    {
        $this->makeDirectory($target, fileperms($source) & 0777);
        $this->applyMetadata($target, ['uid' => fileowner($source), 'gid' => filegroup($source), 'mode' => fileperms($source) & 0777]);
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::SELF_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink() || (!$item->isFile() && !$item->isDir())) {
                throw new DomainException('Persistent state contains a symlink or special file.');
            }
            $relative = substr($item->getPathname(), strlen($source) + 1);
            $destination = $target.'/'.$relative;
            if ($item->isDir()) {
                $this->makeDirectory($destination, $item->getPerms() & 0777);
            } else {
                $this->copyFile($item->getPathname(), $destination, $item->getPerms() & 0777);
            }
            $this->applyMetadata($destination, [
                'uid' => $item->getOwner(), 'gid' => $item->getGroup(), 'mode' => $item->getPerms() & 0777,
            ]);
        }
    }

    private function copyFile(string $source, string $target, int $mode): void
    {
        $this->makeDirectory(dirname($target), 0700);
        $input = fopen($source, 'rb');
        $output = fopen($target.'.part', 'xb');
        if (!is_resource($input) || !is_resource($output)) {
            throw new RuntimeException('Could not open a file for staged copying.');
        }
        try {
            if (stream_copy_to_stream($input, $output) === false || !fflush($output)) {
                throw new RuntimeException('A staged file copy failed.');
            }
            if (function_exists('fsync')) {
                fsync($output);
            }
        } finally {
            fclose($input);
            fclose($output);
        }
        chmod($target.'.part', $mode & 0777);
        if (!rename($target.'.part', $target)) {
            @unlink($target.'.part');
            throw new RuntimeException('A staged file could not be published.');
        }
    }

    private function applyMetadata(string $path, array $record): void
    {
        @chmod($path, ((int) ($record['mode'] ?? 0600)) & 0777);
        if (isset($record['uid'])) {
            @chown($path, (int) $record['uid']);
        }
        if (isset($record['gid'])) {
            @chgrp($path, (int) $record['gid']);
        }
    }

    private function process(array $command, string $stdoutPath, string $stderrPath, array $environment): int
    {
        $stdout = fopen($stdoutPath, 'xb');
        $stderr = fopen($stderrPath, 'xb');
        if (!is_resource($stdout) || !is_resource($stderr)) {
            throw new RuntimeException('Could not stage process output.');
        }
        $inherited = [];
        foreach (['PATH', 'LANG', 'LC_ALL', 'HOME'] as $name) {
            $value = getenv($name);
            if (is_string($value) && $value !== '') {
                $inherited[$name] = $value;
            }
        }
        $process = proc_open($command, [0 => ['file', '/dev/null', 'r'], 1 => $stdout, 2 => $stderr], $pipes, null, $environment + $inherited);
        if (!is_resource($process)) {
            fclose($stdout);
            fclose($stderr);
            throw new RuntimeException('Could not start the database dump process.');
        }
        $status = proc_close($process);
        fclose($stdout);
        fclose($stderr);
        return $status;
    }

    private function acquireOperation(string $id, string $kind): void
    {
        $path = $this->data.'/.operation.json';
        $record = ['schemaVersion' => 1, 'operationId' => $id, 'kind' => $kind, 'startedAt' => $this->now()];
        $handle = @fopen($path, 'x');
        if (!is_resource($handle)) {
            throw new DomainException('Another Yenda data operation is active.');
        }
        try {
            $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES)."\n";
            if (fwrite($handle, $json) !== strlen($json)) {
                throw new RuntimeException('Could not record the operation boundary.');
            }
        } finally {
            fclose($handle);
        }
        @chmod($path, 0600);
    }

    private function assertOperation(string $id, string $kind): void
    {
        $record = $this->readJson($this->data.'/.operation.json', 4096);
        if (($record['operationId'] ?? null) !== $id || ($record['kind'] ?? null) !== $kind) {
            throw new DomainException('The coordinated operation boundary does not match.');
        }
    }

    private function releaseOperation(string $id, bool $allowMissing = false): void
    {
        $path = $this->data.'/.operation.json';
        if (!is_file($path)) {
            if ($allowMissing) {
                return;
            }
            throw new RuntimeException('The coordinated operation record disappeared.');
        }
        $record = $this->readJson($path, 4096);
        if (($record['operationId'] ?? null) !== $id) {
            throw new DomainException('The active operation belongs to another command.');
        }
        if (!unlink($path)) {
            throw new RuntimeException('Could not release the coordinated operation boundary.');
        }
    }

    private function assertDatabaseOffline(): void
    {
        $socket = @stream_socket_client('tcp://database:3306', $errno, $error, 2);
        if (is_resource($socket)) {
            fclose($socket);
            throw new DomainException('MariaDB must be stopped before persistent bytes are copied or restored.');
        }
    }

    private function assertReadyInstallation(): void
    {
        $state = $this->readJson($this->data.'/application-state/installation/state.json', 16_384);
        if (($state['profile'] ?? null) !== 'yenda-docker-installation-state-v1' || ($state['state'] ?? null) !== 'READY') {
            throw new DomainException('Coordinated backup requires a completed Docker installation.');
        }
    }

    private function installationId(?string $root = null): string
    {
        $base = $root ?? $this->data;
        $id = trim($this->readBoundedFile($base.'/application-state/installation/installation-id', 64, 65));
        if (preg_match('/^[0-9a-f]{64}$/', $id) !== 1) {
            throw new DomainException('The portable installation identity is invalid.');
        }
        return $id;
    }

    /** @return array{application: string, database: string} */
    private function imageIdentities(): array
    {
        $application = getenv('YENDA_BACKUP_APP_IMAGE_ID') ?: '';
        $database = getenv('YENDA_BACKUP_DATABASE_IMAGE_ID') ?: '';
        if (preg_match('/^[0-9a-f]{64}$/', $application) !== 1 || preg_match('/^[0-9a-f]{64}$/', $database) !== 1) {
            throw new DomainException('Exact application and database image identities are required for backup custody.');
        }

        return ['application' => 'sha256:'.$application, 'database' => 'sha256:'.$database];
    }

    /** @return array{installation: string, legacy: string, fingerprint: string} */
    private function schemaProfiles(): array
    {
        $state = $this->readJson($this->data.'/application-state/installation/state.json', 16_384);
        $installation = $state['profile'] ?? null;
        $legacy = $state['schemaProfile'] ?? null;
        $fingerprint = $state['schemaFingerprint'] ?? null;
        if (!is_string($installation)
            || preg_match('/^[a-z0-9._-]{1,128}$/', $installation) !== 1
            || !is_string($legacy)
            || preg_match('/^[a-z0-9._-]{1,128}$/', $legacy) !== 1
            || !is_string($fingerprint)
            || preg_match('/^[0-9a-f]{64}$/', $fingerprint) !== 1
        ) {
            throw new DomainException('The installed schema profile evidence is unavailable or invalid.');
        }

        return ['installation' => $installation, 'legacy' => $legacy, 'fingerprint' => $fingerprint];
    }

    /** @return array{version: string, build: int} */
    private function installedRelease(): array
    {
        $state = $this->readJson($this->data.'/application-state/installation/state.json', 16_384);
        $version = $state['installedVersion'] ?? null;
        $build = $state['installedBuild'] ?? null;
        if (!is_string($version) || preg_match('/^\d+\.\d+\.\d+$/D', $version) !== 1 || !is_int($build) || $build < 1) {
            throw new DomainException('The installed release identity is unavailable or invalid.');
        }
        return ['version' => $version, 'build' => $build];
    }

    private function passphrase(): string
    {
        $value = rtrim($this->readBoundedFile($this->keyFile, 16, 4096), "\r\n");
        if (strlen($value) < 16) {
            throw new DomainException('The backup key file must contain at least 16 bytes.');
        }
        return $value;
    }

    private function recordEvidence(string $type, string $outcome): void
    {
        $directory = $this->data.'/application-state/operational/assurance';
        $this->makeDirectory($directory, 0700);
        $now = $this->now();
        $this->writeJson($directory.'/'.$type.'.json', [
            'schemaVersion' => 1,
            'type' => $type,
            'source' => 'yenda-docker-v1',
            'evidenceId' => $this->uuidV4(),
            'lastOutcome' => $outcome,
            'lastAttemptAt' => $now,
            'lastSuccessAt' => $outcome === 'success' ? $now : null,
        ], 0640);
    }

    private function uuidV4(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);
        return substr($hex, 0, 8).'-'.substr($hex, 8, 4).'-'.substr($hex, 12, 4).'-'.substr($hex, 16, 4).'-'.substr($hex, 20);
    }

    private function backupId(string $value): string
    {
        if (preg_match(self::BACKUP_PATTERN, $value) !== 1) {
            throw new InvalidArgumentException('Invalid backup identifier.');
        }
        return $value;
    }

    private function backupPath(string $id): string
    {
        return $this->data.'/backups/'.$id;
    }

    private function draftPath(string $id): string
    {
        return $this->data.'/backups/.incomplete-'.$id;
    }

    private function journalPath(): string
    {
        return $this->data.'/.restore-transaction.json';
    }

    private function safeDataPath(string $relative): string
    {
        return $this->data.'/'.$this->safeRelative($relative);
    }

    private function allowedArtifactPath(string $path): bool
    {
        return in_array($path, ['database.sql', 'secrets.bin'], true) || $this->allowedPayloadPath($path);
    }

    private function allowedPayloadPath(string $path): bool
    {
        foreach (self::REQUIRED_TREES as $tree) {
            if ($path === 'payload/'.$tree || str_starts_with($path, 'payload/'.$tree.'/')) {
                return true;
            }
        }
        return false;
    }

    private function allowedDirectoryPath(string $path): bool
    {
        if ($this->allowedPayloadPath($path)) {
            return true;
        }
        foreach (self::REQUIRED_TREES as $tree) {
            if (str_starts_with('payload/'.$tree, $path.'/')) {
                return true;
            }
        }
        return false;
    }

    private function safeRelative(string $relative, string $requiredPrefix = ''): string
    {
        if ($relative === '' || strlen($relative) > 1024 || str_contains($relative, "\0") || str_starts_with($relative, '/') || str_contains($relative, '\\')) {
            throw new DomainException('A backup path is unsafe.');
        }
        $parts = explode('/', $relative);
        if (in_array('', $parts, true) || in_array('.', $parts, true) || in_array('..', $parts, true)) {
            throw new DomainException('A backup path contains traversal.');
        }
        if ($requiredPrefix !== '' && !str_starts_with($relative, $requiredPrefix)) {
            throw new DomainException('A backup path is outside the allowed payload.');
        }
        return $relative;
    }

    private function canonicalDirectory(string $path): string
    {
        $real = realpath($path);
        if (!is_string($real) || !is_dir($real) || is_link($path)) {
            throw new DomainException('The Yenda data root is unavailable or unsafe.');
        }
        return rtrim($real, '/');
    }

    private function readJson(string $path, int $limit): array
    {
        $raw = $this->readBoundedFile($path, 2, $limit);
        $data = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($data)) {
            throw new DomainException('A required JSON record is invalid.');
        }
        return $data;
    }

    private function writeJson(string $path, array $data, int $mode): void
    {
        $json = json_encode($data, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
        $this->writeFile($path, $json, $mode);
    }

    private function writeFile(string $path, string $contents, int $mode): void
    {
        $this->makeDirectory(dirname($path), 0700);
        $temporary = $path.'.part-'.bin2hex(random_bytes(6));
        if (file_put_contents($temporary, $contents, LOCK_EX) !== strlen($contents)) {
            @unlink($temporary);
            throw new RuntimeException('A persistent operations record could not be staged.');
        }
        chmod($temporary, $mode);
        if (!rename($temporary, $path)) {
            @unlink($temporary);
            throw new RuntimeException('A persistent operations record could not be published.');
        }
    }

    private function publishFile(string $source, string $target, int $mode): void
    {
        chmod($source, $mode);
        if (!rename($source, $target)) {
            throw new RuntimeException('A staged operation artifact could not be published.');
        }
    }

    private function readBoundedFile(string $path, int $minimum, int $maximum): string
    {
        if (!is_file($path) || is_link($path)) {
            throw new DomainException('A required operations file is unavailable or unsafe.');
        }
        $size = filesize($path);
        if (!is_int($size) || $size < $minimum || $size > $maximum) {
            throw new DomainException('A required operations file has an invalid size.');
        }
        $contents = file_get_contents($path);
        if (!is_string($contents)) {
            throw new RuntimeException('A required operations file could not be read.');
        }
        return $contents;
    }

    private function makeDirectory(string $path, int $mode): void
    {
        if (is_dir($path)) {
            if (is_link($path)) {
                throw new DomainException('An operations directory must not be a symlink.');
            }
            return;
        }
        if (file_exists($path) || !mkdir($path, $mode, true)) {
            throw new RuntimeException('An operations directory could not be created.');
        }
        chmod($path, $mode);
    }

    private function removeTree(string $path): void
    {
        if (!file_exists($path)) {
            return;
        }
        if (is_link($path) || !is_dir($path) || !str_starts_with(realpath($path) ?: '', $this->data.'/')) {
            throw new DomainException('Refused unsafe operations cleanup.');
        }
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($path, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink() || $item->isFile()) {
                if (!unlink($item->getPathname())) {
                    throw new RuntimeException('Could not remove staged operation data.');
                }
            } elseif (!rmdir($item->getPathname())) {
                throw new RuntimeException('Could not remove staged operation directory.');
            }
        }
        if (!rmdir($path)) {
            throw new RuntimeException('Could not remove the staged operation root.');
        }
    }

    private function now(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format(DATE_ATOM);
    }
}

exit((new YendaDockerOperations())->run($argv));
