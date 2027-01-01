<?php

declare(strict_types=1);

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

final class DockerSetupAttemptLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.docker_setup_client')]
        private readonly RateLimiterFactoryInterface $clientLimiter,
        #[Autowire(service: 'limiter.docker_setup_installation')]
        private readonly RateLimiterFactoryInterface $installationLimiter,
    ) {}

    public function register(string $clientIdentifier): int
    {
        $limits = [
            $this->clientLimiter->create(hash('sha256', 'docker-setup-client|'.trim($clientIdentifier)))->consume(),
            $this->installationLimiter->create(hash('sha256', 'docker-setup-installation|v1'))->consume(),
        ];
        $retryAfter = 0;
        foreach ($limits as $limit) {
            if (!$limit->isAccepted()) {
                $retryAfter = max($retryAfter, $this->secondsUntil($limit));
            }
        }

        return $retryAfter;
    }

    private function secondsUntil(RateLimit $limit): int
    {
        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }
}
