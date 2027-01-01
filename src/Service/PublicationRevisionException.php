<?php

declare(strict_types=1);

namespace App\Service;

/** Bounded private-service failure; it never carries source labels or paths. */
final class PublicationRevisionException extends \RuntimeException
{
    /** @param list<array<string,mixed>> $reviewIssues */
    private function __construct(
        public readonly string $reasonCode,
        public readonly int $statusCode,
        public readonly ?string $revisionUuid = null,
        public readonly array $reviewIssues = [],
        public readonly ?int $withdrawnAt = null,
        public readonly ?string $withdrawalCategory = null,
        public readonly bool $publicTombstone = false,
    ) {
        parent::__construct($reasonCode);
    }

    public static function disabled(): self { return new self('publication_revisions_disabled', 503); }
    public static function unavailable(): self { return new self('publication_revision_registry_unavailable', 503); }
    public static function workerUnavailable(): self { return new self('publication_preview_worker_unavailable', 503); }
    public static function forbidden(): self { return new self('publication_revision_forbidden', 403); }
    public static function notFound(): self { return new self('publication_revision_not_found', 404); }
    public static function withdrawn(string $revisionUuid, int $withdrawnAt, ?string $category, bool $public): self { return new self('publication_revision_withdrawn', 410, $revisionUuid, [], $withdrawnAt, $category, $public); }
    public static function malformed(string $reason = 'publication_revision_request_invalid'): self { return new self($reason, 400); }
    public static function conflict(string $reason = 'publication_revision_build_conflict'): self { return new self($reason, 409); }
    public static function notReady(array $issues): self { return new self('publication_revision_source_not_ready', 422, null, array_slice($issues, 0, 1000)); }
    public static function failed(string $reason, string $revisionUuid): self { return new self(strtolower($reason), 409, $revisionUuid); }
}
