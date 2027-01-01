<?php

declare(strict_types=1);

namespace App\Service;

use Ramsey\Uuid\Uuid;

class PublicationUuidGenerator
{
    public function generate(): string
    {
        return strtolower(Uuid::uuid4()->toString());
    }
}
