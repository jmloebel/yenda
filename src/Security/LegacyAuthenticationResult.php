<?php

namespace App\Security;

use App\Entity\legacy\YLUser;

final readonly class LegacyAuthenticationResult
{
    private function __construct(
        public ?YLUser $user,
        public int $retryAfter,
    ) {
    }

    public static function authenticated(YLUser $user): self
    {
        return new self($user, 0);
    }

    public static function invalid(): self
    {
        return new self(null, 0);
    }

    public static function rateLimited(int $retryAfter): self
    {
        return new self(null, max(1, $retryAfter));
    }

    public function isAuthenticated(): bool
    {
        return $this->user instanceof YLUser;
    }

    public function isRateLimited(): bool
    {
        return $this->retryAfter > 0;
    }
}
