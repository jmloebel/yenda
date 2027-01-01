<?php

namespace App\Notification;

use App\Entity\legacy\YL_Roles;
use App\Security\BrowserNotificationTokenStore;
use App\Security\BrowserSessionRevocationStore;
use App\Security\LegacyProjectAccessChecker;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Authorization for the long-lived notification worker, not HTTP request state. */
final readonly class LegacyNotificationAuthorization
{
    public function __construct(
        private LegacyNotificationService $notifications,
        private ManagerRegistry $doctrine,
        private LegacyProjectAccessChecker $projects,
        private BrowserNotificationTokenStore $tokens,
        private BrowserSessionRevocationStore $revocations,
        #[Autowire('%kernel.secret%')] private string $secret,
    ) {
    }

    public function authorize(?string $credentials, string $client, int $projectId): ?NotificationAccessGrant
    {
        // Other PHP processes can change users while this worker stays alive.
        // It owns no pending research writes; never authenticate cached ORM users.
        $manager = $this->doctrine->getManager();
        $manager->clear();
        try {
            $user = $this->notifications->validateCredentials($credentials, $client);
            if ($user === null || $projectId < 0) return null;
            $row = ['username' => $user->getUserName(), 'passwordhash' => $user->getPasswordHash(), 'salt' => $user->getSalt()];
            $grant = new NotificationAccessGrant(
                $user->getId(), $projectId, LegacyNotificationUser::fromEntity($user),
                $this->fingerprint($row), $this->revocations->currentVersion($user->getId()),
                is_string($credentials) && str_starts_with($credentials, 'session:') ? substr($credentials, 8) : null,
            );
            return $this->isCurrent($grant) ? $grant : null;
        } finally {
            $manager->clear();
        }
    }

    public function isCurrent(NotificationAccessGrant $grant): bool
    {
        $row = $this->doctrine->getConnection()->fetchAssociative(
            'SELECT username, passwordhash, salt FROM yluser WHERE id = ?', [$grant->userId],
        );
        if (!$row || !hash_equals($grant->accountFingerprint, $this->fingerprint($row))
            || !hash_equals($grant->securityVersion, $this->revocations->currentVersion($grant->userId))) return false;
        if ($grant->browserToken !== null) {
            try {
                if ($this->tokens->resolve($grant->browserToken)?->getId() !== $grant->userId) return false;
            } finally {
                $this->doctrine->getManager()->clear();
            }
        }
        // Project zero is the existing unsubscribe protocol; it reveals no project.
        return $grant->projectId === 0 || ($this->projects->projectExists($grant->projectId)
            && (strcasecmp($row['username'], 'sysop') === 0
                || $this->projects->hasProjectAccess($grant->userId, $grant->projectId, YL_Roles::GUEST)));
    }

    private function fingerprint(array $row): string
    {
        return hash_hmac('sha256', json_encode([$row['username'], $row['passwordhash'], $row['salt']], JSON_THROW_ON_ERROR), $this->secret);
    }
}
