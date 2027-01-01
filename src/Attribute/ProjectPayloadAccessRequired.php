<?php

namespace App\Attribute;

use App\Entity\legacy\YL_Roles;
use App\Security\LegacyProjectResource;

#[\Attribute(\Attribute::TARGET_METHOD)]
final class ProjectPayloadAccessRequired
{
    public function __construct(
        public readonly YL_Roles $minimumRole,
        public readonly LegacyProjectResource $resource,
        public readonly string $resourceIdField = 'id',
        public readonly bool $collection = false,
    ) {
    }
}
