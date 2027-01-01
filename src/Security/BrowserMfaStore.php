<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Encrypted, file-backed browser-MFA state kept outside the legacy schema.
 *
 * Java/Basic authentication deliberately remains password-only. This store is
 * used exclusively by the modern cookie-session entry flow.
 */
final class BrowserMfaStore
{
    public const RECOVERY_CODE_COUNT = 10;
    public const TOTP_PERIOD_SECONDS = 30;

    private const CIPHER = 'aes-256-gcm';
    private const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    private const RECORD_VERSION = 1;
    private const TOTP_DIGITS = 6;
    private const TOTP_WINDOW = 1;

    private readonly string $directory;
    private readonly ?string $encryptionKey;

    public function __construct(
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
        #[Autowire('%env(bool:YENDA_BROWSER_MFA_ENABLED)%')]
        private readonly bool $enabled,
        #[Autowire('%env(string:YENDA_BROWSER_MFA_ENCRYPTION_KEY)%')]
        string $configuredKey,
    ) {
        $this->directory = $projectDir.'/var/browser-mfa';
        $this->encryptionKey = $this->decodeKey($configuredKey);
    }

    public function isAvailable(): bool
    {
        return $this->enabled
            && $this->encryptionKey !== null
            && in_array(self::CIPHER, openssl_get_cipher_methods(), true);
    }

    /** @return array{ok: bool, message: string} */
    public function readiness(): array
    {
        $directoryExists = is_dir($this->directory);
        $directoryUsable = !$directoryExists
            || (is_readable($this->directory) && is_writable($this->directory));
        $hasRecords = $directoryExists && (glob($this->directory.'/user-*.json') ?: []) !== [];

        if (!$this->enabled) {
            if ($directoryExists && !is_readable($this->directory)) {
                return ['ok' => false, 'message' => 'Browser MFA is disabled and persistent enrollment state cannot be inspected safely.'];
            }

            return $hasRecords
                ? ['ok' => false, 'message' => 'Browser MFA is disabled while enrollment records exist; re-enable it before deployment.']
                : ['ok' => true, 'message' => 'disabled; no enrollment records found'];
        }
        if ($this->encryptionKey === null) {
            return ['ok' => false, 'message' => 'Configure a dedicated 32-byte base64 browser-MFA encryption key.'];
        }
        if (!in_array(self::CIPHER, openssl_get_cipher_methods(), true)) {
            return ['ok' => false, 'message' => 'The required AES-256-GCM OpenSSL cipher is unavailable.'];
        }
        if (!$directoryUsable) {
            return ['ok' => false, 'message' => 'The persistent browser-MFA directory is not readable and writable.'];
        }

        return ['ok' => true, 'message' => 'enabled with protected persistent storage'];
    }

    /** @return array{available: bool, enabled: bool, enrolledAt: ?string, recoveryCodesRemaining: int} */
    public function status(YLUser $user): array
    {
        if (!$this->isAvailable() && $this->recordExists($user->getId())) {
            return [
                'available' => false,
                'enabled' => true,
                'enrolledAt' => null,
                'recoveryCodesRemaining' => 0,
            ];
        }
        $record = $this->readForUser($user);

        return [
            'available' => $this->isAvailable(),
            'enabled' => $record !== null,
            'enrolledAt' => $record['enrolledAt'] ?? null,
            'recoveryCodesRemaining' => count($record['recoveryCodeHashes'] ?? []),
        ];
    }

    public function isEnabled(YLUser $user): bool
    {
        if (!$this->isAvailable() && $this->recordExists($user->getId())) {
            throw new \RuntimeException('An enrolled browser MFA account cannot be verified because MFA is unavailable.');
        }

        return $this->readForUser($user) !== null;
    }

    public function createSecret(): string
    {
        $this->assertAvailable();

        return $this->base32Encode(random_bytes(20));
    }

    /**
     * @return list<string> Recovery codes are returned once and only their
     * HMAC fingerprints are persisted.
     */
    public function enable(YLUser $user, string $secret, int $acceptedCounter): array
    {
        $this->assertAvailable();
        if (!$this->isValidSecret($secret) || $acceptedCounter < 0) {
            throw new \InvalidArgumentException('Invalid browser MFA enrollment state.');
        }

        $codes = $this->generateRecoveryCodes();
        $record = [
            'userID' => $user->getId(),
            'username' => $user->getUserName(),
            'secret' => $secret,
            'lastTotpCounter' => $acceptedCounter,
            'recoveryCodeHashes' => array_map($this->recoveryHash(...), $codes),
            'enrolledAt' => (new \DateTimeImmutable())->format(DATE_ATOM),
        ];
        $this->withLock($user->getId(), LOCK_EX, function () use ($user, $record): void {
            if ($this->readUnlocked($user) !== null) {
                throw new \RuntimeException('Browser MFA is already enabled.');
            }
            $this->writeUnlocked($user->getId(), $record);
        });

        return $codes;
    }

    /** @return array{method: 'totp'|'recovery_code', recoveryCodesRemaining: int}|null */
    public function verify(YLUser $user, string $credential, ?int $timestamp = null): ?array
    {
        if (!$this->isAvailable()) {
            return null;
        }

        return $this->withLock($user->getId(), LOCK_EX, function () use ($user, $credential, $timestamp): ?array {
            $record = $this->readUnlocked($user);
            if ($record === null) {
                return null;
            }

            $normalizedTotp = preg_replace('/\s+/', '', $credential);
            if (is_string($normalizedTotp) && preg_match('/^\d{6}$/D', $normalizedTotp) === 1) {
                $counter = $this->matchingCounter(
                    $record['secret'],
                    $normalizedTotp,
                    $timestamp ?? time(),
                    $record['lastTotpCounter'],
                );
                if ($counter !== null) {
                    $record['lastTotpCounter'] = $counter;
                    $this->writeUnlocked($user->getId(), $record);

                    return [
                        'method' => 'totp',
                        'recoveryCodesRemaining' => count($record['recoveryCodeHashes']),
                    ];
                }
            }

            $recoveryHash = $this->recoveryHash($credential);
            foreach ($record['recoveryCodeHashes'] as $index => $storedHash) {
                if (hash_equals($storedHash, $recoveryHash)) {
                    array_splice($record['recoveryCodeHashes'], $index, 1);
                    $this->writeUnlocked($user->getId(), $record);

                    return [
                        'method' => 'recovery_code',
                        'recoveryCodesRemaining' => count($record['recoveryCodeHashes']),
                    ];
                }
            }

            return null;
        });
    }

    /** @return list<string> */
    public function regenerateRecoveryCodes(YLUser $user): array
    {
        $this->assertAvailable();
        $codes = $this->generateRecoveryCodes();
        $this->withLock($user->getId(), LOCK_EX, function () use ($user, $codes): void {
            $record = $this->readUnlocked($user);
            if ($record === null) {
                throw new \RuntimeException('Browser MFA is not enabled.');
            }
            $record['recoveryCodeHashes'] = array_map($this->recoveryHash(...), $codes);
            $this->writeUnlocked($user->getId(), $record);
        });

        return $codes;
    }

    public function disable(YLUser $user): bool
    {
        if (!$this->isAvailable()) {
            return false;
        }

        return $this->withLock($user->getId(), LOCK_EX, function () use ($user): bool {
            $path = $this->recordPath($user->getId());
            if (!is_file($path)) {
                return false;
            }
            if (!@unlink($path)) {
                throw new \RuntimeException('Could not remove browser MFA state.');
            }

            return true;
        });
    }

    /**
     * Remove state only after the owning database account was committed as
     * deleted. This deliberately does not require the encryption key: an
     * unreadable orphan must not block production readiness or a future ID.
     */
    public function purgeAfterUserDeletion(int $userID): void
    {
        if ($userID <= 0) {
            throw new \InvalidArgumentException('Invalid browser MFA user ID.');
        }
        $this->withLock($userID, LOCK_EX, function () use ($userID): void {
            $path = $this->recordPath($userID);
            if (is_file($path) && !@unlink($path)) {
                throw new \RuntimeException('Could not purge deleted-user browser MFA state.');
            }
        });
        @unlink($this->lockPath($userID));
    }

    public function verifyTotpSecret(string $secret, string $code, ?int $timestamp = null): ?int
    {
        $normalized = preg_replace('/\s+/', '', $code);
        if (!$this->isValidSecret($secret)
            || !is_string($normalized)
            || preg_match('/^\d{6}$/D', $normalized) !== 1
        ) {
            return null;
        }

        return $this->matchingCounter($secret, $normalized, $timestamp ?? time(), -1);
    }

    /** @return array{userID: int, username: string, secret: string, lastTotpCounter: int, recoveryCodeHashes: list<string>, enrolledAt: string}|null */
    private function readForUser(YLUser $user): ?array
    {
        if (!$this->isAvailable() || !is_dir($this->directory)) {
            return null;
        }

        return $this->withLock($user->getId(), LOCK_SH, fn (): ?array => $this->readUnlocked($user));
    }

    /** @return array{userID: int, username: string, secret: string, lastTotpCounter: int, recoveryCodeHashes: list<string>, enrolledAt: string}|null */
    private function readUnlocked(YLUser $user): ?array
    {
        $path = $this->recordPath($user->getId());
        if (!is_file($path)) {
            return null;
        }
        $contents = @file_get_contents($path);
        if (!is_string($contents) || $contents === '') {
            throw new \RuntimeException('Browser MFA state is unreadable.');
        }
        $outer = json_decode($contents, true, 8, JSON_THROW_ON_ERROR);
        if (!is_array($outer)
            || ($outer['schemaVersion'] ?? null) !== self::RECORD_VERSION
            || ($outer['userID'] ?? null) !== $user->getId()
            || !is_string($outer['encrypted'] ?? null)
        ) {
            throw new \RuntimeException('Browser MFA state is malformed.');
        }

        $record = $this->decrypt($user->getId(), $outer['encrypted']);
        if ($record['userID'] !== $user->getId()
            || !hash_equals(mb_strtolower($record['username']), mb_strtolower($user->getUserName()))
        ) {
            throw new \RuntimeException('Browser MFA account binding is invalid.');
        }

        return $record;
    }

    private function writeUnlocked(int $userID, array $record): void
    {
        $this->ensureDirectory();
        $outer = json_encode([
            'schemaVersion' => self::RECORD_VERSION,
            'userID' => $userID,
            'encrypted' => $this->encrypt($userID, $record),
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        $path = $this->recordPath($userID);
        $temporary = $path.'.tmp-'.bin2hex(random_bytes(4));
        try {
            if (file_put_contents($temporary, $outer, LOCK_EX) === false) {
                throw new \RuntimeException('Could not persist browser MFA state.');
            }
            @chmod($temporary, 0600);
            if (!@rename($temporary, $path)) {
                throw new \RuntimeException('Could not publish browser MFA state.');
            }
        } catch (\Throwable $exception) {
            @unlink($temporary);
            throw $exception;
        }
    }

    private function encrypt(int $userID, array $record): string
    {
        $this->assertAvailable();
        $plaintext = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        $nonce = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt(
            $plaintext,
            self::CIPHER,
            $this->encryptionKey,
            OPENSSL_RAW_DATA,
            $nonce,
            $tag,
            $this->aad($userID),
            16,
        );
        if (!is_string($ciphertext) || strlen($tag) !== 16) {
            throw new \RuntimeException('Could not encrypt browser MFA state.');
        }

        return 'v1.'.base64_encode($nonce.$tag.$ciphertext);
    }

    /** @return array{userID: int, username: string, secret: string, lastTotpCounter: int, recoveryCodeHashes: list<string>, enrolledAt: string} */
    private function decrypt(int $userID, string $encrypted): array
    {
        $this->assertAvailable();
        [$version, $encoded] = array_pad(explode('.', $encrypted, 2), 2, '');
        $payload = $version === 'v1' ? base64_decode($encoded, true) : false;
        if (!is_string($payload) || strlen($payload) <= 28) {
            throw new \RuntimeException('Browser MFA ciphertext is invalid.');
        }
        $plaintext = openssl_decrypt(
            substr($payload, 28),
            self::CIPHER,
            $this->encryptionKey,
            OPENSSL_RAW_DATA,
            substr($payload, 0, 12),
            substr($payload, 12, 16),
            $this->aad($userID),
        );
        if (!is_string($plaintext)) {
            throw new \RuntimeException('Browser MFA authentication failed.');
        }
        $record = json_decode($plaintext, true, 8, JSON_THROW_ON_ERROR);
        if (!is_array($record)
            || !is_int($record['userID'] ?? null)
            || !is_string($record['username'] ?? null)
            || trim($record['username']) === ''
            || !is_string($record['secret'] ?? null)
            || !$this->isValidSecret($record['secret'])
            || !is_int($record['lastTotpCounter'] ?? null)
            || !is_array($record['recoveryCodeHashes'] ?? null)
            || count($record['recoveryCodeHashes']) > self::RECOVERY_CODE_COUNT
            || !is_string($record['enrolledAt'] ?? null)
            || !$this->isDate($record['enrolledAt'])
        ) {
            throw new \RuntimeException('Browser MFA plaintext is malformed.');
        }
        foreach ($record['recoveryCodeHashes'] as $hash) {
            if (!is_string($hash) || preg_match('/^[a-f0-9]{64}$/D', $hash) !== 1) {
                throw new \RuntimeException('Browser MFA recovery state is malformed.');
            }
        }

        return $record;
    }

    private function matchingCounter(string $secret, string $code, int $timestamp, int $lastAccepted): ?int
    {
        $current = intdiv(max(0, $timestamp), self::TOTP_PERIOD_SECONDS);
        for ($offset = -self::TOTP_WINDOW; $offset <= self::TOTP_WINDOW; ++$offset) {
            $counter = $current + $offset;
            if ($counter <= $lastAccepted || $counter < 0) {
                continue;
            }
            if (hash_equals($this->totpAtCounter($secret, $counter), $code)) {
                return $counter;
            }
        }

        return null;
    }

    private function totpAtCounter(string $secret, int $counter): string
    {
        $binarySecret = $this->base32Decode($secret);
        $message = pack('N2', intdiv($counter, 0x100000000), $counter & 0xffffffff);
        $digest = hash_hmac('sha1', $message, $binarySecret, true);
        $offset = ord($digest[19]) & 0x0f;
        $value = ((ord($digest[$offset]) & 0x7f) << 24)
            | ((ord($digest[$offset + 1]) & 0xff) << 16)
            | ((ord($digest[$offset + 2]) & 0xff) << 8)
            | (ord($digest[$offset + 3]) & 0xff);

        return str_pad((string) ($value % (10 ** self::TOTP_DIGITS)), self::TOTP_DIGITS, '0', STR_PAD_LEFT);
    }

    /** @return list<string> */
    private function generateRecoveryCodes(): array
    {
        $codes = [];
        while (count($codes) < self::RECOVERY_CODE_COUNT) {
            $raw = substr($this->base32Encode(random_bytes(7)), 0, 10);
            $code = substr($raw, 0, 5).'-'.substr($raw, 5, 5);
            $codes[$code] = $code;
        }

        return array_values($codes);
    }

    private function recoveryHash(string $code): string
    {
        $normalized = strtoupper((string) preg_replace('/[^A-Za-z2-7]/', '', $code));

        return hash_hmac('sha256', 'recovery|'.$normalized, $this->encryptionKey ?? 'unavailable');
    }

    private function base32Encode(string $bytes): string
    {
        $bits = '';
        foreach (str_split($bytes) as $byte) {
            $bits .= str_pad(decbin(ord($byte)), 8, '0', STR_PAD_LEFT);
        }
        $encoded = '';
        foreach (str_split($bits, 5) as $chunk) {
            $encoded .= self::BASE32_ALPHABET[bindec(str_pad($chunk, 5, '0', STR_PAD_RIGHT))];
        }

        return $encoded;
    }

    private function base32Decode(string $encoded): string
    {
        $bits = '';
        foreach (str_split($encoded) as $character) {
            $index = strpos(self::BASE32_ALPHABET, $character);
            if ($index === false) {
                throw new \InvalidArgumentException('Invalid base32 secret.');
            }
            $bits .= str_pad(decbin($index), 5, '0', STR_PAD_LEFT);
        }
        $decoded = '';
        foreach (str_split($bits, 8) as $chunk) {
            if (strlen($chunk) === 8) {
                $decoded .= chr(bindec($chunk));
            }
        }

        return $decoded;
    }

    private function withLock(int $userID, int $operation, callable $callback): mixed
    {
        $this->ensureDirectory();
        $lock = @fopen($this->lockPath($userID), 'c+');
        if (!is_resource($lock)) {
            throw new \RuntimeException('Browser MFA lock is unavailable.');
        }
        @chmod($this->lockPath($userID), 0600);
        try {
            if (!flock($lock, $operation)) {
                throw new \RuntimeException('Browser MFA lock could not be acquired.');
            }

            return $callback();
        } finally {
            @flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function recordPath(int $userID): string
    {
        return $this->directory.'/user-'.$userID.'.json';
    }

    private function lockPath(int $userID): string
    {
        return $this->directory.'/user-'.$userID.'.lock';
    }

    private function recordExists(int $userID): bool
    {
        return is_file($this->recordPath($userID));
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Browser MFA directory is unavailable.');
        }
        if (!is_readable($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Browser MFA directory is unavailable.');
        }
    }

    private function assertAvailable(): void
    {
        if (!$this->isAvailable()) {
            throw new \RuntimeException('Browser MFA is not configured.');
        }
    }

    private function isValidSecret(string $secret): bool
    {
        return preg_match('/^[A-Z2-7]{32}$/D', $secret) === 1;
    }

    private function isDate(string $value): bool
    {
        $date = \DateTimeImmutable::createFromFormat(DATE_ATOM, $value);

        return $date !== false && $date->format(DATE_ATOM) === $value;
    }

    private function aad(int $userID): string
    {
        return 'yenda-browser-mfa:v1:user:'.$userID;
    }

    private function decodeKey(string $configuredKey): ?string
    {
        if (!str_starts_with($configuredKey, 'base64:')) {
            return null;
        }
        $decoded = base64_decode(substr($configuredKey, 7), true);

        return is_string($decoded) && strlen($decoded) === 32 ? $decoded : null;
    }
}
