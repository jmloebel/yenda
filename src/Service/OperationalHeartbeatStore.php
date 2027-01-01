<?php

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Small, release-independent evidence store for long-running operational processes.
 *
 * Heartbeats deliberately contain no job identifiers, paths, user data or error
 * messages. They are status evidence only and are never treated as proof of
 * health once they become stale.
 */
final class OperationalHeartbeatStore
{
    private const COMPONENT_PATTERN = '/^[a-z][a-z0-9-]{1,31}$/';
    private const ALLOWED_STATES = ['running', 'succeeded', 'failed', 'stopped'];

    public function __construct(
        #[Autowire('%kernel.project_dir%/var/operational-status')]
        private readonly string $rootDirectory,
    ) {
    }

    public function write(string $component, string $state, array $metrics = []): void
    {
        $this->assertComponent($component);
        if (!in_array($state, self::ALLOWED_STATES, true)) {
            throw new \InvalidArgumentException('Invalid operational heartbeat state.');
        }

        $this->ensureDirectory();
        $record = [
            'component' => $component,
            'state' => $state,
            'observedAt' => (new \DateTimeImmutable())->format(DATE_ATOM),
            'metrics' => $this->sanitizeMetrics($metrics),
        ];
        $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        $path = $this->path($component);
        $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
        if (file_put_contents($temporaryPath, $json, LOCK_EX) === false || !rename($temporaryPath, $path)) {
            @unlink($temporaryPath);
            throw new \RuntimeException('Could not persist operational heartbeat.');
        }
        @chmod($path, 0640);
    }

    /** @return array{component: string, state: string, observedAt: string, metrics: array}|null */
    public function read(string $component): ?array
    {
        $this->assertComponent($component);
        $path = $this->path($component);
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
            || ($record['component'] ?? null) !== $component
            || !in_array($record['state'] ?? null, self::ALLOWED_STATES, true)
            || !is_string($record['observedAt'] ?? null)
            || strtotime($record['observedAt']) === false
        ) {
            return null;
        }

        return [
            'component' => $component,
            'state' => $record['state'],
            'observedAt' => $record['observedAt'],
            'metrics' => is_array($record['metrics'] ?? null) ? $this->sanitizeMetrics($record['metrics']) : [],
        ];
    }

    private function sanitizeMetrics(array $metrics): array
    {
        $safe = [];
        foreach ($metrics as $name => $value) {
            if (!is_string($name) || preg_match('/^[a-z][A-Za-z0-9]{0,31}$/', $name) !== 1) {
                continue;
            }
            if (is_bool($value) || is_int($value) || (is_string($value) && strlen($value) <= 32)) {
                $safe[$name] = $value;
            }
        }

        return $safe;
    }

    private function path(string $component): string
    {
        return rtrim($this->rootDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.$component.'.json';
    }

    private function assertComponent(string $component): void
    {
        if (preg_match(self::COMPONENT_PATTERN, $component) !== 1) {
            throw new \InvalidArgumentException('Invalid operational component name.');
        }
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->rootDirectory) && !mkdir($this->rootDirectory, 0750, true) && !is_dir($this->rootDirectory)) {
            throw new \RuntimeException('Could not create operational heartbeat storage.');
        }
    }
}
