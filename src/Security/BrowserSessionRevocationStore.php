<?php

namespace App\Security;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * File-backed per-user security generations for immediate global revocation.
 *
 * Generations deliberately live outside PHP session storage: changing a
 * password invalidates every browser session and notification credential for
 * that user without enumerating or deleting individual session files.
 */
final class BrowserSessionRevocationStore
{
    public const INITIAL_VERSION = 'initial';

    private readonly string $directory;

    public function __construct(
        #[Autowire('%kernel.secret%')]
        private readonly string $secret,
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
    ) {
        $this->directory = $projectDir.'/var/browser-session-revocations';
    }

    public function currentVersion(int $userID): string
    {
        $this->assertUserID($userID);
        if (!is_dir($this->directory)) {
            return self::INITIAL_VERSION;
        }
        if (!is_readable($this->directory)) {
            throw new \RuntimeException('Browser session revocation storage is unreadable.');
        }

        $path = $this->versionPath($userID);
        if (!is_file($path)) {
            return self::INITIAL_VERSION;
        }

        $version = @file_get_contents($path);
        if (!is_string($version) || preg_match('/^[a-f0-9]{64}$/D', $version) !== 1) {
            throw new \RuntimeException('Browser session revocation state is invalid.');
        }

        return $version;
    }

    public function revokeAllForUser(int $userID): string
    {
        $this->assertUserID($userID);
        $this->ensureDirectory();

        $version = bin2hex(random_bytes(32));
        $path = $this->versionPath($userID);
        $temporaryPath = $path.'.tmp-'.bin2hex(random_bytes(4));
        try {
            if (file_put_contents($temporaryPath, $version, LOCK_EX) === false) {
                throw new \RuntimeException('Could not persist browser session revocation state.');
            }
            @chmod($temporaryPath, 0600);
            if (!@rename($temporaryPath, $path)) {
                throw new \RuntimeException('Could not publish browser session revocation state.');
            }
        } catch (\Throwable $exception) {
            @unlink($temporaryPath);
            throw $exception;
        }

        return $version;
    }

    private function versionPath(int $userID): string
    {
        return $this->directory.'/'.hash_hmac('sha256', 'user|'.$userID, $this->secret).'.version';
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Browser session revocation directory is unavailable.');
        }
        if (!is_readable($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Browser session revocation directory is unavailable.');
        }
    }

    private function assertUserID(int $userID): void
    {
        if ($userID <= 0) {
            throw new \InvalidArgumentException('Invalid user identifier for browser session revocation.');
        }
    }
}
