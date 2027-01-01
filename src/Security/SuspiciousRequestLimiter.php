<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class SuspiciousRequestLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.suspicious_requests')]
        private readonly RateLimiterFactoryInterface $limiterFactory,
    ) {
    }

    public function getRetryAfter(string $clientIdentifier): int
    {
        $limit = $this->limiterFactory->create($this->key($clientIdentifier))->consume(0);

        return $limit->getRemainingTokens() > 0 ? 0 : $this->secondsUntil($limit);
    }

    public function registerSuspiciousResponse(string $clientIdentifier): void
    {
        $this->limiterFactory->create($this->key($clientIdentifier))->consume();
    }

    private function secondsUntil(RateLimit $limit): int
    {
        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }

    private function key(string $clientIdentifier): string
    {
        $normalized = trim($clientIdentifier);

        return hash('sha256', 'suspicious-request|'.($normalized !== '' ? $normalized : 'unknown'));
    }
}
