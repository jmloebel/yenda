<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** A short-lived, authenticated hand-off from the web role to the DDL role. */
final class DockerSetupRequestStore
{
    public const PROFILE = 'yenda-docker-setup-request-v1';

    public function __construct(
        private readonly DockerInstallationStateStore $installation,
        #[Autowire('%env(string:YENDA_SETUP_SIGNING_KEY_FILE)%')]
        private readonly string $signingKeyFile = '',
    ) {}

    /** @param array<string, mixed> $payload */
    public function create(array $payload): string
    {
        if (is_file($this->installation->requestPath())) {
            throw new \DomainException('A first-run request is already pending.');
        }
        $requestID = bin2hex(random_bytes(16));
        $request = [
            'profile' => self::PROFILE,
            'requestId' => $requestID,
            'createdAt' => (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format(DATE_ATOM),
            'payload' => $payload,
        ];
        $request['signature'] = hash_hmac('sha256', $this->canonical($request), $this->signingKey());
        $encoded = json_encode($request, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
        if (strlen($encoded) > 16_384) {
            throw new \LengthException('First-run request is oversized.');
        }
        $path = $this->installation->requestPath();
        $temporary = $path.'.part-'.bin2hex(random_bytes(8));
        try {
            if (file_put_contents($temporary, $encoded, LOCK_EX) !== strlen($encoded)) {
                throw new \RuntimeException('Could not stage first-run request.');
            }
            @chmod($temporary, 0600);
            if (!@rename($temporary, $path)) {
                throw new \RuntimeException('Could not publish first-run request.');
            }
        } finally {
            if (is_file($temporary)) {
                @unlink($temporary);
            }
        }

        return $requestID;
    }

    /** @return array{profile: string, requestId: string, createdAt: string, payload: array<string, mixed>, signature: string} */
    public function read(): array
    {
        $path = $this->installation->requestPath();
        if (!is_file($path) || is_link($path) || !is_readable($path) || filesize($path) > 16_384) {
            throw new \RuntimeException('First-run request is unavailable.');
        }
        $raw = file_get_contents($path);
        try {
            $request = is_string($raw) ? json_decode($raw, true, 32, JSON_THROW_ON_ERROR) : null;
        } catch (\JsonException $exception) {
            throw new \RuntimeException('First-run request is invalid.', 0, $exception);
        }
        if (!is_array($request)
            || ($request['profile'] ?? null) !== self::PROFILE
            || preg_match('/^[a-f0-9]{32}$/D', (string) ($request['requestId'] ?? '')) !== 1
            || !is_string($request['createdAt'] ?? null)
            || !is_array($request['payload'] ?? null)
            || !is_string($request['signature'] ?? null)
        ) {
            throw new \RuntimeException('First-run request has an invalid shape.');
        }
        $signature = $request['signature'];
        unset($request['signature']);
        $expected = hash_hmac('sha256', $this->canonical($request), $this->signingKey());
        if (preg_match('/^[a-f0-9]{64}$/D', $signature) !== 1 || !hash_equals($expected, $signature)) {
            throw new \RuntimeException('First-run request authentication failed.');
        }
        $request['signature'] = $signature;

        /** @var array{profile: string, requestId: string, createdAt: string, payload: array<string, mixed>, signature: string} $request */
        return $request;
    }

    public function remove(): void
    {
        $path = $this->installation->requestPath();
        if (is_file($path) && !@unlink($path)) {
            throw new \RuntimeException('First-run request could not be removed.');
        }
    }

    /** @param array<string, mixed> $request */
    private function canonical(array $request): string
    {
        return json_encode($request, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    private function signingKey(): string
    {
        if ($this->signingKeyFile === ''
            || !is_file($this->signingKeyFile)
            || is_link($this->signingKeyFile)
            || !is_readable($this->signingKeyFile)
        ) {
            throw new \RuntimeException('First-run request signing key is unavailable.');
        }
        $key = trim((string) file_get_contents($this->signingKeyFile));
        if (preg_match('/^[a-f0-9]{64}$/D', $key) !== 1) {
            throw new \RuntimeException('First-run request signing key is invalid.');
        }

        return $key;
    }
}
