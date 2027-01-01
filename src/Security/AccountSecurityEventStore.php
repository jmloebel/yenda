<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Bounded account-security audit evidence with a deliberately small schema.
 * Passwords, tokens, e-mail addresses, IPs, paths and request data are never
 * accepted by this API and therefore cannot reach the persisted records.
 */
final class AccountSecurityEventStore
{
    public const RETENTION_DAYS = 90;
    private const MAX_FILES = 2000;
    private const ACTIONS = [
        'recovery_requested',
        'recovery_delivered',
        'recovery_delivery_failed',
        'password_changed',
        'password_recovered',
        'mfa_enabled',
        'mfa_disabled',
        'mfa_recovery_codes_regenerated',
        'mfa_recovery_code_used',
        'mfa_sysop_reset',
        'passkey_registered',
        'passkey_removed',
        'passkey_used',
        'passkey_sysop_reset',
    ];
    private const ACTORS = ['self', 'sysop', 'recovery'];
    private const OUTCOMES = ['requested', 'success', 'failure'];

    private readonly string $directory;

    public function __construct(
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
    ) {
        $this->directory = $projectDir.'/var/account-security-events';
    }

    public function record(
        string $action,
        string $actor,
        string $outcome,
        int $userID,
        string $username,
        ?\DateTimeImmutable $now = null,
    ): string {
        $this->assertAllowed($action, self::ACTIONS, 'action');
        $this->assertAllowed($actor, self::ACTORS, 'actor');
        $this->assertAllowed($outcome, self::OUTCOMES, 'outcome');
        if ($userID <= 0 || trim($username) === '') {
            throw new \InvalidArgumentException('Invalid account-security event subject.');
        }

        $now ??= new \DateTimeImmutable();
        $eventID = bin2hex(random_bytes(16));
        $record = [
            'schemaVersion' => 1,
            'eventID' => $eventID,
            'occurredAt' => $now->format(DATE_ATOM),
            'action' => $action,
            'actor' => $actor,
            'outcome' => $outcome,
            'userID' => $userID,
            'username' => mb_substr(trim($username), 0, 255),
        ];

        $this->ensureDirectory();
        $utc = $now->setTimezone(new \DateTimeZone('UTC'));
        $path = $this->directory.'/'.$utc->format('Ymd\THis.u\Z').'-'.$eventID.'.json';
        $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
        try {
            $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if (file_put_contents($temporaryPath, $json, LOCK_EX) === false || !@rename($temporaryPath, $path)) {
                throw new \RuntimeException('Could not persist account-security audit evidence.');
            }
            @chmod($path, 0640);
        } catch (\Throwable $exception) {
            @unlink($temporaryPath);
            throw $exception;
        }
        $this->cleanup($now);

        return $eventID;
    }

    /** @return array{available: bool, retentionDays: int, total: int, truncated: bool, items: list<array>} */
    public function readRecent(int $limit = 100, ?\DateTimeImmutable $now = null): array
    {
        $limit = max(1, min(self::MAX_FILES, $limit));
        $now ??= new \DateTimeImmutable();
        $result = [
            'available' => is_dir($this->directory)
                ? is_readable($this->directory) && is_writable($this->directory)
                : true,
            'retentionDays' => self::RETENTION_DAYS,
            'total' => 0,
            'truncated' => false,
            'items' => [],
        ];
        if (!is_dir($this->directory)) {
            return $result;
        }
        if (!$result['available']) {
            return $result;
        }

        $cutoff = $now->modify('-'.self::RETENTION_DAYS.' days')->getTimestamp();
        $paths = glob($this->directory.'/*.json') ?: [];
        rsort($paths, SORT_STRING);
        foreach ($paths as $path) {
            $record = $this->readRecord($path);
            if ($record === null) {
                continue;
            }
            $timestamp = strtotime($record['occurredAt']);
            if ($timestamp === false || $timestamp < $cutoff) {
                continue;
            }
            ++$result['total'];
            if (count($result['items']) < $limit) {
                $result['items'][] = $record;
            }
        }
        $result['truncated'] = $result['total'] > count($result['items']);

        return $result;
    }

    private function readRecord(string $path): ?array
    {
        $contents = @file_get_contents($path);
        if (!is_string($contents) || $contents === '') {
            return null;
        }
        try {
            $record = json_decode($contents, true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }
        if (!is_array($record)
            || ($record['schemaVersion'] ?? null) !== 1
            || !is_string($record['eventID'] ?? null)
            || preg_match('/^[a-f0-9]{32}$/D', $record['eventID']) !== 1
            || !$this->isOccurredAt($record['occurredAt'] ?? null)
            || !in_array($record['action'] ?? null, self::ACTIONS, true)
            || !in_array($record['actor'] ?? null, self::ACTORS, true)
            || !in_array($record['outcome'] ?? null, self::OUTCOMES, true)
            || !is_int($record['userID'] ?? null)
            || $record['userID'] <= 0
            || !is_string($record['username'] ?? null)
            || trim($record['username']) === ''
        ) {
            return null;
        }

        return [
            'eventID' => $record['eventID'],
            'occurredAt' => $record['occurredAt'],
            'action' => $record['action'],
            'actor' => $record['actor'],
            'outcome' => $record['outcome'],
            'userID' => $record['userID'],
            'username' => $record['username'],
        ];
    }

    private function cleanup(\DateTimeImmutable $now): void
    {
        $paths = glob($this->directory.'/*.json') ?: [];
        rsort($paths, SORT_STRING);
        $cutoff = $now->modify('-'.self::RETENTION_DAYS.' days')->getTimestamp();
        foreach ($paths as $index => $path) {
            $record = $this->readRecord($path);
            $timestamp = $record === null ? false : strtotime($record['occurredAt']);
            if ($index >= self::MAX_FILES || $timestamp === false || $timestamp < $cutoff) {
                @unlink($path);
            }
        }
    }

    private function isOccurredAt(mixed $value): bool
    {
        if (!is_string($value)) {
            return false;
        }
        $date = \DateTimeImmutable::createFromFormat(DATE_ATOM, $value);

        return $date !== false && $date->format(DATE_ATOM) === $value;
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Account-security audit directory is unavailable.');
        }
        if (!is_readable($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Account-security audit directory is unavailable.');
        }
    }

    private function assertAllowed(string $value, array $allowed, string $name): void
    {
        if (!in_array($value, $allowed, true)) {
            throw new \InvalidArgumentException('Invalid account-security event '.$name.'.');
        }
    }
}
