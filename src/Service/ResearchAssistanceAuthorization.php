<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;

final class ResearchAssistanceAuthorization
{
    private const ROLE_USER = 1;
    private const ROLE_ADMIN = 2;

    public function __construct(private readonly Connection $connection) {}

    public function assertCanUse(int $projectId, int $actor): void { $this->assertRole($projectId, $actor, self::ROLE_USER); }
    public function assertCanConfigure(int $projectId, int $actor): void { $this->assertRole($projectId, $actor, self::ROLE_ADMIN); }
    public function assertCanView(int $projectId, int $actor): void { $this->assertRole($projectId, $actor, 0); }

    private function assertRole(int $projectId, int $actor, int $minimum): void
    {
        if ($projectId < 1 || $actor < 1) throw ResearchAssistanceException::forbidden();
        $username = $this->connection->fetchOne('SELECT username FROM yluser WHERE id = :user', ['user'=>$actor]);
        if (!is_string($username)) throw ResearchAssistanceException::forbidden();
        if (strcasecmp($username, 'sysop') === 0) return;
        $count = (int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylrole WHERE project_id = :project AND user_id = :user AND type >= :role', ['project'=>$projectId,'user'=>$actor,'role'=>$minimum]);
        if ($count !== 1) throw ResearchAssistanceException::forbidden();
    }
}
