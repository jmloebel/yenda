<?php

declare(strict_types=1);

namespace App\Migration;

/** Marker contract for reviewed forward-only migrations safe across image rollback. */
interface DockerAutomaticMigration
{
    /** The preceding release remains able to read the post-migration database. */
    public function isBackwardCompatible(): bool;
}
