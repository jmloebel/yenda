<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;

final class AccountPasswordManager
{
    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly LegacyPasswordHashManager $passwordHashes,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        private readonly AccountSecurityEventStore $securityEvents,
        private readonly LoggerInterface $logger,
    ) {
    }

    public function changePassword(YLUser $user, string $password, string $actor): void
    {
        if (mb_strlen($password) < 6) {
            throw new \InvalidArgumentException('The new password is too short.');
        }
        if (!in_array($actor, ['self', 'sysop', 'recovery'], true)) {
            throw new \InvalidArgumentException('Invalid password-change actor.');
        }

        // Fail closed: password changes are refused if all old sessions cannot
        // first be made obsolete. Revocation without a subsequent DB commit is
        // harmless; the user can authenticate again with the unchanged secret.
        $this->sessionRevocations->revokeAllForUser($user->getId());

        $entityManager = $this->getEntityManager();
        $connection = $entityManager->getConnection();
        $connection->beginTransaction();
        try {
            $this->passwordHashes->setPassword($user, $password);
            $entityManager->persist($user);
            $entityManager->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            throw $exception;
        }

        $this->recordBestEffort(
            $actor === 'recovery' ? 'password_recovered' : 'password_changed',
            $actor,
            $user,
        );
    }

    private function recordBestEffort(string $action, string $actor, YLUser $user): void
    {
        try {
            $this->securityEvents->record($action, $actor, 'success', $user->getId(), $user->getUserName());
        } catch (\Throwable $exception) {
            $this->logger->warning('Could not record account-security audit evidence.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);
        }
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $manager = $this->doctrine->getManager();
        if (!$manager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $manager;
    }
}
