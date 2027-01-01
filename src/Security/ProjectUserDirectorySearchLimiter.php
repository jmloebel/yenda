<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactoryInterface;

/** Bounds account-directory discovery without coupling it to login throttling. */
final class ProjectUserDirectorySearchLimiter
{
    public function __construct(
        #[Autowire(service: 'limiter.project_user_directory_search')]
        private readonly RateLimiterFactoryInterface $limiter,
    ) {
    }

    public function register(int $actorUserID, string $actorUsername, int $projectID): int
    {
        if ($actorUserID <= 0 || $projectID <= 0) {
            return 1;
        }

        $limit = $this->limiter
            ->create(hash('sha256', 'project-user-directory|'.$actorUserID.'|'.mb_strtolower(trim($actorUsername)).'|'.$projectID))
            ->consume();

        return $limit->isAccepted() ? 0 : $this->secondsUntil($limit);
    }

    private function secondsUntil(RateLimit $limit): int
    {
        return max(1, (int) ceil((float) $limit->getRetryAfter()->format('U.u') - microtime(true)));
    }
}
