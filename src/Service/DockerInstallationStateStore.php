<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Server-authoritative, secret-free first-run state shared by web and setup
 * containers. All transitions are serialized by the persistent setup lock.
 */
final class DockerInstallationStateStore
{
    public const PROFILE = 'yenda-docker-installation-state-v1';
    public const UNPROVISIONED = 'UNPROVISIONED';
    public const CLAIMABLE = 'CLAIMABLE';
    public const PROVISIONING = 'PROVISIONING';
    public const READY = 'READY';
    public const RECOVERY_REQUIRED = 'RECOVERY_REQUIRED';
    public const INCOMPATIBLE = 'INCOMPATIBLE';

    private const STATES = [
        self::UNPROVISIONED,
        self::CLAIMABLE,
        self::PROVISIONING,
        self::READY,
        self::RECOVERY_REQUIRED,
        self::INCOMPATIBLE,
    ];

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/installation')]
        private readonly string $directory,
    ) {}

    /** @return array<string, mixed> */
    public function read(): array
    {
        $path = $this->statePath();
        if (!is_file($path) || is_link($path) || !is_readable($path)) {
            return ['profile' => self::PROFILE, 'state' => self::UNPROVISIONED];
        }
        $raw = file_get_contents($path);
        if (!is_string($raw) || strlen($raw) > 16_384) {
            return ['profile' => self::PROFILE, 'state' => self::INCOMPATIBLE, 'failureCode' => 'invalid_installation_state'];
        }
        try {
            $state = json_decode($raw, true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return ['profile' => self::PROFILE, 'state' => self::INCOMPATIBLE, 'failureCode' => 'invalid_installation_state'];
        }
        if (!is_array($state)
            || ($state['profile'] ?? null) !== self::PROFILE
            || !is_string($state['state'] ?? null)
            || !in_array($state['state'], self::STATES, true)
        ) {
            return ['profile' => self::PROFILE, 'state' => self::INCOMPATIBLE, 'failureCode' => 'invalid_installation_state'];
        }

        return $state;
    }

    /** @param array<string, mixed> $state */
    public function write(array $state): void
    {
        if (($state['profile'] ?? null) !== self::PROFILE
            || !is_string($state['state'] ?? null)
            || !in_array($state['state'], self::STATES, true)
            || $this->containsSecretField($state)
        ) {
            throw new \InvalidArgumentException('Invalid or secret-bearing Docker installation state.');
        }
        $this->ensureDirectory();
        $state['updatedAt'] = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format(DATE_ATOM);
        $encoded = json_encode($state, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
        if (strlen($encoded) > 16_384) {
            throw new \LengthException('Docker installation state is oversized.');
        }
        $temporary = $this->statePath().'.part-'.bin2hex(random_bytes(8));
        try {
            if (file_put_contents($temporary, $encoded, LOCK_EX) !== strlen($encoded)) {
                throw new \RuntimeException('Could not stage Docker installation state.');
            }
            @chmod($temporary, 0600);
            if (!@rename($temporary, $this->statePath())) {
                throw new \RuntimeException('Could not publish Docker installation state.');
            }
        } finally {
            if (is_file($temporary)) {
                @unlink($temporary);
            }
        }
    }

    /** @template T @param callable(): T $operation @return T */
    public function locked(callable $operation): mixed
    {
        $this->ensureDirectory();
        $handle = @fopen($this->directory.'/setup.lock', 'c+');
        if (!is_resource($handle)) {
            throw new \RuntimeException('Docker setup lock is unavailable.');
        }
        @chmod($this->directory.'/setup.lock', 0600);
        try {
            if (!flock($handle, LOCK_EX)) {
                throw new \RuntimeException('Docker setup lock could not be acquired.');
            }

            return $operation();
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }

    public function requestPath(): string
    {
        return $this->directory.'/setup-request.json';
    }

    public function directory(): string
    {
        return $this->directory;
    }

    private function statePath(): string
    {
        return $this->directory.'/state.json';
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) || is_link($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Docker installation state directory is unavailable.');
        }
    }

    /** @param array<string|int, mixed> $value */
    private function containsSecretField(array $value): bool
    {
        foreach ($value as $key => $item) {
            if (is_string($key) && preg_match('/password|secret|proof|token|hash|salt/i', $key) === 1) {
                return true;
            }
            if (is_array($item) && $this->containsSecretField($item)) {
                return true;
            }
        }

        return false;
    }
}
