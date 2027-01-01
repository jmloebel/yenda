<?php

namespace App\Service;

final readonly class ProjectIdentity
{
    public function __construct(
        public int $registryId,
        public string $projectUuid,
        public ?int $localProjectId,
        public string $provenance,
        public ?string $sourceProjectUuid,
        public string $lifecycleState,
        public int $createdAt,
        public ?int $createdByUserId,
    ) {
    }
}
