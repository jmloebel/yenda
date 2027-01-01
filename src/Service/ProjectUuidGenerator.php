<?php

namespace App\Service;

use Ramsey\Uuid\Uuid;

class ProjectUuidGenerator
{
    public function generate(): string
    {
        return strtolower(Uuid::uuid4()->toString());
    }
}
