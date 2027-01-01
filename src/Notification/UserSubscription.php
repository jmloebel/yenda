<?php

namespace App\Notification;

final class UserSubscription
{
    public function __construct(
        private LegacyNotificationUser $user,
        private NotificationConnectionInterface $connection,
        private int $projectId = 0,
    ) {
    }

    public function getUser(): LegacyNotificationUser
    {
        return $this->user;
    }

    public function setUser(LegacyNotificationUser $user): self
    {
        $this->user = $user;

        return $this;
    }

    public function getConnection(): NotificationConnectionInterface
    {
        return $this->connection;
    }

    public function setConnection(NotificationConnectionInterface $connection): self
    {
        $this->connection = $connection;

        return $this;
    }

    public function getProjectId(): int
    {
        return $this->projectId;
    }

    public function setProjectId(int $projectId): self
    {
        $this->projectId = $projectId;

        return $this;
    }
}
