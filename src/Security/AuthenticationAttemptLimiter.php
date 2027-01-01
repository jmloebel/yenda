<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class AuthenticationAttemptLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.authentication_client')]
        private readonly RateLimiterFactoryInterface $clientLimiter,
        #[Autowire(service: 'limiter.authentication_identity')]
        private readonly RateLimiterFactoryInterface $identityLimiter,
        #[Autowire(service: 'limiter.authentication_credential_burst')]
        private readonly RateLimiterFactoryInterface $credentialBurstLimiter,
    ) {
    }

    public function getRetryAfter(string $clientIdentifier, string $username): int
    {
        $limits = $this->inspect($clientIdentifier, $username);

        return max(
            $this->retryAfterForExhaustedLimit($limits['client']),
            $this->retryAfterForExhaustedLimit($limits['identity']),
        );
    }

    public function registerFailure(string $clientIdentifier, string $username, string $credentialFingerprint): int
    {
        $retryAfter = $this->getRetryAfter($clientIdentifier, $username);
        if ($retryAfter > 0) {
            return $retryAfter;
        }

        $burstLimit = $this->credentialBurstLimiter
            ->create($this->credentialBurstKey($clientIdentifier, $username, $credentialFingerprint))
            ->consume();
        if (!$burstLimit->isAccepted()) {
            return 0;
        }

        $limits = [
            $this->clientLimiter->create($this->clientKey($clientIdentifier))->consume(),
            $this->identityLimiter->create($this->identityKey($clientIdentifier, $username))->consume(),
        ];

        $retryAfter = 0;
        foreach ($limits as $limit) {
            if (!$limit->isAccepted()) {
                $retryAfter = max($retryAfter, $this->secondsUntil($limit));
            }
        }

        return $retryAfter;
    }

    public function resetAfterSuccess(string $clientIdentifier, string $username): void
    {
        $identityLimiter = $this->identityLimiter->create($this->identityKey($clientIdentifier, $username));
        $identityLimit = $identityLimiter->consume(0);

        if ($identityLimit->getRemainingTokens() < $identityLimit->getLimit()) {
            $identityLimiter->reset();
        }
    }

    /** @return array{client: RateLimit, identity: RateLimit} */
    private function inspect(string $clientIdentifier, string $username): array
    {
        return [
            'client' => $this->clientLimiter->create($this->clientKey($clientIdentifier))->consume(0),
            'identity' => $this->identityLimiter->create($this->identityKey($clientIdentifier, $username))->consume(0),
        ];
    }

    private function retryAfterForExhaustedLimit(RateLimit $limit): int
    {
        if ($limit->getRemainingTokens() > 0) {
            return 0;
        }

        return $this->secondsUntil($limit);
    }

    private function secondsUntil(RateLimit $limit): int
    {
        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }

    private function clientKey(string $clientIdentifier): string
    {
        return hash('sha256', 'client|'.$this->normalizeClientIdentifier($clientIdentifier));
    }

    private function identityKey(string $clientIdentifier, string $username): string
    {
        return hash(
            'sha256',
            'identity|'.$this->normalizeClientIdentifier($clientIdentifier).'|'.strtolower(trim($username)),
        );
    }

    private function credentialBurstKey(string $clientIdentifier, string $username, string $credentialFingerprint): string
    {
        return hash(
            'sha256',
            'credential-burst|'.$this->normalizeClientIdentifier($clientIdentifier)
            .'|'.strtolower(trim($username)).'|'.$credentialFingerprint,
        );
    }

    private function normalizeClientIdentifier(string $clientIdentifier): string
    {
        $normalized = trim($clientIdentifier);

        return $normalized !== '' ? $normalized : 'unknown';
    }
}
