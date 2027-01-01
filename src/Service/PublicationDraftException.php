<?php

declare(strict_types=1);

namespace App\Service;

/**
 * A bounded private-service failure. Messages are stable reason codes and must
 * not contain research labels, credentials, filesystem paths, or payloads.
 */
final class PublicationDraftException extends \RuntimeException
{
    private function __construct(
        public readonly string $reasonCode,
        public readonly int $statusCode,
    ) {
        parent::__construct($reasonCode);
    }

    public static function disabled(): self
    {
        return new self('publication_drafts_disabled', 503);
    }

    public static function unavailable(): self
    {
        return new self('publication_draft_registry_unavailable', 503);
    }

    public static function forbidden(): self
    {
        return new self('publication_editor_forbidden', 403);
    }

    public static function notFound(): self
    {
        return new self('publication_not_found', 404);
    }

    public static function malformed(string $reasonCode = 'publication_editor_request_malformed'): self
    {
        if (preg_match('/\A[a-z0-9_]{3,64}\z/D', $reasonCode) !== 1) {
            $reasonCode = 'publication_editor_request_malformed';
        }

        return new self($reasonCode, 400);
    }

    public static function detached(): self
    {
        return new self('publication_project_detached', 409);
    }

    public static function discarded(): self
    {
        return new self('publication_discarded', 409);
    }

    public static function conflict(): self
    {
        return new self('publication_draft_version_conflict', 409);
    }

    public static function invalid(string $reasonCode): self
    {
        if (preg_match('/\A[a-z0-9_]{3,64}\z/D', $reasonCode) !== 1) {
            $reasonCode = 'publication_draft_input_invalid';
        }

        return new self($reasonCode, 422);
    }

    public static function boundExceeded(string $reasonCode): self
    {
        if (preg_match('/\A[a-z0-9_]{3,64}\z/D', $reasonCode) !== 1) {
            $reasonCode = 'publication_draft_operational_bound_exceeded';
        }

        return new self($reasonCode, 413);
    }

    public static function projectDeletionBlocked(): self
    {
        return new self('active_publication_blocks_project_deletion', 409);
    }
}
