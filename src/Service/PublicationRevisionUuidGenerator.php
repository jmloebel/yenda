<?php

declare(strict_types=1);

namespace App\Service;

use Ramsey\Uuid\Uuid;

class PublicationRevisionUuidGenerator
{
    public function generate(): string
    {
        return strtolower(Uuid::uuid4()->toString());
    }
}
