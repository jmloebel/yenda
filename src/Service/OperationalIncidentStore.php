<?php

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Bounded, file-backed operational evidence containing only allow-listed data.
 *
 * Incident messages, exception classes, stack traces, request paths/payloads,
 * users, filenames and domain data are intentionally outside this contract.
 */
final class OperationalIncidentStore
{
    public const RETENTION_DAYS = 7;
    private const MAX_FILES = 500;
    private const CORRELATION_PATTERN = '/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/';
    private const OCCURRED_AT_PATTERN = '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/';
    private const CATEGORIES = [
        'application',
        'database',
        'resource',
        'exportPublication',
        'exportPetal',
    ];
    private const SEVERITIES = ['warning', 'error', 'critical'];
    private const SOURCES = ['request', 'background'];

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/operational-incidents')]
        private readonly string $rootDirectory,
    ) {
    }

    public function record(
        string $category,
        string $severity,
        string $source,
        ?int $projectId = null,
        ?int $statusCode = null,
        ?string $correlationId = null,
        ?\DateTimeImmutable $now = null,
    ): string {
        $this->assertAllowed($category, self::CATEGORIES, 'category');
        $this->assertAllowed($severity, self::SEVERITIES, 'severity');
        $this->assertAllowed($source, self::SOURCES, 'source');
        if ($projectId !== null && $projectId <= 0) {
            throw new \InvalidArgumentException('Invalid operational incident project.');
        }
        if ($statusCode !== null && ($statusCode < 100 || $statusCode > 599)) {
            throw new \InvalidArgumentException('Invalid operational incident status.');
        }

        $correlationId ??= self::createCorrelationId();
        if (!self::isCorrelationId($correlationId)) {
            throw new \InvalidArgumentException('Invalid operational correlation identifier.');
        }
        $now ??= new \DateTimeImmutable();
        $observedAt = $now->format(DATE_ATOM);
        $record = [
            'schemaVersion' => 1,
            'correlationId' => $correlationId,
            'category' => $category,
            'severity' => $severity,
            'source' => $source,
            'occurredAt' => $observedAt,
            'projectId' => $projectId,
            'statusCode' => $statusCode,
        ];

        $this->ensureDirectory();
        $utc = $now->setTimezone(new \DateTimeZone('UTC'));
        $filename = $utc->format('Ymd\THis.u\Z').'-'.$correlationId.'.json';
        $path = rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.$filename;
        $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
        $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        if (file_put_contents($temporaryPath, $json, LOCK_EX) === false || !rename($temporaryPath, $path)) {
            @unlink($temporaryPath);
            throw new \RuntimeException('Could not persist operational incident evidence.');
        }
        @chmod($path, 0640);
        $this->cleanup($now);

        return $correlationId;
    }

    /**
     * Read-only status projection. No cleanup or file mutation occurs here.
     *
     * @return array{available: bool, retentionDays: int, total: int, truncated: bool, items: list<array>}
     */
    public function readRecent(
        ?int $projectId = null,
        int $limit = 12,
        ?\DateTimeImmutable $now = null,
    ): array {
        if ($projectId !== null && $projectId <= 0) {
            throw new \InvalidArgumentException('Invalid operational incident project.');
        }
        $limit = max(1, min(50, $limit));
        $now ??= new \DateTimeImmutable();
        $empty = [
            'available' => $this->storageAvailable(),
            'retentionDays' => self::RETENTION_DAYS,
            'total' => 0,
            'truncated' => false,
            'items' => [],
        ];
        if (!is_dir($this->rootDirectory)) {
            return $empty;
        }
        if (!is_readable($this->rootDirectory) || !is_writable($this->rootDirectory)) {
            $empty['available'] = false;

            return $empty;
        }

        $cutoff = $now->modify('-'.self::RETENTION_DAYS.' days')->getTimestamp();
        $paths = glob(rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.'*.json');
        $paths = is_array($paths) ? $paths : [];
        rsort($paths, SORT_STRING);
        $items = [];
        $total = 0;
        foreach ($paths as $path) {
            $record = $this->readRecord($path);
            if ($record === null) {
                continue;
            }
            $occurredTimestamp = strtotime($record['occurredAt']);
            if ($occurredTimestamp === false || $occurredTimestamp < $cutoff) {
                continue;
            }
            if ($projectId !== null && $record['projectId'] !== $projectId) {
                continue;
            }
            ++$total;
            if (count($items) >= $limit) {
                continue;
            }
            $record['ageSeconds'] = max(0, $now->getTimestamp() - $occurredTimestamp);
            $items[] = $record;
        }

        return [
            'available' => true,
            'retentionDays' => self::RETENTION_DAYS,
            'total' => $total,
            'truncated' => $total > count($items),
            'items' => $items,
        ];
    }

    public static function createCorrelationId(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);

        return substr($hex, 0, 8).'-'.substr($hex, 8, 4).'-'.substr($hex, 12, 4).'-'.substr($hex, 16, 4).'-'.substr($hex, 20);
    }

    public static function isCorrelationId(mixed $value): bool
    {
        return is_string($value) && preg_match(self::CORRELATION_PATTERN, $value) === 1;
    }

    private function readRecord(string $path): ?array
    {
        if (!is_file($path) || !is_readable($path)) {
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
            || !self::isCorrelationId($record['correlationId'] ?? null)
            || !in_array($record['category'] ?? null, self::CATEGORIES, true)
            || !in_array($record['severity'] ?? null, self::SEVERITIES, true)
            || !in_array($record['source'] ?? null, self::SOURCES, true)
            || !self::isOccurredAt($record['occurredAt'] ?? null)
        ) {
            return null;
        }
        $projectId = is_int($record['projectId'] ?? null) && $record['projectId'] > 0 ? $record['projectId'] : null;
        $statusCode = is_int($record['statusCode'] ?? null)
            && $record['statusCode'] >= 100
            && $record['statusCode'] <= 599
            ? $record['statusCode']
            : null;

        return [
            'correlationId' => $record['correlationId'],
            'category' => $record['category'],
            'severity' => $record['severity'],
            'source' => $record['source'],
            'occurredAt' => $record['occurredAt'],
            'projectId' => $projectId,
            'statusCode' => $statusCode,
        ];
    }

    private function cleanup(\DateTimeImmutable $now): void
    {
        $paths = glob(rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.'*.json');
        $paths = is_array($paths) ? $paths : [];
        rsort($paths, SORT_STRING);
        $cutoff = $now->modify('-'.self::RETENTION_DAYS.' days')->getTimestamp();
        foreach ($paths as $index => $path) {
            $record = $this->readRecord($path);
            $recordedAt = $record === null ? false : strtotime($record['occurredAt']);
            $retentionTimestamp = $recordedAt === false ? filemtime($path) : $recordedAt;
            if ($index >= self::MAX_FILES || ($retentionTimestamp !== false && $retentionTimestamp < $cutoff)) {
                @unlink($path);
            }
        }
    }

    private static function isOccurredAt(mixed $value): bool
    {
        if (!is_string($value) || preg_match(self::OCCURRED_AT_PATTERN, $value) !== 1) {
            return false;
        }
        $date = \DateTimeImmutable::createFromFormat(DATE_ATOM, $value);

        return $date !== false && $date->format(DATE_ATOM) === $value;
    }

    private function storageAvailable(): bool
    {
        if (is_dir($this->rootDirectory)) {
            return is_readable($this->rootDirectory) && is_writable($this->rootDirectory);
        }
        $parent = dirname($this->rootDirectory);

        return is_dir($parent) && is_readable($parent) && is_writable($parent);
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->rootDirectory) && !mkdir($this->rootDirectory, 0750, true) && !is_dir($this->rootDirectory)) {
            throw new \RuntimeException('Could not create operational incident storage.');
        }
    }

    private function assertAllowed(string $value, array $allowed, string $field): void
    {
        if (!in_array($value, $allowed, true)) {
            throw new \InvalidArgumentException('Invalid operational incident '.$field.'.');
        }
    }
}
