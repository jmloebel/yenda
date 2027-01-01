<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Immutable-publication origin; deliberately independent of live IIIF origin. */
final class PublicationOrigin
{
    private ?string $resolved = null;

    public function __construct(
        #[Autowire('%env(string:YENDA_PUBLICATION_ORIGIN)%')]
        private readonly string $configuredOrigin,
        #[Autowire('%kernel.environment%')]
        private readonly string $environment,
    ) {
    }

    public function get(): string
    {
        if ($this->resolved !== null) {
            return $this->resolved;
        }
        $origin = trim($this->configuredOrigin);
        if ($origin === '' || strlen($origin) > 2048 || filter_var($origin, FILTER_VALIDATE_URL) === false) {
            throw new \RuntimeException('The publication origin is unavailable.');
        }
        $parts = parse_url($origin);
        if (!is_array($parts)
            || !is_string($parts['scheme'] ?? null)
            || !is_string($parts['host'] ?? null)
            || trim((string) $parts['host']) === ''
            || isset($parts['user']) || isset($parts['pass'])
            || isset($parts['query']) || isset($parts['fragment'])
            || !in_array((string) ($parts['path'] ?? ''), ['', '/'], true)
        ) {
            throw new \RuntimeException('The publication origin is invalid.');
        }
        $scheme = strtolower((string) $parts['scheme']);
        $host = strtolower((string) $parts['host']);
        $isLoopbackDevelopment = in_array($this->environment, ['dev', 'test'], true)
            && $scheme === 'http'
            && in_array($host, ['localhost', '127.0.0.1'], true);
        if ($scheme !== 'https' && !$isLoopbackDevelopment) {
            throw new \RuntimeException('The publication origin requires HTTPS.');
        }
        $port = $parts['port'] ?? null;
        if ($port !== null && (!is_int($port) || $port < 1 || $port > 65535)) {
            throw new \RuntimeException('The publication origin port is invalid.');
        }
        if ($scheme === 'https' && $port === 443) {
            $port = null;
        }
        if ($scheme === 'http' && $port === 80) {
            $port = null;
        }
        $canonical = $scheme.'://'.$host.($port === null ? '' : ':'.$port);
        if ($this->environment === 'prod' && $canonical !== $origin && $canonical.'/' !== $origin) {
            throw new \RuntimeException('The production publication origin must use canonical normalized form.');
        }

        return $this->resolved = $canonical;
    }
}
