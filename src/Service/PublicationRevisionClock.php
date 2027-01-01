<?php

declare(strict_types=1);

namespace App\Service;

class PublicationRevisionClock
{
    public function now(): int
    {
        return (int) floor(microtime(true) * 1000);
    }
}
