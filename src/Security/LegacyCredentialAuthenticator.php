<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\NoResultException;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Contracts\Service\Attribute\Required;

final class LegacyCredentialAuthenticator
{
    private const MAX_USERNAME_BYTES = 255;
    private const MAX_PASSWORD_BYTES = 4096;

    private ?LegacyPasswordHashManager $passwordHashes = null;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly AuthenticationAttemptLimiter $attemptLimiter,
        #[Autowire('%kernel.secret%')]
        private readonly string $fingerprintSecret,
    ) {
    }

    /**
     * Setter injection deliberately preserves the pre-F2-T2 constructor ABI.
     * A warmed Symfony container from the preceding release can therefore
     * continue authenticating legacy credentials until the deploy cache is
     * rebuilt and PHP-FPM workers have reloaded.
     */
    #[Required]
    public function setLegacyPasswordHashManager(LegacyPasswordHashManager $passwordHashes): void
    {
        $this->passwordHashes = $passwordHashes;
    }

    public function authenticate(string $username, string $password, string $clientIdentifier): LegacyAuthenticationResult
    {
        $retryAfter = $this->attemptLimiter->getRetryAfter($clientIdentifier, $username);
        if ($retryAfter > 0) {
            return LegacyAuthenticationResult::rateLimited($retryAfter);
        }

        if ($username === '' || $password === ''
            || strlen($username) > self::MAX_USERNAME_BYTES
            || strlen($password) > self::MAX_PASSWORD_BYTES
        ) {
            return $this->failedAttempt($clientIdentifier, $username, $password);
        }

        $user = null;
        try {
            $candidate = $this->getEntityManager()
                ->createQuery('SELECT u FROM App\\Entity\\legacy\\YLUser u WHERE u.userName = :username')
                ->setParameter('username', $username)
                ->getSingleResult();
            if ($candidate instanceof YLUser) {
                $user = $candidate;
            }
        } catch (NoResultException) {
        }

        if (!$user instanceof YLUser || !$this->verifyPassword($user, $password)) {
            return $this->failedAttempt($clientIdentifier, $username, $password);
        }

        $this->attemptLimiter->resetAfterSuccess($clientIdentifier, $username);

        return LegacyAuthenticationResult::authenticated($user);
    }

    private function verifyPassword(YLUser $user, string $password): bool
    {
        if ($this->passwordHashes instanceof LegacyPasswordHashManager) {
            return $this->passwordHashes->verifyAndUpgrade($user, $password);
        }

        // Compatibility path for a stale, pre-F2-T2 compiled container only.
        // Newly compiled containers always inject the adaptive hash manager.
        return hash_equals(
            $user->getPasswordHash(),
            hash('sha256', $user->getSalt().$password),
        );
    }

    private function failedAttempt(string $clientIdentifier, string $username, string $password): LegacyAuthenticationResult
    {
        $credentialFingerprint = hash_hmac(
            'sha256',
            strtolower(trim($username))."\0".$password,
            $this->fingerprintSecret,
        );
        $retryAfter = $this->attemptLimiter->registerFailure($clientIdentifier, $username, $credentialFingerprint);

        return $retryAfter > 0
            ? LegacyAuthenticationResult::rateLimited($retryAfter)
            : LegacyAuthenticationResult::invalid();
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $entityManager = $this->doctrine->getManager();
        if (!$entityManager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $entityManager;
    }
}
