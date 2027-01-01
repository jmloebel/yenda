<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Validates the configured installation origin used in private live IIIF IDs.
 * Incoming Host and forwarding headers are deliberately never consulted.
 */
final class IiifCanonicalOrigin
{
    private ?string $resolvedOrigin = null;

    public function __construct(
        #[Autowire('%env(string:YENDA_CANONICAL_ORIGIN)%')]
        private readonly string $configuredOrigin,
        #[Autowire('%kernel.environment%')]
        private readonly string $environment,
    ) {
    }

    public function get(): string
    {
        if ($this->resolvedOrigin !== null) {
            return $this->resolvedOrigin;
        }

        $origin = trim($this->configuredOrigin);
        if ($origin === '' || filter_var($origin, FILTER_VALIDATE_URL) === false) {
            throw new \RuntimeException('The canonical runtime origin is unavailable.');
        }

        $parts = parse_url($origin);
        if (!is_array($parts)
            || !is_string($parts['scheme'] ?? null)
            || !is_string($parts['host'] ?? null)
            || ($parts['host'] ?? '') === ''
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['query'])
            || isset($parts['fragment'])
            || !in_array((string) ($parts['path'] ?? ''), ['', '/'], true)
        ) {
            throw new \RuntimeException('The canonical runtime origin is invalid.');
        }

        $scheme = strtolower($parts['scheme']);
        $host = strtolower($parts['host']);
        $isDevelopment = in_array($this->environment, ['dev', 'test'], true);
        $isExplicitLoopbackHttp = $isDevelopment
            && $scheme === 'http'
            && in_array($host, ['localhost', '127.0.0.1'], true);
        if ($scheme !== 'https' && !$isExplicitLoopbackHttp) {
            throw new \RuntimeException('The canonical runtime origin requires HTTPS.');
        }

        $port = $parts['port'] ?? null;
        if ($port !== null && (!is_int($port) || $port < 1 || $port > 65535)) {
            throw new \RuntimeException('The canonical runtime origin port is invalid.');
        }

        $this->resolvedOrigin = $scheme.'://'.$host.($port === null ? '' : ':'.$port);

        return $this->resolvedOrigin;
    }
}
