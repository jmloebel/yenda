<?php

namespace App\Attribute;

use App\Entity\legacy\YL_Roles;
use App\Security\LegacyProjectResource;

#[\Attribute(\Attribute::TARGET_METHOD | \Attribute::IS_REPEATABLE)]
final class ProjectAccessRequired
{
    public function __construct(
        public readonly YL_Roles $minimumRole,
        public readonly string $projectIdParameter = 'projectID',
        public readonly ?LegacyProjectResource $resource = null,
        public readonly ?string $resourceIdParameter = null,
    ) {
    }
}
