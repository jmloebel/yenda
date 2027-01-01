<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class BrowserPasskeyAttemptLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.browser_passkey_authentication_client')]
        private readonly RateLimiterFactoryInterface $authenticationLimiter,
        #[Autowire(service: 'limiter.browser_passkey_management_client')]
        private readonly RateLimiterFactoryInterface $managementLimiter,
    ) {
    }

    public function authenticationRetryAfter(string $clientIdentifier, bool $registerFailure = false): int
    {
        $limiter = $this->authenticationLimiter->create($this->key('authentication', $clientIdentifier));

        return $this->retryAfter($registerFailure ? $limiter->consume() : $limiter->consume(0));
    }

    public function managementRetryAfter(string $clientIdentifier, int $userID, bool $registerFailure = false): int
    {
        $limiter = $this->managementLimiter->create($this->key('management', $clientIdentifier.'|'.$userID));

        return $this->retryAfter($registerFailure ? $limiter->consume() : $limiter->consume(0));
    }

    private function retryAfter(RateLimit $limit): int
    {
        if ($limit->isAccepted() && $limit->getRemainingTokens() > 0) {
            return 0;
        }

        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }

    private function key(string $scope, string $value): string
    {
        return hash('sha256', $scope.'|'.trim($value));
    }
}
