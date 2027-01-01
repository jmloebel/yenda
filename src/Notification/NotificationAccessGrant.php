<?php

namespace App\Notification;

/** Worker-local authorization snapshot. Never serialized or persisted. */
final readonly class NotificationAccessGrant
{
    public function __construct(
        public int $userId,
        public int $projectId,
        public LegacyNotificationUser $user,
        public string $accountFingerprint,
        public string $securityVersion,
        public ?string $browserToken,
    ) {
    }
}
