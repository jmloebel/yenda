<?php

declare(strict_types=1);

namespace App\Service;

final class PublicationMediaFingerprintException extends \RuntimeException
{
    public function __construct(public readonly string $reasonCode)
    {
        parent::__construct($reasonCode);
    }
}
