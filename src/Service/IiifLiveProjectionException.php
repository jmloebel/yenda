<?php

declare(strict_types=1);

namespace App\Service;

final class IiifLiveProjectionException extends \RuntimeException
{
    public function __construct(
        public readonly int $statusCode,
        public readonly string $safeCode,
    ) {
        parent::__construct($safeCode);
    }

    public static function notFound(): self
    {
        return new self(404, 'resource_not_found');
    }

    public static function unrepresentable(): self
    {
        return new self(422, 'resource_not_representable');
    }

    public static function unavailable(): self
    {
        return new self(503, 'representation_unavailable');
    }
}
