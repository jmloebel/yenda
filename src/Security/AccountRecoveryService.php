<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\Mailer\MailerInterface;
use Symfony\Component\Mime\Email;

final class AccountRecoveryService
{
    private readonly bool $available;
    private readonly string $publicUrl;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly AccountRecoveryTokenStore $tokens,
        private readonly AccountPasswordManager $passwords,
        private readonly AccountSecurityEventStore $securityEvents,
        private readonly MailerInterface $mailer,
        private readonly LoggerInterface $logger,
        #[Autowire('%env(bool:YENDA_ACCOUNT_RECOVERY_ENABLED)%')]
        bool $enabled,
        #[Autowire('%env(string:YENDA_ACCOUNT_RECOVERY_PUBLIC_URL)%')]
        string $publicUrl,
        #[Autowire('%env(string:YENDA_ACCOUNT_RECOVERY_FROM_EMAIL)%')]
        private readonly string $fromEmail,
        #[Autowire('%env(string:MAILER_DSN)%')]
        string $mailerDsn,
    ) {
        $this->publicUrl = rtrim(trim($publicUrl), '/').'/';
        $parts = parse_url($this->publicUrl);
        $validUrl = is_array($parts)
            && ($parts['scheme'] ?? null) === 'https'
            && is_string($parts['host'] ?? null)
            && $parts['host'] !== ''
            && !isset($parts['user'], $parts['pass'], $parts['query'], $parts['fragment']);
        $this->available = $enabled
            && $validUrl
            && filter_var($this->fromEmail, FILTER_VALIDATE_EMAIL) !== false
            && trim($mailerDsn) !== ''
            && preg_match('/^null:/i', trim($mailerDsn)) !== 1;
    }

    public function isAvailable(): bool
    {
        return $this->available;
    }

    /**
     * The caller must return the same response for every outcome. This method
     * intentionally gives no indication whether an account was found.
     */
    public function request(string $identifier): void
    {
        if (!$this->available) {
            return;
        }

        $user = $this->findUser($identifier);
        if (!$user instanceof YLUser || filter_var($user->getEmail(), FILTER_VALIDATE_EMAIL) === false) {
            return;
        }

        $this->deliver($user, 'recovery');
    }

    /** @return array{status: string, expiresAt?: int} */
    public function requestForUser(YLUser $user): array
    {
        if (!$this->available) {
            return ['status' => 'unavailable'];
        }
        if (filter_var($user->getEmail(), FILTER_VALIDATE_EMAIL) === false) {
            return ['status' => 'invalid_email'];
        }

        return $this->deliver($user, 'sysop');
    }

    /**
     * @param iterable<YLUser> $users
     * @return array{available: bool, evidenceAvailable: bool, linkEvidenceAvailable: bool, expiresInSeconds: int, items: list<array>}
     */
    public function statusForUsers(iterable $users): array
    {
        $subjects = [];
        foreach ($users as $user) {
            if ($user instanceof YLUser && $user->getId() > 0) {
                $subjects[$user->getId()] = $user;
            }
        }
        $states = [];
        foreach (array_keys($subjects) as $userID) {
            $states[$userID] = [
                'userID' => $userID,
                'status' => 'none',
                'requestedAt' => null,
                'updatedAt' => null,
                'expiresAt' => null,
                'requestedBy' => null,
            ];
        }

        try {
            $evidence = $this->securityEvents->readRecent(2000);
        } catch (\Throwable) {
            $evidence = ['available' => false, 'items' => []];
        }
        $events = array_reverse(is_array($evidence['items'] ?? null) ? $evidence['items'] : []);
        foreach ($events as $event) {
            $userID = (int) ($event['userID'] ?? 0);
            $action = (string) ($event['action'] ?? '');
            if (!isset($states[$userID])) {
                continue;
            }
            if ($action === 'recovery_requested') {
                $states[$userID]['status'] = 'requested';
                $states[$userID]['requestedAt'] = $event['occurredAt'];
                $states[$userID]['updatedAt'] = $event['occurredAt'];
                $states[$userID]['expiresAt'] = null;
                $states[$userID]['requestedBy'] = ($event['actor'] ?? null) === 'sysop' ? 'sysop' : 'self_service';
            } elseif ($action === 'recovery_delivered' && $states[$userID]['requestedAt'] !== null) {
                $states[$userID]['status'] = 'delivered';
                $states[$userID]['updatedAt'] = $event['occurredAt'];
            } elseif ($action === 'recovery_delivery_failed' && $states[$userID]['requestedAt'] !== null) {
                $states[$userID]['status'] = 'delivery_failed';
                $states[$userID]['updatedAt'] = $event['occurredAt'];
            } elseif (in_array($action, ['password_recovered', 'password_changed'], true)
                && $states[$userID]['requestedAt'] !== null
            ) {
                $states[$userID]['status'] = 'completed';
                $states[$userID]['updatedAt'] = $event['occurredAt'];
                $states[$userID]['expiresAt'] = null;
            }
        }

        $tokenEvidence = $this->tokens->activeStatusByUser(array_keys($subjects));
        foreach ($states as $userID => &$state) {
            $active = $tokenEvidence['items'][$userID] ?? null;
            if (is_array($active) && is_int($active['expiresAt'] ?? null)) {
                $state['status'] = 'active';
                $state['expiresAt'] = gmdate(DATE_ATOM, $active['expiresAt']);
            } elseif ($state['status'] === 'delivered') {
                $state['status'] = 'expired';
            }
        }
        unset($state);

        return [
            'available' => $this->available,
            'evidenceAvailable' => ($evidence['available'] ?? false) === true,
            'linkEvidenceAvailable' => ($tokenEvidence['available'] ?? false) === true,
            'expiresInSeconds' => AccountRecoveryTokenStore::TOKEN_TTL_SECONDS,
            'items' => array_values($states),
        ];
    }

    /** @return array{status: string, expiresAt?: int} */
    private function deliver(YLUser $user, string $actor): array
    {
        $this->recordBestEffort('recovery_requested', $actor, 'requested', $user);
        try {
            $credential = $this->tokens->issue($user);
        } catch (\Throwable $exception) {
            $this->recordBestEffort('recovery_delivery_failed', $actor, 'failure', $user);
            $this->logger->error('Yenda account recovery token creation failed.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return ['status' => 'delivery_failed'];
        }
        $recoveryUrl = $this->publicUrl.'#recovery='.$credential['token'];

        try {
            $this->mailer->send($this->buildMessage($user, $recoveryUrl, $actor));
            $this->recordBestEffort('recovery_delivered', $actor, 'success', $user);

            return ['status' => 'delivered', 'expiresAt' => $credential['expiresAt']];
        } catch (\Throwable $exception) {
            $this->tokens->revoke($credential['token']);
            $this->recordBestEffort('recovery_delivery_failed', $actor, 'failure', $user);
            $this->logger->error('Yenda account recovery delivery failed.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return ['status' => 'delivery_failed'];
        }
    }

    public function reset(string $token, string $password): bool
    {
        if (!$this->available) {
            return false;
        }

        $user = $this->tokens->consume($token);
        if (!$user instanceof YLUser) {
            return false;
        }

        $this->passwords->changePassword($user, $password, 'recovery');

        return true;
    }

    private function findUser(string $identifier): ?YLUser
    {
        $identifier = mb_strtolower(trim($identifier));
        if ($identifier === '' || mb_strlen($identifier) > 320) {
            return null;
        }

        $entityManager = $this->getEntityManager();
        $usernameResult = $entityManager->createQuery(
            'SELECT u FROM '.YLUser::class.' u WHERE LOWER(u.userName) = :identifier',
        )->setParameter('identifier', $identifier)->setMaxResults(1)->getResult();
        if (($usernameResult[0] ?? null) instanceof YLUser) {
            return $usernameResult[0];
        }

        // The legacy schema does not require unique e-mail addresses. Refuse
        // ambiguous matches silently rather than selecting an arbitrary user.
        $emailResults = $entityManager->createQuery(
            'SELECT u FROM '.YLUser::class.' u WHERE LOWER(u.email) = :identifier ORDER BY u.id ASC',
        )->setParameter('identifier', $identifier)->setMaxResults(2)->getResult();

        return count($emailResults) === 1 && $emailResults[0] instanceof YLUser ? $emailResults[0] : null;
    }

    private function buildMessage(YLUser $user, string $recoveryUrl, string $actor): Email
    {
        $username = $user->getUserName();
        $safeUsername = htmlspecialchars($username, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $safeUrl = htmlspecialchars($recoveryUrl, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $englishContext = $actor === 'sysop'
            ? "A Yenda system operator initiated this password reset for your account.\n\n"
            : '';
        $germanContext = $actor === 'sysop'
            ? "Ein Yenda-Systemoperator hat diese Passwort-Zurücksetzung für Ihr Konto ausgelöst.\n\n"
            : '';
        $englishContextHtml = $actor === 'sysop'
            ? '<p>A Yenda system operator initiated this password reset for your account.</p>'
            : '';
        $germanContextHtml = $actor === 'sysop'
            ? '<p>Ein Yenda-Systemoperator hat diese Passwort-Zurücksetzung für Ihr Konto ausgelöst.</p>'
            : '';

        return (new Email())
            ->from($this->fromEmail)
            ->to($user->getEmail())
            ->subject('Yenda password reset / Passwort zurücksetzen')
            ->text(
                "Hello {$username},\n\n".$englishContext."Use this one-time link within 30 minutes to choose a new Yenda password:\n"
                .$recoveryUrl."\n\nIf you did not request this, you can ignore this message.\n\n"
                ."Hallo {$username},\n\n".$germanContext."Mit diesem einmaligen Link können Sie innerhalb von 30 Minuten ein neues Yenda-Passwort festlegen:\n"
                .$recoveryUrl."\n\nFalls Sie dies nicht angefordert haben, können Sie diese Nachricht ignorieren.\n",
            )
            ->html(
                '<p>Hello '.$safeUsername.',</p>'.$englishContextHtml.'<p>Use this one-time link within 30 minutes to choose a new Yenda password: '
                .'<a href="'.$safeUrl.'">Reset Yenda password</a>.</p>'
                .'<p>If you did not request this, you can ignore this message.</p><hr>'
                .'<p>Hallo '.$safeUsername.',</p>'.$germanContextHtml.'<p>Mit diesem einmaligen Link können Sie innerhalb von 30 Minuten ein neues Yenda-Passwort festlegen: '
                .'<a href="'.$safeUrl.'">Yenda-Passwort zurücksetzen</a>.</p>'
                .'<p>Falls Sie dies nicht angefordert haben, können Sie diese Nachricht ignorieren.</p>',
            );
    }

    private function recordBestEffort(string $action, string $actor, string $outcome, YLUser $user): void
    {
        try {
            $this->securityEvents->record($action, $actor, $outcome, $user->getId(), $user->getUserName());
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
