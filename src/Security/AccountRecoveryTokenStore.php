<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Short-lived one-time recovery credentials persisted by HMAC fingerprint. */
final class AccountRecoveryTokenStore
{
    public const TOKEN_TTL_SECONDS = 1800;
    private const TOKEN_BYTES = 32;

    private readonly string $directory;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        #[Autowire('%kernel.secret%')]
        private readonly string $secret,
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
    ) {
        $this->directory = $projectDir.'/var/account-recovery-tokens';
    }

    /** @return array{token: string, expiresAt: int} */
    public function issue(YLUser $user): array
    {
        $this->ensureDirectory();
        $this->cleanupAndRevokeForUser($user->getId());

        $token = rtrim(strtr(base64_encode(random_bytes(self::TOKEN_BYTES)), '+/', '-_'), '=');
        $expiresAt = time() + self::TOKEN_TTL_SECONDS;
        $record = [
            'schemaVersion' => 1,
            'userID' => $user->getId(),
            'username' => $user->getUserName(),
            'securityVersion' => $this->sessionRevocations->currentVersion($user->getId()),
            'expiresAt' => $expiresAt,
        ];
        $this->publish($this->tokenPath($token), $record);

        return ['token' => $token, 'expiresAt' => $expiresAt];
    }

    /**
     * Atomically claims and consumes a token. A competing reset can never use
     * the same credential, and a password change invalidates outstanding mail.
     */
    public function consume(string $token): ?YLUser
    {
        if (!$this->isValidToken($token) || !is_dir($this->directory)) {
            return null;
        }

        $path = $this->tokenPath($token);
        $claimedPath = $path.'.consuming-'.bin2hex(random_bytes(4));
        if (!@rename($path, $claimedPath)) {
            if (is_file($path)) {
                throw new \RuntimeException('Account recovery token storage is unavailable.');
            }
            return null;
        }

        try {
            $record = $this->readRecord($claimedPath);
            if ($record === null || $record['expiresAt'] <= time()) {
                return null;
            }
            $user = $this->getEntityManager()->find(YLUser::class, $record['userID']);
            if (!$user instanceof YLUser
                || !hash_equals(mb_strtolower($record['username']), mb_strtolower($user->getUserName()))
                || !hash_equals(
                    $record['securityVersion'],
                    $this->sessionRevocations->currentVersion($user->getId()),
                )
            ) {
                return null;
            }

            return $user;
        } finally {
            @unlink($claimedPath);
        }
    }

    public function revoke(string $token): void
    {
        if ($this->isValidToken($token)) {
            @unlink($this->tokenPath($token));
        }
    }

    /**
     * Read-only, token-free evidence for the Sysop account overview.
     *
     * @param list<int> $userIDs
     * @return array{available: bool, items: array<int, array{expiresAt: int}>}
     */
    public function activeStatusByUser(array $userIDs): array
    {
        $userIDs = array_values(array_unique(array_filter(
            array_map('intval', $userIDs),
            static fn (int $userID): bool => $userID > 0,
        )));
        $allowed = array_fill_keys($userIDs, true);
        $result = ['available' => true, 'items' => []];
        if ($allowed === [] || !is_dir($this->directory)) {
            return $result;
        }
        if (!is_readable($this->directory)) {
            return ['available' => false, 'items' => []];
        }

        try {
            $now = time();
            foreach (glob($this->directory.'/*.json') ?: [] as $path) {
                $record = $this->readRecord($path);
                if ($record === null
                    || !isset($allowed[$record['userID']])
                    || $record['expiresAt'] <= $now
                    || !hash_equals(
                        $record['securityVersion'],
                        $this->sessionRevocations->currentVersion($record['userID']),
                    )
                ) {
                    continue;
                }
                $existing = $result['items'][$record['userID']]['expiresAt'] ?? 0;
                if ($record['expiresAt'] > $existing) {
                    $result['items'][$record['userID']] = ['expiresAt' => $record['expiresAt']];
                }
            }
        } catch (\Throwable) {
            return ['available' => false, 'items' => []];
        }

        return $result;
    }

    private function cleanupAndRevokeForUser(int $userID): void
    {
        foreach (glob($this->directory.'/*.json') ?: [] as $path) {
            $record = $this->readRecord($path);
            if ($record === null || $record['expiresAt'] <= time() || $record['userID'] === $userID) {
                @unlink($path);
            }
        }
        foreach (glob($this->directory.'/*.consuming-*') ?: [] as $path) {
            $modifiedAt = @filemtime($path);
            if ($modifiedAt === false || $modifiedAt < time() - 300) {
                @unlink($path);
            }
        }
    }

    private function publish(string $path, array $record): void
    {
        $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
        try {
            $json = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
            if (file_put_contents($temporaryPath, $json, LOCK_EX) === false) {
                throw new \RuntimeException('Could not persist an account recovery token.');
            }
            @chmod($temporaryPath, 0600);
            if (!@rename($temporaryPath, $path)) {
                throw new \RuntimeException('Could not publish an account recovery token.');
            }
        } catch (\Throwable $exception) {
            @unlink($temporaryPath);
            throw $exception;
        }
    }

    /** @return array{userID: int, username: string, securityVersion: string, expiresAt: int}|null */
    private function readRecord(string $path): ?array
    {
        $contents = @file_get_contents($path);
        if (!is_string($contents) || $contents === '') {
            return null;
        }
        try {
            $record = json_decode($contents, true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }
        if (!is_array($record)
            || ($record['schemaVersion'] ?? null) !== 1
            || !is_int($record['userID'] ?? null)
            || $record['userID'] <= 0
            || !is_string($record['username'] ?? null)
            || trim($record['username']) === ''
            || !is_string($record['securityVersion'] ?? null)
            || preg_match('/^(?:initial|[a-f0-9]{64})$/D', $record['securityVersion']) !== 1
            || !is_int($record['expiresAt'] ?? null)
        ) {
            return null;
        }

        return [
            'userID' => $record['userID'],
            'username' => $record['username'],
            'securityVersion' => $record['securityVersion'],
            'expiresAt' => $record['expiresAt'],
        ];
    }

    private function tokenPath(string $token): string
    {
        return $this->directory.'/'.hash_hmac('sha256', $token, $this->secret).'.json';
    }

    private function isValidToken(string $token): bool
    {
        return preg_match('/^[A-Za-z0-9_-]{43}$/D', $token) === 1;
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Account recovery token directory is unavailable.');
        }
        if (!is_readable($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Account recovery token directory is unavailable.');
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
