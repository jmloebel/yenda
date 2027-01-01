<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Contracts\Service\Attribute\Required;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Session\SessionInterface;

final class BrowserSessionManager
{
    public const COOKIE_NAME = 'YENDASESSID';
    public const CSRF_HEADER = 'X-Yenda-CSRF-Token';

    private const AUTH_KEY = 'yenda.browser.authentication';
    private const CSRF_KEY = 'yenda.browser.csrf';
    private const IDLE_TIMEOUT_SECONDS = 604800;
    private const RENEWABLE_LIFETIME_SECONDS = 2592000;
    private const RENEW_AFTER_SECONDS = 86400;

    private ?BrowserSessionRevocationStore $sessionRevocations = null;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly BrowserNotificationTokenStore $notificationTokens,
    ) {
    }

    #[Required]
    public function setSessionRevocationStore(BrowserSessionRevocationStore $sessionRevocations): void
    {
        $this->sessionRevocations = $sessionRevocations;
    }

    public function hasSessionCookie(Request $request): bool
    {
        $sessionName = $request->hasSession() ? $request->getSession()->getName() : self::COOKIE_NAME;

        return $request->cookies->has($sessionName);
    }

    public function resolveUser(Request $request, bool $renewCredentials = false): ?YLUser
    {
        if (!$this->hasSessionCookie($request)) {
            return null;
        }

        $session = $request->getSession();
        $record = $session->get(self::AUTH_KEY);
        if (!is_array($record)
            || !is_numeric($record['userID'] ?? null)
            || !is_string($record['username'] ?? null)
            || !is_numeric($record['issuedAt'] ?? null)
            || !is_numeric($record['lastSeenAt'] ?? null)
        ) {
            return null;
        }

        $now = time();
        if ($now - (int) $record['lastSeenAt'] > self::IDLE_TIMEOUT_SECONDS
            || $now - (int) $record['issuedAt'] > self::RENEWABLE_LIFETIME_SECONDS
        ) {
            $this->invalidateSession($session, $record);
            return null;
        }

        $user = $this->getEntityManager()->find(YLUser::class, (int) $record['userID']);
        if (!$user instanceof YLUser || !hash_equals(strtolower($record['username']), strtolower($user->getUserName()))) {
            $this->invalidateSession($session, $record);
            return null;
        }
        $recordVersion = is_string($record['securityVersion'] ?? null)
            ? $record['securityVersion']
            : BrowserSessionRevocationStore::INITIAL_VERSION;
        if (!hash_equals($recordVersion, $this->currentSecurityVersion($user->getId()))) {
            $this->invalidateSession($session, $record);
            return null;
        }

        if ($renewCredentials && $now - (int) $record['issuedAt'] >= self::RENEW_AFTER_SECONDS) {
            // Active browser sessions renew instead of ending during a working
            // day. Renewal is restricted to the session-status endpoint so its
            // response always returns the replacement notification credential.
            $this->notificationTokens->revoke($record['notificationToken'] ?? null);
            $notificationCredential = $this->notificationTokens->issue(
                $user,
                $now + self::RENEWABLE_LIFETIME_SECONDS,
                $recordVersion,
            );
            $record['issuedAt'] = $now;
            $record['lastSeenAt'] = $now;
            $record['notificationToken'] = $notificationCredential['token'];
            $session->set(self::AUTH_KEY, $record);
        } elseif ($now - (int) $record['lastSeenAt'] >= 60) {
            // A minute of precision avoids rewriting session state for every
            // asset/API request in a busy project view.
            $record['lastSeenAt'] = $now;
            $session->set(self::AUTH_KEY, $record);
        }

        return $user;
    }

    public function release(Request $request): void
    {
        if (!$request->hasSession()) {
            return;
        }

        $session = $request->getSession();
        if ($session->isStarted()) {
            // Native PHP sessions hold an exclusive lock. Legacy project loads
            // fan out into parallel requests, so authentication must release it
            // before controller work begins.
            $session->save();
        }
    }

    /** @return array{csrfToken: string, notificationToken: string, expiresAt: int} */
    public function start(Request $request, YLUser $user): array
    {
        $session = $request->getSession();
        $previous = $session->get(self::AUTH_KEY);
        if (is_array($previous)) {
            $this->notificationTokens->revoke($previous['notificationToken'] ?? null);
        }

        $session->migrate(true);
        $now = time();
        $expiresAt = $now + self::RENEWABLE_LIFETIME_SECONDS;
        $securityVersion = $this->currentSecurityVersion($user->getId());
        $notificationCredential = $this->notificationTokens->issue($user, $expiresAt, $securityVersion);
        $csrfToken = bin2hex(random_bytes(32));
        $session->set(self::CSRF_KEY, $csrfToken);
        $session->set(self::AUTH_KEY, [
            'userID' => $user->getId(),
            'username' => $user->getUserName(),
            'issuedAt' => $now,
            'lastSeenAt' => $now,
            'notificationToken' => $notificationCredential['token'],
            'securityVersion' => $securityVersion,
        ]);

        return [
            'csrfToken' => $csrfToken,
            'notificationToken' => $notificationCredential['token'],
            'expiresAt' => $expiresAt,
        ];
    }

    public function logout(Request $request): void
    {
        $session = $request->getSession();
        $record = $session->get(self::AUTH_KEY);
        $this->invalidateSession($session, is_array($record) ? $record : []);
    }

    /** Remove an authenticated identity while retaining the anonymous CSRF session. */
    public function clearAuthentication(Request $request): void
    {
        $session = $request->getSession();
        $record = $session->get(self::AUTH_KEY);
        if (is_array($record)) {
            $this->notificationTokens->revoke($record['notificationToken'] ?? null);
        }
        $session->remove(self::AUTH_KEY);
    }

    public function getOrCreateCsrfToken(Request $request): string
    {
        $session = $request->getSession();
        $token = $session->get(self::CSRF_KEY);
        if (!is_string($token) || preg_match('/^[a-f0-9]{64}$/D', $token) !== 1) {
            $token = bin2hex(random_bytes(32));
            $session->set(self::CSRF_KEY, $token);
        }

        return $token;
    }

    public function isCsrfTokenValid(Request $request): bool
    {
        $expected = $request->getSession()->get(self::CSRF_KEY);
        $supplied = $request->headers->get(self::CSRF_HEADER);

        return is_string($expected)
            && is_string($supplied)
            && preg_match('/^[a-f0-9]{64}$/D', $supplied) === 1
            && hash_equals($expected, $supplied);
    }

    /** @return array{csrfToken: string, notificationToken: string, expiresAt: int}|null */
    public function describe(Request $request): ?array
    {
        $record = $request->getSession()->get(self::AUTH_KEY);
        if (!is_array($record) || !is_string($record['notificationToken'] ?? null)) {
            return null;
        }

        return [
            'csrfToken' => $this->getOrCreateCsrfToken($request),
            'notificationToken' => $record['notificationToken'],
            'expiresAt' => min(
                (int) ($record['issuedAt'] ?? 0) + self::RENEWABLE_LIFETIME_SECONDS,
                (int) ($record['lastSeenAt'] ?? 0) + self::IDLE_TIMEOUT_SECONDS,
            ),
        ];
    }

    private function invalidateSession(SessionInterface $session, array $record): void
    {
        $this->notificationTokens->revoke($record['notificationToken'] ?? null);
        $session->invalidate();
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $entityManager = $this->doctrine->getManager();
        if (!$entityManager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $entityManager;
    }

    private function currentSecurityVersion(int $userID): string
    {
        return $this->sessionRevocations?->currentVersion($userID)
            ?? BrowserSessionRevocationStore::INITIAL_VERSION;
    }
}
