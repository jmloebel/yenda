<?php

declare(strict_types=1);

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\Request;

final class DockerSetupAccessGate
{
    public function __construct(
        #[Autowire('%env(string:YENDA_CANONICAL_ORIGIN)%')]
        private readonly string $canonicalOrigin,
        #[Autowire('%env(string:YENDA_HTTP_BIND)%')]
        private readonly string $httpBind = '127.0.0.1',
        #[Autowire('%env(string:YENDA_SETUP_PROOF_FILE)%')]
        private readonly string $proofFile = '',
    ) {}

    /** @return array{allowed: bool, proofRequired: bool, error: ?string} */
    public function authorize(Request $request, mixed $proof): array
    {
        $configured = $this->normalizedConfiguredOrigin();
        if ($configured === null) {
            return ['allowed' => false, 'proofRequired' => true, 'error' => 'canonical_origin_invalid'];
        }
        $origin = $request->headers->get('Origin');
        if (!is_string($origin) || !hash_equals($configured, rtrim(strtolower($origin), '/'))) {
            return ['allowed' => false, 'proofRequired' => $this->proofRequired($request), 'error' => 'origin_rejected'];
        }
        $proofRequired = $this->proofRequired($request);
        if (!$proofRequired) {
            return ['allowed' => true, 'proofRequired' => false, 'error' => null];
        }
        if (parse_url($configured, PHP_URL_SCHEME) !== 'https') {
            return ['allowed' => false, 'proofRequired' => true, 'error' => 'https_required'];
        }
        if (!is_string($proof) || preg_match('/^[a-f0-9]{64}$/D', $proof) !== 1) {
            return ['allowed' => false, 'proofRequired' => true, 'error' => 'setup_proof_invalid'];
        }
        $expected = $this->readProof();
        if ($expected === null || !hash_equals($expected, $proof)) {
            return ['allowed' => false, 'proofRequired' => true, 'error' => 'setup_proof_invalid'];
        }

        return ['allowed' => true, 'proofRequired' => true, 'error' => null];
    }

    public function proofRequired(Request $request): bool
    {
        $configured = $this->normalizedConfiguredOrigin();
        if ($configured === null) { return true; }
        $configuredHost = (string) parse_url($configured, PHP_URL_HOST);

        return !$this->isLoopbackHost($configuredHost)
            || !$this->isLoopbackHost($request->getHost())
            || !$this->isLoopbackBind($this->httpBind);
    }

    private function normalizedConfiguredOrigin(): ?string
    {
        $origin = rtrim(strtolower(trim($this->canonicalOrigin)), '/');
        $parts = parse_url($origin);
        if (!is_array($parts)
            || !in_array($parts['scheme'] ?? null, ['http', 'https'], true)
            || !is_string($parts['host'] ?? null)
            || ($parts['host'] ?? '') === ''
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['path'])
            || isset($parts['query'])
            || isset($parts['fragment'])
        ) {
            return null;
        }

        return $origin;
    }

    private function isLoopbackHost(string $host): bool
    {
        $host = strtolower(trim($host, '[]'));

        return $host === 'localhost' || $host === '127.0.0.1' || $host === '::1';
    }

    private function isLoopbackBind(string $bind): bool
    {
        return $this->isLoopbackHost($bind);
    }

    private function readProof(): ?string
    {
        if ($this->proofFile === '' || !is_file($this->proofFile) || is_link($this->proofFile) || !is_readable($this->proofFile)) {
            return null;
        }
        $proof = trim((string) file_get_contents($this->proofFile));

        return preg_match('/^[a-f0-9]{64}$/D', $proof) === 1 ? $proof : null;
    }
}
