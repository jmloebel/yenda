<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\Serializer\SerializerInterface;
use Webauthn\AttestationStatement\AttestationStatementSupportManager;
use Webauthn\AttestationStatement\NoneAttestationStatementSupport;
use Webauthn\AuthenticatorAssertionResponse;
use Webauthn\AuthenticatorAssertionResponseValidator;
use Webauthn\AuthenticatorAttestationResponse;
use Webauthn\AuthenticatorAttestationResponseValidator;
use Webauthn\AuthenticatorSelectionCriteria;
use Webauthn\CeremonyStep\CeremonyStepManagerFactory;
use Webauthn\CredentialRecord;
use Webauthn\Denormalizer\WebauthnSerializerFactory;
use Webauthn\PublicKeyCredential;
use Webauthn\PublicKeyCredentialCreationOptions;
use Webauthn\PublicKeyCredentialParameters;
use Webauthn\PublicKeyCredentialRequestOptions;
use Webauthn\PublicKeyCredentialRpEntity;
use Webauthn\PublicKeyCredentialUserEntity;

/**
 * Origin-bound, encrypted passkey records outside the frozen legacy schema.
 * Passkeys are an additive browser sign-in method; Java Basic remains intact.
 */
final class BrowserPasskeyStore
{
    public const MAX_CREDENTIALS_PER_USER = 10;
    public const CEREMONY_TTL_SECONDS = 300;

    private const RECORD_VERSION = 1;
    private const CIPHER = 'aes-256-gcm';

    private readonly string $directory;
    private readonly ?string $encryptionKey;
    private readonly string $rpID;
    private readonly string $rpName;
    /** @var list<string> */
    private readonly array $allowedOrigins;
    private bool $invalidOriginConfiguration = false;
    private readonly ?SerializerInterface $serializer;
    private readonly ?AuthenticatorAttestationResponseValidator $attestationValidator;
    private readonly ?AuthenticatorAssertionResponseValidator $assertionValidator;

    public function __construct(
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
        #[Autowire('%env(bool:YENDA_PASSKEYS_ENABLED)%')]
        private readonly bool $enabled,
        #[Autowire('%env(string:YENDA_PASSKEY_ENCRYPTION_KEY)%')]
        string $configuredKey,
        #[Autowire('%env(string:YENDA_PASSKEY_RP_ID)%')]
        string $rpID,
        #[Autowire('%env(string:YENDA_PASSKEY_RP_NAME)%')]
        string $rpName,
        #[Autowire('%env(string:YENDA_PASSKEY_ALLOWED_ORIGINS)%')]
        string $allowedOrigins,
    ) {
        $this->directory = $projectDir.'/var/browser-passkeys';
        $this->encryptionKey = $this->decodeKey($configuredKey);
        $this->rpID = strtolower(trim($rpID));
        $this->rpName = trim($rpName) !== '' ? trim($rpName) : 'Yenda';
        $this->allowedOrigins = $this->parseOrigins($allowedOrigins);

        if (!class_exists(WebauthnSerializerFactory::class)) {
            $this->serializer = null;
            $this->attestationValidator = null;
            $this->assertionValidator = null;

            return;
        }

        $attestationManager = new AttestationStatementSupportManager([new NoneAttestationStatementSupport()]);
        $this->serializer = (new WebauthnSerializerFactory($attestationManager))->create();
        $factory = new CeremonyStepManagerFactory();
        $factory->setAllowedOrigins($this->allowedOrigins, false);
        $this->attestationValidator = AuthenticatorAttestationResponseValidator::create($factory->creationCeremony());
        $this->assertionValidator = AuthenticatorAssertionResponseValidator::create($factory->requestCeremony());
    }

    public function isAvailable(): bool
    {
        return $this->enabled
            && $this->configurationError() === null
            && $this->serializer !== null
            && $this->attestationValidator !== null
            && $this->assertionValidator !== null;
    }

    /** @return array{ok: bool, message: string} */
    public function readiness(): array
    {
        if (!$this->enabled) {
            return ['ok' => true, 'message' => 'disabled; password sign-in remains available'];
        }
        if (($error = $this->configurationError()) !== null) {
            return ['ok' => false, 'message' => $error];
        }
        if ($this->serializer === null || $this->attestationValidator === null || $this->assertionValidator === null) {
            return ['ok' => false, 'message' => 'The maintained WebAuthn verifier is unavailable.'];
        }
        if (is_dir($this->directory) && (!is_readable($this->directory) || !is_writable($this->directory))) {
            return ['ok' => false, 'message' => 'The persistent browser-passkey directory is not readable and writable.'];
        }

        return ['ok' => true, 'message' => 'enabled for '.$this->rpID.' with exact origin allow-listing'];
    }

    /** @return array{available: bool, credentials: list<array{id: string, name: string, createdAt: string, lastUsedAt: ?string, backupEligible: bool, backedUp: bool}>} */
    public function status(YLUser $user): array
    {
        $record = $this->readForUser($user);
        $credentials = [];
        foreach ($record['credentials'] ?? [] as $item) {
            $credential = $this->credentialFromArray($item['credential']);
            $credentials[] = [
                'id' => $this->base64UrlEncode($credential->publicKeyCredentialId),
                'name' => $item['name'],
                'createdAt' => $item['createdAt'],
                'lastUsedAt' => $item['lastUsedAt'],
                'backupEligible' => $credential->backupEligible === true,
                'backedUp' => $credential->backupStatus === true,
            ];
        }

        return ['available' => $this->isAvailable(), 'credentials' => $credentials];
    }

    public function createRegistrationOptions(YLUser $user): PublicKeyCredentialCreationOptions
    {
        $this->assertAvailable();
        $record = $this->withLock($user->getId(), LOCK_EX, function () use ($user): array {
            $record = $this->readUnlocked($user) ?? $this->emptyRecord($user);
            if (count($record['credentials']) >= self::MAX_CREDENTIALS_PER_USER) {
                throw new \OverflowException('passkey_limit_reached');
            }
            $this->writeUnlocked($user->getId(), $record);

            return $record;
        });
        $exclude = [];
        foreach ($record['credentials'] as $item) {
            $exclude[] = $this->credentialFromArray($item['credential'])->getPublicKeyCredentialDescriptor();
        }
        $displayName = trim($user->getFirstName().' '.$user->getLastName());
        if ($displayName === '') {
            $displayName = $user->getUserName();
        }

        return PublicKeyCredentialCreationOptions::create(
            PublicKeyCredentialRpEntity::create($this->rpName, $this->rpID),
            PublicKeyCredentialUserEntity::create($user->getUserName(), $this->base64UrlDecode($record['userHandle']), $displayName),
            random_bytes(32),
            [PublicKeyCredentialParameters::createPk(-7), PublicKeyCredentialParameters::createPk(-257)],
            AuthenticatorSelectionCriteria::create(
                null,
                AuthenticatorSelectionCriteria::USER_VERIFICATION_REQUIREMENT_REQUIRED,
                AuthenticatorSelectionCriteria::RESIDENT_KEY_REQUIREMENT_REQUIRED,
            ),
            PublicKeyCredentialCreationOptions::ATTESTATION_CONVEYANCE_PREFERENCE_NONE,
            $exclude,
            60_000,
        );
    }

    public function createAuthenticationOptions(): PublicKeyCredentialRequestOptions
    {
        $this->assertAvailable();

        return PublicKeyCredentialRequestOptions::create(
            random_bytes(32),
            $this->rpID,
            [],
            PublicKeyCredentialRequestOptions::USER_VERIFICATION_REQUIREMENT_REQUIRED,
            60_000,
        );
    }

    public function decodeCredentialPublicID(string $publicID): string
    {
        return $this->base64UrlDecode($publicID);
    }

    public function serializeOptions(PublicKeyCredentialCreationOptions|PublicKeyCredentialRequestOptions $options): string
    {
        $this->assertAvailable();

        return $this->serializer->serialize($options, 'json');
    }

    public function deserializeCreationOptions(string $json): PublicKeyCredentialCreationOptions
    {
        $this->assertAvailable();
        $options = $this->serializer->deserialize($json, PublicKeyCredentialCreationOptions::class, 'json');
        if (!$options instanceof PublicKeyCredentialCreationOptions) {
            throw new \RuntimeException('Invalid passkey creation ceremony.');
        }

        return $options;
    }

    public function deserializeRequestOptions(string $json): PublicKeyCredentialRequestOptions
    {
        $this->assertAvailable();
        $options = $this->serializer->deserialize($json, PublicKeyCredentialRequestOptions::class, 'json');
        if (!$options instanceof PublicKeyCredentialRequestOptions) {
            throw new \RuntimeException('Invalid passkey authentication ceremony.');
        }

        return $options;
    }

    public function verifyRegistration(string $credentialJSON, PublicKeyCredentialCreationOptions $options): CredentialRecord
    {
        $this->assertAvailable();
        $credential = $this->deserializePublicKeyCredential($credentialJSON);
        if (!$credential->response instanceof AuthenticatorAttestationResponse) {
            throw new \InvalidArgumentException('Invalid passkey registration response.');
        }

        return $this->attestationValidator->check($credential->response, $options, $this->rpID);
    }

    /** @return array{userID: int, credential: CredentialRecord}|null */
    public function findCredential(string $rawCredentialID): ?array
    {
        $this->assertAvailable();
        if ($rawCredentialID === '' || strlen($rawCredentialID) > 1024 || !is_dir($this->directory)) {
            return null;
        }
        foreach (glob($this->directory.'/user-*.json') ?: [] as $path) {
            if (preg_match('/user-(\d+)\.json$/D', $path, $matches) !== 1) {
                continue;
            }
            $userID = (int) $matches[1];
            try {
                $found = $this->withLock($userID, LOCK_SH, function () use ($userID, $rawCredentialID): ?array {
                    $record = $this->readUnlockedByID($userID);
                    foreach ($record['credentials'] ?? [] as $item) {
                        $credential = $this->credentialFromArray($item['credential']);
                        if (hash_equals($credential->publicKeyCredentialId, $rawCredentialID)) {
                            return ['userID' => $userID, 'credential' => $credential];
                        }
                    }

                    return null;
                });
            } catch (\Throwable) {
                // A damaged record makes that account's passkeys unavailable,
                // but must not deny passwordless sign-in to every other user.
                continue;
            }
            if ($found !== null) {
                return $found;
            }
        }

        return null;
    }

    public function verifyAuthentication(
        string $credentialJSON,
        CredentialRecord $storedCredential,
        PublicKeyCredentialRequestOptions $options,
    ): CredentialRecord {
        $this->assertAvailable();
        $credential = $this->deserializePublicKeyCredential($credentialJSON);
        if (!$credential->response instanceof AuthenticatorAssertionResponse
            || !hash_equals($storedCredential->publicKeyCredentialId, $credential->rawId)
        ) {
            throw new \InvalidArgumentException('Invalid passkey authentication response.');
        }

        return $this->assertionValidator->check($storedCredential, $credential->response, $options, $this->rpID, null);
    }

    public function addCredential(YLUser $user, CredentialRecord $credential, string $name): string
    {
        $this->assertAvailable();
        $name = $this->normalizeName($name);

        return $this->withGlobalLock(LOCK_EX, function () use ($user, $credential, $name): string {
            if ($this->findCredential($credential->publicKeyCredentialId) !== null) {
                throw new \RuntimeException('Passkey is already registered.');
            }

            return $this->withLock($user->getId(), LOCK_EX, function () use ($user, $credential, $name): string {
                $record = $this->readUnlocked($user) ?? $this->emptyRecord($user);
                if (!hash_equals($this->base64UrlDecode($record['userHandle']), $credential->userHandle)) {
                    throw new \RuntimeException('Passkey user binding does not match.');
                }
                if (count($record['credentials']) >= self::MAX_CREDENTIALS_PER_USER) {
                    throw new \OverflowException('passkey_limit_reached');
                }
                $record['username'] = $user->getUserName();
                $now = (new \DateTimeImmutable())->format(DATE_ATOM);
                $record['credentials'][] = [
                    'name' => $name,
                    'createdAt' => $now,
                    'lastUsedAt' => null,
                    'credential' => $this->credentialToArray($credential),
                ];
                $this->writeUnlocked($user->getId(), $record);

                return $this->base64UrlEncode($credential->publicKeyCredentialId);
            });
        });
    }

    public function verifyAndUpdateAuthentication(
        YLUser $user,
        string $rawCredentialID,
        string $credentialJSON,
        PublicKeyCredentialRequestOptions $options,
    ): void
    {
        $this->assertAvailable();
        $this->withLock($user->getId(), LOCK_EX, function () use ($user, $rawCredentialID, $credentialJSON, $options): void {
            $record = $this->readUnlocked($user);
            if ($record === null) {
                throw new \RuntimeException('Passkey account record disappeared.');
            }
            foreach ($record['credentials'] as &$item) {
                $existing = $this->credentialFromArray($item['credential']);
                if (hash_equals($existing->publicKeyCredentialId, $rawCredentialID)) {
                    // Verify against the most recently persisted signature
                    // counter while the user record is exclusively locked. Two
                    // concurrent assertions can therefore never both validate
                    // against the same stale authenticator state.
                    $updated = $this->verifyAuthentication($credentialJSON, $existing, $options);
                    $item['credential'] = $this->credentialToArray($updated);
                    $item['lastUsedAt'] = (new \DateTimeImmutable())->format(DATE_ATOM);
                    $this->writeUnlocked($user->getId(), $record);

                    return;
                }
            }
            unset($item);
            throw new \RuntimeException('Passkey credential disappeared.');
        });
    }

    public function removeCredential(YLUser $user, string $publicID): bool
    {
        $this->assertAvailable();
        $rawID = $this->base64UrlDecode($publicID);

        return $this->withLock($user->getId(), LOCK_EX, function () use ($user, $rawID): bool {
            $record = $this->readUnlocked($user);
            if ($record === null) {
                return false;
            }
            foreach ($record['credentials'] as $index => $item) {
                $existing = $this->credentialFromArray($item['credential']);
                if (hash_equals($existing->publicKeyCredentialId, $rawID)) {
                    array_splice($record['credentials'], $index, 1);
                    $this->writeUnlocked($user->getId(), $record);

                    return true;
                }
            }

            return false;
        });
    }

    public function removeAll(YLUser $user): int
    {
        if (!$this->isAvailable()) {
            throw new \RuntimeException('Passkeys are unavailable.');
        }
        return $this->withLock($user->getId(), LOCK_EX, function () use ($user): int {
            $record = $this->readUnlocked($user);
            if ($record === null) {
                return 0;
            }
            $count = count($record['credentials']);
            $record['credentials'] = [];
            $this->writeUnlocked($user->getId(), $record);

            return $count;
        });
    }

    public function purgeAfterUserDeletion(int $userID): void
    {
        if ($userID <= 0) {
            throw new \InvalidArgumentException('Invalid passkey user ID.');
        }
        $this->withLock($userID, LOCK_EX, function () use ($userID): void {
            $path = $this->recordPath($userID);
            if (is_file($path) && !@unlink($path)) {
                throw new \RuntimeException('Could not purge deleted-user passkey state.');
            }
        });
        @unlink($this->lockPath($userID));
    }

    private function deserializePublicKeyCredential(string $json): PublicKeyCredential
    {
        if (strlen($json) > 65_536) {
            throw new \InvalidArgumentException('Passkey response is too large.');
        }
        $credential = $this->serializer->deserialize($json, PublicKeyCredential::class, 'json');
        if (!$credential instanceof PublicKeyCredential) {
            throw new \InvalidArgumentException('Invalid passkey response.');
        }

        return $credential;
    }

    /** @return array<string, mixed> */
    private function credentialToArray(CredentialRecord $credential): array
    {
        $value = $this->serializer->normalize($credential, 'json');
        if (!is_array($value)) {
            throw new \RuntimeException('Could not serialize passkey credential.');
        }

        return $value;
    }

    private function credentialFromArray(array $value): CredentialRecord
    {
        $credential = $this->serializer->denormalize($value, CredentialRecord::class, 'json');
        if (!$credential instanceof CredentialRecord) {
            throw new \RuntimeException('Could not restore passkey credential.');
        }

        return $credential;
    }

    private function emptyRecord(YLUser $user): array
    {
        return [
            'userID' => $user->getId(),
            'username' => $user->getUserName(),
            'userHandle' => $this->base64UrlEncode(random_bytes(32)),
            'credentials' => [],
        ];
    }

    private function readForUser(YLUser $user): ?array
    {
        if (!$this->isAvailable() || !is_dir($this->directory)) {
            return null;
        }

        return $this->withLock($user->getId(), LOCK_SH, fn (): ?array => $this->readUnlocked($user));
    }

    private function readUnlocked(YLUser $user): ?array
    {
        // The numeric database ID and random WebAuthn user handle are stable;
        // usernames are intentionally editable through the Sysop application.
        return $this->readUnlockedByID($user->getId());
    }

    private function readUnlockedByID(int $userID): ?array
    {
        $path = $this->recordPath($userID);
        if (!is_file($path)) {
            return null;
        }
        $contents = @file_get_contents($path);
        $outer = is_string($contents) ? json_decode($contents, true, 8, JSON_THROW_ON_ERROR) : null;
        if (!is_array($outer)
            || ($outer['schemaVersion'] ?? null) !== self::RECORD_VERSION
            || ($outer['userID'] ?? null) !== $userID
            || !is_string($outer['encrypted'] ?? null)
        ) {
            throw new \RuntimeException('Passkey state is malformed.');
        }

        return $this->validateRecord($this->decrypt($userID, $outer['encrypted']), $userID);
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
                throw new \RuntimeException('Could not persist passkey state.');
            }
            @chmod($temporary, 0600);
            if (!@rename($temporary, $path)) {
                throw new \RuntimeException('Could not publish passkey state.');
            }
        } catch (\Throwable $exception) {
            @unlink($temporary);
            throw $exception;
        }
    }

    private function validateRecord(array $record, int $userID): array
    {
        if (($record['userID'] ?? null) !== $userID
            || !is_string($record['username'] ?? null) || trim($record['username']) === ''
            || !is_string($record['userHandle'] ?? null)
            || strlen($this->base64UrlDecode($record['userHandle'])) !== 32
            || !is_array($record['credentials'] ?? null)
            || count($record['credentials']) > self::MAX_CREDENTIALS_PER_USER
        ) {
            throw new \RuntimeException('Passkey plaintext is malformed.');
        }
        foreach ($record['credentials'] as $item) {
            if (!is_array($item)
                || !is_string($item['name'] ?? null)
                || $this->normalizeName($item['name']) !== $item['name']
                || !$this->validDate($item['createdAt'] ?? null)
                || (($item['lastUsedAt'] ?? null) !== null && !$this->validDate($item['lastUsedAt']))
                || !is_array($item['credential'] ?? null)
            ) {
                throw new \RuntimeException('Passkey credential metadata is malformed.');
            }
            $credential = $this->credentialFromArray($item['credential']);
            if (!hash_equals($this->base64UrlDecode($record['userHandle']), $credential->userHandle)) {
                throw new \RuntimeException('Passkey user binding is invalid.');
            }
        }

        return $record;
    }

    private function encrypt(int $userID, array $record): string
    {
        $this->assertAvailable();
        $nonce = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt(
            json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES),
            self::CIPHER,
            $this->encryptionKey,
            OPENSSL_RAW_DATA,
            $nonce,
            $tag,
            'yenda-passkey|v1|'.$userID,
            16,
        );
        if (!is_string($ciphertext) || strlen($tag) !== 16) {
            throw new \RuntimeException('Could not encrypt passkey state.');
        }

        return 'v1.'.base64_encode($nonce.$tag.$ciphertext);
    }

    private function decrypt(int $userID, string $encrypted): array
    {
        $this->assertAvailable();
        [$version, $encoded] = array_pad(explode('.', $encrypted, 2), 2, '');
        $payload = $version === 'v1' ? base64_decode($encoded, true) : false;
        if (!is_string($payload) || strlen($payload) <= 28) {
            throw new \RuntimeException('Passkey ciphertext is invalid.');
        }
        $plaintext = openssl_decrypt(
            substr($payload, 28),
            self::CIPHER,
            $this->encryptionKey,
            OPENSSL_RAW_DATA,
            substr($payload, 0, 12),
            substr($payload, 12, 16),
            'yenda-passkey|v1|'.$userID,
        );
        $record = is_string($plaintext) ? json_decode($plaintext, true, 32, JSON_THROW_ON_ERROR) : null;
        if (!is_array($record)) {
            throw new \RuntimeException('Passkey state authentication failed.');
        }

        return $record;
    }

    private function configurationError(): ?string
    {
        if ($this->encryptionKey === null) {
            return 'Configure a dedicated 32-byte base64 passkey encryption key.';
        }
        if (!in_array(self::CIPHER, openssl_get_cipher_methods(), true)) {
            return 'The required AES-256-GCM OpenSSL cipher is unavailable.';
        }
        if (preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/D', $this->rpID) !== 1) {
            return 'Configure a hostname-only passkey RP ID.';
        }
        if ($this->allowedOrigins === []) {
            return 'Configure at least one exact passkey origin.';
        }
        if ($this->invalidOriginConfiguration) {
            return 'Every configured passkey origin must be an exact scheme, host and optional port without credentials, path, query or fragment.';
        }
        foreach ($this->allowedOrigins as $origin) {
            $parts = parse_url($origin);
            $host = strtolower((string) ($parts['host'] ?? ''));
            if ($host !== $this->rpID) {
                return 'Each passkey origin host must exactly match the RP ID.';
            }
            $loopback = in_array($host, ['localhost', '127.0.0.1', '::1'], true);
            if (($parts['scheme'] ?? '') !== 'https' && !(($parts['scheme'] ?? '') === 'http' && $loopback)) {
                return 'Passkey origins require HTTPS except on an explicit loopback development host.';
            }
        }

        return null;
    }

    /** @return list<string> */
    private function parseOrigins(string $configured): array
    {
        $origins = [];
        foreach (preg_split('/\s*,\s*/', trim($configured), -1, PREG_SPLIT_NO_EMPTY) ?: [] as $origin) {
            $parts = parse_url($origin);
            if (!is_array($parts)
                || !isset($parts['scheme'], $parts['host'])
                || isset($parts['user'], $parts['pass'], $parts['query'], $parts['fragment'])
                || (($parts['path'] ?? '') !== '' && ($parts['path'] ?? '') !== '/')
            ) {
                $this->invalidOriginConfiguration = true;
                continue;
            }
            $normalized = strtolower($parts['scheme']).'://'.strtolower($parts['host']);
            if (isset($parts['port'])) {
                $normalized .= ':'.$parts['port'];
            }
            $origins[$normalized] = $normalized;
        }

        return array_values($origins);
    }

    private function normalizeName(string $name): string
    {
        $name = trim((string) preg_replace('/\s+/', ' ', $name));
        if ($name === '') {
            $name = 'Passkey';
        }

        return mb_substr($name, 0, 80);
    }

    private function validDate(mixed $value): bool
    {
        if (!is_string($value)) {
            return false;
        }
        $date = \DateTimeImmutable::createFromFormat(DATE_ATOM, $value);

        return $date !== false && $date->format(DATE_ATOM) === $value;
    }

    private function withLock(int $userID, int $operation, callable $callback): mixed
    {
        $this->ensureDirectory();
        $lock = @fopen($this->lockPath($userID), 'c+');
        if (!is_resource($lock)) {
            throw new \RuntimeException('Passkey lock is unavailable.');
        }
        @chmod($this->lockPath($userID), 0600);
        try {
            if (!flock($lock, $operation)) {
                throw new \RuntimeException('Passkey lock could not be acquired.');
            }

            return $callback();
        } finally {
            @flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function withGlobalLock(int $operation, callable $callback): mixed
    {
        $this->ensureDirectory();
        $path = $this->directory.'/credential-index.lock';
        $lock = @fopen($path, 'c+');
        if (!is_resource($lock)) {
            throw new \RuntimeException('Passkey credential-index lock is unavailable.');
        }
        @chmod($path, 0600);
        try {
            if (!flock($lock, $operation)) {
                throw new \RuntimeException('Passkey credential-index lock could not be acquired.');
            }

            return $callback();
        } finally {
            @flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function ensureDirectory(): void
    {
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0750, true) && !is_dir($this->directory)) {
            throw new \RuntimeException('Passkey directory is unavailable.');
        }
        if (!is_readable($this->directory) || !is_writable($this->directory)) {
            throw new \RuntimeException('Passkey directory is unavailable.');
        }
    }

    private function assertAvailable(): void
    {
        if (!$this->isAvailable()) {
            throw new \RuntimeException('Passkeys are not configured.');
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

    private function decodeKey(string $configured): ?string
    {
        $configured = trim($configured);
        if (str_starts_with($configured, 'base64:')) {
            $decoded = base64_decode(substr($configured, 7), true);

            return is_string($decoded) && strlen($decoded) === 32 ? $decoded : null;
        }

        return null;
    }

    private function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private function base64UrlDecode(string $value): string
    {
        if ($value === '' || preg_match('/^[A-Za-z0-9_-]+$/D', $value) !== 1) {
            throw new \InvalidArgumentException('Invalid base64url value.');
        }
        $decoded = base64_decode(strtr($value, '-_', '+/').str_repeat('=', (4 - strlen($value) % 4) % 4), true);
        if (!is_string($decoded)) {
            throw new \InvalidArgumentException('Invalid base64url value.');
        }

        return $decoded;
    }
}
