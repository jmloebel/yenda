<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class AccountRecoveryAttemptLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.account_recovery_request_client')]
        private readonly RateLimiterFactoryInterface $requestClientLimiter,
        #[Autowire(service: 'limiter.account_recovery_request_identity')]
        private readonly RateLimiterFactoryInterface $requestIdentityLimiter,
        #[Autowire(service: 'limiter.account_recovery_sysop_user')]
        private readonly RateLimiterFactoryInterface $sysopUserLimiter,
        #[Autowire(service: 'limiter.account_recovery_reset_client')]
        private readonly RateLimiterFactoryInterface $resetClientLimiter,
        #[Autowire(service: 'limiter.account_recovery_reset_token')]
        private readonly RateLimiterFactoryInterface $resetTokenLimiter,
    ) {
    }

    /**
     * Registration deliberately returns only a boolean. The request endpoint
     * always responds identically, including when a bucket is exhausted.
     */
    public function registerRequest(string $clientIdentifier, string $identity): bool
    {
        $client = $this->requestClientLimiter
            ->create($this->key('request-client', $this->normalizeClient($clientIdentifier)))
            ->consume();
        $identityLimit = $this->requestIdentityLimiter
            ->create($this->key('request-identity', mb_strtolower(trim($identity))))
            ->consume();

        return $client->isAccepted() && $identityLimit->isAccepted();
    }

    public function registerReset(string $clientIdentifier, string $token): int
    {
        $limits = [
            $this->resetClientLimiter
                ->create($this->key('reset-client', $this->normalizeClient($clientIdentifier)))
                ->consume(),
            $this->resetTokenLimiter
                ->create($this->key('reset-token', $token))
                ->consume(),
        ];

        $retryAfter = 0;
        foreach ($limits as $limit) {
            if (!$limit->isAccepted()) {
                $retryAfter = max($retryAfter, $this->secondsUntil($limit));
            }
        }

        return $retryAfter;
    }

    public function registerSysopRequest(int $userID, string $username): int
    {
        if ($userID <= 0) {
            return 1;
        }
        $limit = $this->sysopUserLimiter
            ->create($this->key('sysop-request-user', $userID.'|'.mb_strtolower(trim($username))))
            ->consume();

        return $limit->isAccepted() ? 0 : $this->secondsUntil($limit);
    }

    private function secondsUntil(RateLimit $limit): int
    {
        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }

    private function normalizeClient(string $clientIdentifier): string
    {
        $clientIdentifier = trim($clientIdentifier);

        return $clientIdentifier !== '' ? $clientIdentifier : 'unknown';
    }

    private function key(string $scope, string $value): string
    {
        return hash('sha256', $scope.'|'.$value);
    }
}
