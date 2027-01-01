<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class BrowserMfaAttemptLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.browser_mfa_challenge_client')]
        private readonly RateLimiterFactoryInterface $clientLimiter,
        #[Autowire(service: 'limiter.browser_mfa_challenge')]
        private readonly RateLimiterFactoryInterface $challengeLimiter,
        #[Autowire(service: 'limiter.browser_mfa_management_client')]
        private readonly RateLimiterFactoryInterface $managementLimiter,
    ) {
    }

    public function getChallengeRetryAfter(string $clientIdentifier, string $challengeID): int
    {
        return $this->retryAfter([
            $this->clientLimiter->create($this->key('client', $clientIdentifier))->consume(0),
            $this->challengeLimiter->create($this->key('challenge', $challengeID))->consume(0),
        ]);
    }

    public function registerChallengeFailure(string $clientIdentifier, string $challengeID): int
    {
        $retryAfter = $this->getChallengeRetryAfter($clientIdentifier, $challengeID);
        if ($retryAfter > 0) {
            return $retryAfter;
        }

        return $this->retryAfter([
            $this->clientLimiter->create($this->key('client', $clientIdentifier))->consume(),
            $this->challengeLimiter->create($this->key('challenge', $challengeID))->consume(),
        ]);
    }

    public function getManagementRetryAfter(string $clientIdentifier, int $userID): int
    {
        return $this->retryAfter([
            $this->managementLimiter->create($this->key('management', $clientIdentifier.'|'.$userID))->consume(0),
        ]);
    }

    public function registerManagementFailure(string $clientIdentifier, int $userID): int
    {
        $retryAfter = $this->getManagementRetryAfter($clientIdentifier, $userID);
        if ($retryAfter > 0) {
            return $retryAfter;
        }

        return $this->retryAfter([
            $this->managementLimiter->create($this->key('management', $clientIdentifier.'|'.$userID))->consume(),
        ]);
    }

    /** @param list<RateLimit> $limits */
    private function retryAfter(array $limits): int
    {
        $retryAfter = 0;
        foreach ($limits as $limit) {
            if (!$limit->isAccepted() || $limit->getRemainingTokens() <= 0) {
                $retryAfter = max(
                    $retryAfter,
                    max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true))),
                );
            }
        }

        return $retryAfter;
    }

    private function key(string $scope, string $value): string
    {
        return hash('sha256', $scope.'|'.trim($value));
    }
}
