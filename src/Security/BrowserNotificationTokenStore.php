<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Contracts\Service\Attribute\Required;

/**
 * Issues revocable opaque credentials for the dedicated notification process.
 * Only an HMAC fingerprint is used as the on-disk filename; raw tokens exist
 * solely in the authenticated PHP session and browser runtime.
 */
final class BrowserNotificationTokenStore
{
    private const TOKEN_BYTES = 32;

    private readonly string $directory;
    private ?BrowserSessionRevocationStore $sessionRevocations = null;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        #[Autowire('%kernel.secret%')]
        private readonly string $secret,
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
    ) {
        $this->directory = $projectDir.'/var/browser-notification-tokens';
    }

    #[Required]
    public function setSessionRevocationStore(BrowserSessionRevocationStore $sessionRevocations): void
    {
        $this->sessionRevocations = $sessionRevocations;
    }

    /** @return array{token: string, expiresAt: int} */
    public function issue(YLUser $user, int $expiresAt, ?string $securityVersion = null): array
    {
        $this->ensureDirectory();
        $this->cleanupExpired();

        $token = $this->encodeToken(random_bytes(self::TOKEN_BYTES));
        $payload = json_encode([
            'userID' => $user->getId(),
            'username' => $user->getUserName(),
            'expiresAt' => $expiresAt,
            'securityVersion' => $securityVersion ?? $this->currentSecurityVersion($user->getId()),
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        $targetPath = $this->tokenPath($token);
        $temporaryPath = tempnam($this->directory, 'browser-token-');
        if ($temporaryPath === false) {
            throw new \RuntimeException('Could not allocate a browser notification token.');
        }

        try {
            if (file_put_contents($temporaryPath, $payload, LOCK_EX) === false) {
                throw new \RuntimeException('Could not persist a browser notification token.');
            }
            @chmod($temporaryPath, 0600);
            if (!@rename($temporaryPath, $targetPath)) {
                throw new \RuntimeException('Could not publish a browser notification token.');
            }
        } catch (\Throwable $exception) {
            @unlink($temporaryPath);
            throw $exception;
        }

        return ['token' => $token, 'expiresAt' => $expiresAt];
    }

    public function resolve(string $token): ?YLUser
    {
        if (!$this->isValidToken($token)) {
            return null;
        }

        $path = $this->tokenPath($token);
        $payload = @file_get_contents($path);
        if (!is_string($payload) || $payload === '') {
            return null;
        }

        try {
            $record = json_decode($payload, true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            @unlink($path);
            return null;
        }
        if (!is_array($record)
            || !isset($record['userID'], $record['username'], $record['expiresAt'])
            || !is_numeric($record['userID'])
            || !is_string($record['username'])
            || !is_numeric($record['expiresAt'])
            || (int) $record['expiresAt'] <= time()
        ) {
            @unlink($path);
            return null;
        }

        $user = $this->getEntityManager()->find(YLUser::class, (int) $record['userID']);
        if (!$user instanceof YLUser || !hash_equals(strtolower($record['username']), strtolower($user->getUserName()))) {
            @unlink($path);
            return null;
        }
        $recordVersion = is_string($record['securityVersion'] ?? null)
            ? $record['securityVersion']
            : BrowserSessionRevocationStore::INITIAL_VERSION;
        if (!hash_equals($recordVersion, $this->currentSecurityVersion($user->getId()))) {
            @unlink($path);
            return null;
        }

        return $user;
    }

    public function revoke(?string $token): void
    {
        if (!is_string($token) || !$this->isValidToken($token)) {
            return;
        }

        @unlink($this->tokenPath($token));
    }

    private function cleanupExpired(): void
    {
        foreach (glob($this->directory.'/*.json') ?: [] as $path) {
            $payload = @file_get_contents($path);
            if (!is_string($payload)) {
                @unlink($path);
                continue;
            }
            try {
                $record = json_decode($payload, true, 16, JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                @unlink($path);
                continue;
            }
            if (!is_array($record) || !is_numeric($record['expiresAt'] ?? null) || (int) $record['expiresAt'] <= time()) {
                @unlink($path);
            }
        }
    }

    private function tokenPath(string $token): string
    {
        return $this->directory.'/'.hash_hmac('sha256', $token, $this->secret).'.json';
    }

    private function isValidToken(string $token): bool
    {
        return preg_match('/^[A-Za-z0-9_-]{43}$/D', $token) === 1;
    }

    private function encodeToken(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Browser notification token directory is unavailable.');
        }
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
