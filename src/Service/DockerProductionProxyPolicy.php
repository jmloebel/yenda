<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Fail-closed trust boundary for the one supported host HTTPS proxy shape. */
final class DockerProductionProxyPolicy
{
    public function __construct(
        #[Autowire('%env(string:YENDA_CANONICAL_ORIGIN)%')]
        private readonly string $canonicalOrigin,
        #[Autowire('%env(string:YENDA_PUBLICATION_ORIGIN)%')]
        private readonly string $publicationOrigin,
        #[Autowire('%env(string:YENDA_HTTP_BIND)%')]
        private readonly string $httpBind,
        #[Autowire('%env(string:YENDA_TRUSTED_PROXIES)%')]
        private readonly string $trustedProxies,
    ) {}

    /** @return array{ok: bool, message: string} */
    public function check(): array
    {
        $origin = rtrim(strtolower(trim($this->canonicalOrigin)), '/');
        if (parse_url($origin, PHP_URL_SCHEME) !== 'https') {
            return ['ok' => true, 'message' => 'not required for loopback HTTP evaluation'];
        }
        $publication = rtrim(strtolower(trim($this->publicationOrigin)), '/');
        $bind = strtolower(trim(trim($this->httpBind), '[]'));
        $proxies = array_values(array_filter(
            array_map('trim', explode(',', $this->trustedProxies)),
            static fn (string $value): bool => $value !== '',
        ));
        $ok = in_array($bind, ['localhost', '127.0.0.1', '::1'], true)
            && in_array('REMOTE_ADDR', $proxies, true)
            && hash_equals($origin, $publication);

        return [
            'ok' => $ok,
            'message' => $ok
                ? 'loopback-only origin with explicit immediate-proxy trust'
                : 'HTTPS requires loopback binding, REMOTE_ADDR as the immediate trusted proxy and a matching Publication origin.',
        ];
    }
}
