<?php

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Read-only projection and narrow CLI writer for independently verified
 * backup, restore-drill and media-fixity evidence.
 *
 * A configured source identifier and a valid, recent success record are both
 * required before a check can be healthy. File existence alone is never proof
 * of a successful operational procedure.
 */
final class OperationalAssuranceEvidenceStore
{
    public const TYPES = ['backup', 'restoreDrill', 'mediaFixity'];

    private const SOURCE_PATTERN = '/^[a-z0-9][a-z0-9._-]{0,63}$/';
    private const EVIDENCE_ID_PATTERN = '/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/';
    private const OBSERVED_AT_PATTERN = '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/';
    private const ALLOWED_OUTCOMES = ['success', 'failure'];
    private const FUTURE_TOLERANCE_SECONDS = 300;
    private const MAX_RECORD_BYTES = 4096;
    private const MAX_AGE_SECONDS = [
        'backup' => 172800,
        'restoreDrill' => 10368000,
        'mediaFixity' => 3024000,
    ];
    private const CHECK_IDS = [
        'backup' => 'backupEvidence',
        'restoreDrill' => 'restoreDrillEvidence',
        'mediaFixity' => 'mediaFixityEvidence',
    ];

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/operational-assurance')]
        private readonly string $rootDirectory,
        #[Autowire('%env(string:YENDA_OPERATIONAL_BACKUP_SOURCE)%')]
        private readonly string $backupSource = '',
        #[Autowire('%env(string:YENDA_OPERATIONAL_RESTORE_DRILL_SOURCE)%')]
        private readonly string $restoreDrillSource = '',
        #[Autowire('%env(string:YENDA_OPERATIONAL_MEDIA_FIXITY_SOURCE)%')]
        private readonly string $mediaFixitySource = '',
    ) {
    }

    /** @return list<array> */
    public function checks(?\DateTimeImmutable $now = null): array
    {
        $now ??= new \DateTimeImmutable();

        return array_map(fn (string $type): array => $this->check($type, $now), self::TYPES);
    }

    public function check(string $type, ?\DateTimeImmutable $now = null): array
    {
        $this->assertType($type);
        $now ??= new \DateTimeImmutable();
        $source = trim($this->configuredSource($type));
        $base = [
            'id' => self::CHECK_IDS[$type],
            'state' => 'unknown',
            'required' => false,
            'configured' => $source !== '',
            'observedAt' => null,
            'ageSeconds' => null,
            'evidence' => $source === '' ? 'not_configured' : 'missing',
            'data' => [],
        ];
        if ($source === '') {
            return $base;
        }
        if (!self::isSourceId($source)) {
            $base['evidence'] = 'invalid_configuration';

            return $base;
        }

        $base['data'] = [
            'source' => $source,
            'maxAgeSeconds' => self::MAX_AGE_SECONDS[$type],
            'lastAttemptAt' => null,
            'lastOutcome' => null,
        ];
        $path = $this->path($type);
        if (!is_file($path) || !is_readable($path)) {
            return $base;
        }
        $record = $this->readRecord($type, $source);
        if ($record === null) {
            $base['evidence'] = 'invalid';

            return $base;
        }

        $attemptTimestamp = strtotime($record['lastAttemptAt']);
        $successTimestamp = $record['lastSuccessAt'] === null ? false : strtotime($record['lastSuccessAt']);
        if ($attemptTimestamp === false
            || $attemptTimestamp > $now->getTimestamp() + self::FUTURE_TOLERANCE_SECONDS
            || ($successTimestamp !== false && $successTimestamp > $now->getTimestamp() + self::FUTURE_TOLERANCE_SECONDS)
        ) {
            $base['evidence'] = 'invalid';

            return $base;
        }

        $base['data']['lastAttemptAt'] = $record['lastAttemptAt'];
        $base['data']['lastOutcome'] = $record['lastOutcome'];
        if ($successTimestamp !== false) {
            $base['observedAt'] = $record['lastSuccessAt'];
            $base['ageSeconds'] = max(0, $now->getTimestamp() - $successTimestamp);
        }

        if ($record['lastOutcome'] === 'failure') {
            $base['state'] = 'degraded';
            $base['evidence'] = 'failed';

            return $base;
        }
        if ($successTimestamp === false) {
            $base['evidence'] = 'invalid';

            return $base;
        }

        $base['state'] = $base['ageSeconds'] <= self::MAX_AGE_SECONDS[$type] ? 'healthy' : 'degraded';
        $base['evidence'] = $base['state'] === 'healthy' ? 'recent' : 'stale';

        return $base;
    }

    /**
     * Records an outcome reported by an independently completed operator job.
     * This method does not run or verify a backup, restore or fixity scan.
     */
    public function record(string $type, string $outcome, ?\DateTimeImmutable $now = null): array
    {
        $this->assertType($type);
        if (!in_array($outcome, self::ALLOWED_OUTCOMES, true)) {
            throw new \InvalidArgumentException('Invalid operational assurance outcome.');
        }
        $source = trim($this->configuredSource($type));
        if (!self::isSourceId($source)) {
            throw new \LogicException('Operational assurance source is not explicitly and safely configured.');
        }
        $now ??= new \DateTimeImmutable();
        $observedAt = $now->format(DATE_ATOM);
        $this->ensureDirectory();
        $path = $this->path($type);
        $lock = fopen($path.'.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX)) {
            if (is_resource($lock)) {
                fclose($lock);
            }
            throw new \RuntimeException('Could not lock operational assurance evidence.');
        }
        @chmod($path.'.lock', 0640);
        try {
            $previous = $this->readRecord($type, $source);
            $record = [
                'schemaVersion' => 1,
                'type' => $type,
                'source' => $source,
                'evidenceId' => self::createEvidenceId(),
                'lastOutcome' => $outcome,
                'lastAttemptAt' => $observedAt,
                'lastSuccessAt' => $outcome === 'success' ? $observedAt : ($previous['lastSuccessAt'] ?? null),
            ];
            $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
            $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
            if (file_put_contents($temporaryPath, $json, LOCK_EX) === false || !rename($temporaryPath, $path)) {
                @unlink($temporaryPath);
                throw new \RuntimeException('Could not persist operational assurance evidence.');
            }
            @chmod($path, 0640);
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }

        return $record;
    }

    public static function isSourceId(mixed $value): bool
    {
        return is_string($value) && preg_match(self::SOURCE_PATTERN, $value) === 1;
    }

    private function readRecord(string $type, string $source): ?array
    {
        $path = $this->path($type);
        $size = is_file($path) ? filesize($path) : false;
        if (!is_int($size) || $size < 2 || $size > self::MAX_RECORD_BYTES || !is_readable($path)) {
            return null;
        }
        $contents = file_get_contents($path);
        if (!is_string($contents) || $contents === '') {
            return null;
        }
        try {
            $record = json_decode($contents, true, flags: JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }
        if (!is_array($record)
            || ($record['schemaVersion'] ?? null) !== 1
            || ($record['type'] ?? null) !== $type
            || ($record['source'] ?? null) !== $source
            || preg_match(self::EVIDENCE_ID_PATTERN, $record['evidenceId'] ?? '') !== 1
            || !in_array($record['lastOutcome'] ?? null, self::ALLOWED_OUTCOMES, true)
            || !self::isObservedAt($record['lastAttemptAt'] ?? null)
            || (($record['lastSuccessAt'] ?? null) !== null && !self::isObservedAt($record['lastSuccessAt']))
        ) {
            return null;
        }
        $attemptTimestamp = strtotime($record['lastAttemptAt']);
        $successTimestamp = ($record['lastSuccessAt'] ?? null) === null ? false : strtotime($record['lastSuccessAt']);
        if (($record['lastOutcome'] === 'success' && $record['lastSuccessAt'] !== $record['lastAttemptAt'])
            || ($record['lastOutcome'] === 'failure' && $successTimestamp !== false && $successTimestamp > $attemptTimestamp)
        ) {
            return null;
        }

        return [
            'lastOutcome' => $record['lastOutcome'],
            'lastAttemptAt' => $record['lastAttemptAt'],
            'lastSuccessAt' => $record['lastSuccessAt'] ?? null,
        ];
    }

    private static function isObservedAt(mixed $value): bool
    {
        if (!is_string($value) || preg_match(self::OBSERVED_AT_PATTERN, $value) !== 1) {
            return false;
        }
        $date = \DateTimeImmutable::createFromFormat(DATE_ATOM, $value);

        return $date !== false && $date->format(DATE_ATOM) === $value;
    }

    private static function createEvidenceId(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);

        return substr($hex, 0, 8).'-'.substr($hex, 8, 4).'-'.substr($hex, 12, 4).'-'.substr($hex, 16, 4).'-'.substr($hex, 20);
    }

    private function configuredSource(string $type): string
    {
        return match ($type) {
            'backup' => $this->backupSource,
            'restoreDrill' => $this->restoreDrillSource,
            'mediaFixity' => $this->mediaFixitySource,
        };
    }

    private function path(string $type): string
    {
        return rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.$type.'.json';
    }

    private function assertType(string $type): void
    {
        if (!in_array($type, self::TYPES, true)) {
            throw new \InvalidArgumentException('Invalid operational assurance type.');
        }
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->rootDirectory) && !mkdir($this->rootDirectory, 0750, true) && !is_dir($this->rootDirectory)) {
            throw new \RuntimeException('Could not create operational assurance storage.');
        }
    }
}
