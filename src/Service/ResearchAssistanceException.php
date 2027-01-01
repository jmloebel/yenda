<?php

declare(strict_types=1);

namespace App\Service;

/** Stable, content-free failures for the private assistance boundary. */
final class ResearchAssistanceException extends \RuntimeException
{
    private function __construct(
        public readonly string $reasonCode,
        public readonly int $statusCode,
    ) {
        parent::__construct($reasonCode);
    }

    public static function disabled(): self { return new self('research_assistance_disabled', 503); }
    public static function unavailable(): self { return new self('research_assistance_registry_unavailable', 503); }
    public static function forbidden(): self { return new self('research_assistance_forbidden', 403); }
    public static function notFound(): self { return new self('research_assistance_suggestion_not_found', 404); }
    public static function stale(): self { return new self('research_assistance_suggestion_stale', 409); }
    public static function conflict(string $reason = 'research_assistance_state_conflict'): self { return new self($reason, 409); }
    public static function expired(): self { return new self('research_assistance_adoption_expired', 409); }

    public static function malformed(string $reason = 'research_assistance_request_malformed'): self
    {
        return new self(self::safe($reason, 'research_assistance_request_malformed'), 400);
    }

    public static function invalid(string $reason = 'research_assistance_proposal_invalid'): self
    {
        return new self(self::safe($reason, 'research_assistance_proposal_invalid'), 422);
    }

    public static function boundExceeded(string $reason): self
    {
        return new self(self::safe($reason, 'research_assistance_bound_exceeded'), 413);
    }

    private static function safe(string $reason, string $fallback): string
    {
        return preg_match('/\A[a-z0-9_]{3,64}\z/D', $reason) === 1 ? $reason : $fallback;
    }
}
