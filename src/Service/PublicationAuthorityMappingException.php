<?php

declare(strict_types=1);

namespace App\Service;

/** Bounded project-authority mapping failure with optional CAS evidence. */
final class PublicationAuthorityMappingException extends \RuntimeException
{
    private function __construct(
        public readonly string $reasonCode,
        public readonly int $statusCode,
        public readonly ?string $currentVersion = null,
    ) {
        parent::__construct($reasonCode);
    }

    public static function disabled(): self { return new self('authority_mappings_disabled', 503); }
    public static function unavailable(): self { return new self('authority_mappings_unavailable', 503); }
    public static function forbidden(): self { return new self('publication_editor_forbidden', 403); }
    public static function malformed(): self { return new self('authority_mapping_request_malformed', 400); }
    public static function invalid(string $reason = 'authority_mapping_invalid'): self
    {
        return new self(preg_match('/\A[a-z0-9_]{3,64}\z/D', $reason) === 1 ? $reason : 'authority_mapping_invalid', 422);
    }
    public static function conflict(string $currentVersion): self { return new self('authority_mapping_version_conflict', 409, $currentVersion); }
}
