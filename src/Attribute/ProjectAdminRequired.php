<?php

namespace App\Attribute;

#[\Attribute(\Attribute::TARGET_METHOD)]
final class ProjectAdminRequired
{
    public function __construct(public readonly string $projectIdParameter = 'projectID')
    {
    }
}
