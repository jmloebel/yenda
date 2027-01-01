<?php

namespace App\Security;

use App\Entity\legacy\YL_Roles;
use Doctrine\DBAL\Connection;

final class LegacyProjectAccessChecker
{
    public function __construct(private readonly Connection $connection)
    {
    }

    public function isProjectAdmin(int $userId, int $projectId): bool
    {
        return $this->hasProjectAccess($userId, $projectId, YL_Roles::ADMIN);
    }

    public function projectExists(int $projectId): bool
    {
        if ($projectId < 1) {
            return false;
        }

        return $this->connection->createQueryBuilder()
            ->select('1')
            ->from('ylproject', 'project_row')
            ->where('project_row.id = :project_id')
            ->setParameter('project_id', $projectId)
            ->setMaxResults(1)
            ->executeQuery()
            ->fetchOne() !== false;
    }

    public function hasProjectAccess(int $userId, int $projectId, YL_Roles $minimumRole): bool
    {
        $role = $this->connection->createQueryBuilder()
            ->select('role.type')
            ->from('ylrole', 'role')
            ->where('role.user_id = :user_id')
            ->andWhere('role.project_id = :project_id')
            ->setMaxResults(1)
            ->setParameter('user_id', $userId)
            ->setParameter('project_id', $projectId)
            ->executeQuery()
            ->fetchOne();

        $resolvedRole = $this->normalizeRole($role);

        return $resolvedRole instanceof YL_Roles && $resolvedRole->value >= $minimumRole->value;
    }

    public function findResourceProjectId(LegacyProjectResource $resource, int $resourceId): ?int
    {
        $query = $this->connection->createQueryBuilder();
        $projectId = match ($resource) {
            LegacyProjectResource::BASE => $query
                ->select('base.project_id')
                ->from('ylbase', 'base')
                ->where('base.id = :resource_id'),
            LegacyProjectResource::METADATA_RECORD => $query
                ->select('base.project_id')
                ->from('ylflexmetadatarecord', 'metadata_record')
                ->innerJoin('metadata_record', 'ylbase', 'base', 'base.id = metadata_record.OWNER_id')
                ->where('metadata_record.id = :resource_id'),
            LegacyProjectResource::TEMPLATE => $query
                ->select('template.PROJECT_id')
                ->from('ylflexmetadatatemplate', 'template')
                ->where('template.id = :resource_id'),
            LegacyProjectResource::METADATA_SET => $query
                ->select('template.PROJECT_id')
                ->from('ylflexmetadataset', 'metadata_set')
                ->innerJoin('metadata_set', 'ylflexmetadatatemplate', 'template', 'template.id = metadata_set.TEMPLATE_id')
                ->where('metadata_set.id = :resource_id'),
            LegacyProjectResource::PREFERENCE => $query
                ->select('preference.PROJECT_id')
                ->from('ylpreference', 'preference')
                ->where('preference.id = :resource_id'),
        };
        $value = $projectId
            ->setParameter('resource_id', $resourceId)
            ->setMaxResults(1)
            ->executeQuery()
            ->fetchOne();

        return is_numeric($value) ? (int) $value : null;
    }

    public function isAdminInAnyProject(int $userId): bool
    {
        $roles = $this->connection->createQueryBuilder()
            ->select('role.type')
            ->from('ylrole', 'role')
            ->where('role.user_id = :user_id')
            ->setParameter('user_id', $userId)
            ->executeQuery()
            ->fetchFirstColumn();

        foreach ($roles as $role) {
            if ($this->normalizeRole($role) === YL_Roles::ADMIN) {
                return true;
            }
        }

        return false;
    }

    private function normalizeRole(mixed $role): ?YL_Roles
    {
        if (is_int($role)) {
            return YL_Roles::tryFrom($role);
        }
        if (!is_string($role)) {
            return null;
        }

        $normalized = strtoupper(trim($role));
        if ($normalized === '') {
            return null;
        }
        if (ctype_digit($normalized)) {
            return YL_Roles::tryFrom((int) $normalized);
        }

        foreach (YL_Roles::cases() as $candidate) {
            if ($candidate->name === $normalized) {
                return $candidate;
            }
        }

        return null;
    }
}
