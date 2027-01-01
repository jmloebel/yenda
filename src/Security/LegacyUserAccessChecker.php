<?php

namespace App\Security;

use Doctrine\DBAL\Connection;

final class LegacyUserAccessChecker
{
    public function __construct(private readonly Connection $connection)
    {
    }

    public function userExists(int $userId): bool
    {
        $value = $this->connection->createQueryBuilder()
            ->select('user.id')
            ->from('yluser', 'user')
            ->where('user.id = :user_id')
            ->setParameter('user_id', $userId)
            ->setMaxResults(1)
            ->executeQuery()
            ->fetchOne();

        return is_numeric($value);
    }
}
