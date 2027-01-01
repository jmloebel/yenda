<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;

/** Service-layer role boundary shared by every current and future draft caller. */
final class PublicationDraftAuthorization
{
    private const ROLE_GUEST = 0;
    private const ROLE_ADMIN = 2;

    public function __construct(private readonly Connection $connection)
    {
    }

    public function assertCanEdit(int $projectId, int $actorUserId): void
    {
        $actor = $this->actor($actorUserId);
        if (strcasecmp($actor['username'], 'sysop') === 0) {
            return;
        }

        $roleCount = (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM ylrole WHERE project_id = :project AND user_id = :user AND type = :admin',
            ['project' => $projectId, 'user' => $actorUserId, 'admin' => self::ROLE_ADMIN],
        );
        if ($roleCount !== 1) {
            throw PublicationDraftException::forbidden();
        }
    }

    public function assertCanView(int $projectId, int $actorUserId): void
    {
        $actor = $this->actor($actorUserId);
        if (strcasecmp($actor['username'], 'sysop') === 0) {
            return;
        }

        $roleCount = (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM ylrole WHERE project_id = :project AND user_id = :user AND type >= :guest',
            ['project' => $projectId, 'user' => $actorUserId, 'guest' => self::ROLE_GUEST],
        );
        if ($roleCount !== 1) {
            throw PublicationDraftException::forbidden();
        }
    }

    /** @return array{id:int,username:string} */
    private function actor(int $actorUserId): array
    {
        if ($actorUserId < 1) {
            throw PublicationDraftException::forbidden();
        }
        $rows = $this->connection->fetchAllAssociative(
            'SELECT id, username FROM yluser WHERE id = :user',
            ['user' => $actorUserId],
        );
        if (count($rows) !== 1 || !is_numeric($rows[0]['id'] ?? null) || !is_string($rows[0]['username'] ?? null)) {
            throw PublicationDraftException::forbidden();
        }

        return ['id' => (int) $rows[0]['id'], 'username' => (string) $rows[0]['username']];
    }
}
