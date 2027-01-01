<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Staged adaptive password storage for the Java-era yluser table.
 *
 * The legacy salt/hash remain available for rollback until an operator
 * explicitly retires them. An Argon2id row becomes authoritative as soon as
 * it exists; encrypted current legacy material makes retirement reversible.
 */
final class LegacyPasswordHashManager
{
    public const CREDENTIAL_TABLE = 'yenda_user_credential';
    public const MIGRATION_DISABLED = 'off';
    public const MIGRATION_ON_SUCCESS = 'on-success';

    private const ARGON_OPTIONS = [
        'memory_cost' => 65536,
        'time_cost' => 4,
        'threads' => 1,
    ];
    private const CIPHER = 'aes-256-gcm';
    private const SECRET_VERSION = 'v1';

    private ?bool $credentialTableAvailable = null;
    private readonly string $migrationMode;
    private readonly bool $migrationModeValid;
    private readonly ?string $rollbackKey;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly LoggerInterface $logger,
        #[Autowire('%env(string:YENDA_PASSWORD_HASH_MIGRATION)%')]
        string $migrationMode,
        #[Autowire('%env(string:YENDA_PASSWORD_ROLLBACK_KEY)%')]
        string $rollbackKey,
    ) {
        $this->migrationModeValid = in_array(
            $migrationMode,
            [self::MIGRATION_DISABLED, self::MIGRATION_ON_SUCCESS],
            true,
        );
        $this->migrationMode = $this->migrationModeValid
            ? $migrationMode
            : self::MIGRATION_DISABLED;
        $this->rollbackKey = $this->decodeRollbackKey($rollbackKey);
    }

    /**
     * Verify either the additive adaptive credential or the unchanged Java
     * SHA-256 verifier. An adaptive row is authoritative so a stale retained
     * legacy verifier can never resurrect an old password.
     */
    public function verifyAndUpgrade(YLUser $user, string $password): bool
    {
        $credential = $this->findCredential($user->getId());
        if (is_array($credential)) {
            $adaptiveHash = (string) ($credential['adaptive_hash'] ?? '');
            if (!$this->isAdaptiveHash($adaptiveHash) || !password_verify($password, $adaptiveHash)) {
                return false;
            }

            if (password_needs_rehash($adaptiveHash, PASSWORD_ARGON2ID, self::ARGON_OPTIONS)) {
                $this->rehashAdaptiveCredentialBestEffort($user->getId(), $password);
            }

            return true;
        }

        if (!$this->verifyLegacyPassword($user, $password)) {
            return false;
        }

        if ($this->migrationMode === self::MIGRATION_ON_SUCCESS) {
            $this->migrateAfterSuccessfulLegacyVerification($user, $password);
        }

        return true;
    }

    /**
     * Persist a new password inside the caller's transaction. During an active
     * rollout this updates the adaptive verifier and current rollback material;
     * otherwise it preserves the exact Java-compatible hashing behavior.
     */
    public function setPassword(YLUser $user, string $password): void
    {
        $credential = $user->getId() > 0 ? $this->findCredential($user->getId()) : null;
        $adaptiveRequired = is_array($credential) || $this->migrationMode === self::MIGRATION_ON_SUCCESS;
        if (!$adaptiveRequired) {
            $user->setPassword($password);

            return;
        }
        if ($user->getId() <= 0) {
            throw new \LogicException('The user must be persisted before adaptive password storage is initialized.');
        }
        $this->assertMigrationWritesReady();

        $legacySalt = bin2hex(random_bytes(32));
        $legacyHash = hash('sha256', $legacySalt.$password);
        $legacyRetired = (int) ($credential['legacy_retired'] ?? 0) === 1;
        if ($legacyRetired) {
            $user->setSalt('retired:'.bin2hex(random_bytes(24)));
            $user->setPasswordHash(bin2hex(random_bytes(32)));
        } else {
            $user->setSalt($legacySalt);
            $user->setPasswordHash($legacyHash);
        }

        $this->upsertCredential(
            $user->getId(),
            $this->hashAdaptivePassword($password),
            $this->encryptRollbackMaterial($user->getId(), $legacySalt, $legacyHash),
            $legacyRetired,
        );
    }

    /**
     * @return array{
     *   migrationMode: string,
     *   migrationModeValid: bool,
     *   argon2idAvailable: bool,
     *   tableAvailable: bool,
     *   rollbackKeyConfigured: bool,
     *   migrationReady: bool,
     *   users: int,
     *   adaptive: int,
     *   retainedLegacy: int,
     *   retiredLegacy: int,
     *   invalidAdaptive: int,
     *   rollbackVerified: int,
     *   invalidRollback: int,
     *   pendingLegacy: int
     * }
     */
    public function audit(): array
    {
        $connection = $this->getConnection();
        $users = (int) $connection->fetchOne('SELECT COUNT(*) FROM yluser');
        $argon2idAvailable = in_array('argon2id', password_algos(), true);
        $summary = [
            'migrationMode' => $this->migrationMode,
            'migrationModeValid' => $this->migrationModeValid,
            'argon2idAvailable' => $argon2idAvailable,
            'tableAvailable' => $this->hasCredentialTable(),
            'rollbackKeyConfigured' => $this->rollbackKey !== null,
            'migrationReady' => $argon2idAvailable && $this->hasCredentialTable() && $this->rollbackKey !== null,
            'users' => $users,
            'adaptive' => 0,
            'retainedLegacy' => 0,
            'retiredLegacy' => 0,
            'invalidAdaptive' => 0,
            'rollbackVerified' => 0,
            'invalidRollback' => 0,
            'pendingLegacy' => $users,
        ];
        if (!$summary['tableAvailable']) {
            return $summary;
        }

        $rows = $connection->fetchAllAssociative(
            'SELECT credential.user_id, credential.adaptive_hash, credential.rollback_secret, '
            .'credential.legacy_retired, user.salt, user.passwordhash '
            .'FROM '.self::CREDENTIAL_TABLE.' credential '
            .'JOIN yluser user ON user.id = credential.user_id',
        );
        foreach ($rows as $row) {
            if ($this->isAdaptiveHash((string) ($row['adaptive_hash'] ?? ''))) {
                $summary['adaptive']++;
            } else {
                $summary['invalidAdaptive']++;
            }
            $legacyRetired = (int) ($row['legacy_retired'] ?? 0) === 1;
            if ($legacyRetired) {
                $summary['retiredLegacy']++;
            } else {
                $summary['retainedLegacy']++;
            }

            try {
                $material = $this->decryptRollbackMaterial(
                    (int) $row['user_id'],
                    (string) ($row['rollback_secret'] ?? ''),
                );
                if (!$legacyRetired
                    && (!hash_equals($material['salt'], (string) $row['salt'])
                        || !hash_equals($material['hash'], (string) $row['passwordhash']))
                ) {
                    throw new \RuntimeException('Retained verifier does not match its rollback material.');
                }
                $summary['rollbackVerified']++;
            } catch (\Throwable) {
                $summary['invalidRollback']++;
            }
        }
        $summary['pendingLegacy'] = max(0, $users - count($rows));

        return $summary;
    }

    /** Retire every validated legacy verifier that already has an adaptive row. */
    public function retireLegacyVerifiers(): int
    {
        $this->assertMigrationWritesReady();
        $audit = $this->audit();
        if ($audit['invalidAdaptive'] > 0 || $audit['invalidRollback'] > 0) {
            throw new \RuntimeException('Credential audit failed; no legacy verifier was retired.');
        }
        $connection = $this->getConnection();
        $connection->beginTransaction();
        try {
            $rows = $connection->fetchAllAssociative(
                'SELECT credential.user_id, credential.adaptive_hash, credential.rollback_secret, '
                .'user.salt, user.passwordhash FROM '.self::CREDENTIAL_TABLE.' credential '
                .'JOIN yluser user ON user.id = credential.user_id '
                .'WHERE credential.legacy_retired = 0 ORDER BY credential.user_id'
                .$this->writeLockClause($connection),
            );
            foreach ($rows as $row) {
                $userID = (int) $row['user_id'];
                $material = $this->decryptRollbackMaterial($userID, (string) $row['rollback_secret']);
                if (!$this->isAdaptiveHash((string) $row['adaptive_hash'])
                    || !hash_equals($material['salt'], (string) $row['salt'])
                    || !hash_equals($material['hash'], (string) $row['passwordhash'])
                ) {
                    throw new \RuntimeException(sprintf(
                        'Credential %d cannot be retired because its rollback material failed validation.',
                        $userID,
                    ));
                }
            }

            $now = (int) floor(microtime(true) * 1000);
            foreach ($rows as $row) {
                $userID = (int) $row['user_id'];
                $connection->update('yluser', [
                    'salt' => 'retired:'.bin2hex(random_bytes(24)),
                    'passwordhash' => bin2hex(random_bytes(32)),
                ], ['id' => $userID]);
                $connection->update(self::CREDENTIAL_TABLE, [
                    'legacy_retired' => 1,
                    'updated_at' => $now,
                ], ['user_id' => $userID]);
            }
            $connection->commit();
            $this->getEntityManager()->clear();

            return count($rows);
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            throw $exception;
        }
    }

    /** Restore current legacy verifiers so a pre-adaptive release can be used. */
    public function restoreLegacyVerifiers(): int
    {
        $this->assertMigrationWritesReady();
        $connection = $this->getConnection();
        $connection->beginTransaction();
        try {
            $rows = $connection->fetchAllAssociative(
                'SELECT user_id, rollback_secret FROM '.self::CREDENTIAL_TABLE.' '
                .'WHERE legacy_retired = 1 ORDER BY user_id'.$this->writeLockClause($connection),
            );
            $materials = [];
            foreach ($rows as $row) {
                $userID = (int) $row['user_id'];
                $materials[$userID] = $this->decryptRollbackMaterial(
                    $userID,
                    (string) $row['rollback_secret'],
                );
            }

            $now = (int) floor(microtime(true) * 1000);
            foreach ($materials as $userID => $material) {
                $connection->update('yluser', [
                    'salt' => $material['salt'],
                    'passwordhash' => $material['hash'],
                ], ['id' => $userID]);
                $connection->update(self::CREDENTIAL_TABLE, [
                    'legacy_retired' => 0,
                    'updated_at' => $now,
                ], ['user_id' => $userID]);
            }
            $connection->commit();
            $this->getEntityManager()->clear();

            return count($materials);
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            throw $exception;
        }
    }

    private function verifyLegacyPassword(YLUser $user, string $password): bool
    {
        $storedHash = $user->getPasswordHash();
        $expectedHash = hash('sha256', $user->getSalt().$password);

        return strlen($storedHash) === 64 && hash_equals($storedHash, $expectedHash);
    }

    private function migrateAfterSuccessfulLegacyVerification(YLUser $user, string $password): void
    {
        if (!$this->hasCredentialTable() || $this->rollbackKey === null) {
            $this->logger->warning('Adaptive password migration is enabled but its storage is not ready.', [
                'userID' => $user->getId(),
                'tableAvailable' => $this->hasCredentialTable(),
                'rollbackKeyConfigured' => $this->rollbackKey !== null,
            ]);

            return;
        }

        $connection = $this->getConnection();
        $connection->beginTransaction();
        try {
            $this->upsertCredential(
                $user->getId(),
                $this->hashAdaptivePassword($password),
                $this->encryptRollbackMaterial($user->getId(), $user->getSalt(), $user->getPasswordHash()),
                false,
            );
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            // Credential migration is deliberately best-effort: a verified
            // password must never become a failed login because rollout
            // storage is temporarily unavailable.
            $this->logger->warning('Could not migrate a verified legacy password.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);
        }
    }

    private function rehashAdaptiveCredentialBestEffort(int $userID, string $password): void
    {
        try {
            $this->getConnection()->update(self::CREDENTIAL_TABLE, [
                'adaptive_hash' => $this->hashAdaptivePassword($password),
                'updated_at' => (int) floor(microtime(true) * 1000),
            ], ['user_id' => $userID]);
        } catch (\Throwable $exception) {
            $this->logger->warning('Could not refresh an adaptive password verifier.', [
                'userID' => $userID,
                'exception' => $exception,
            ]);
        }
    }

    /** @return array<string, mixed>|null */
    private function findCredential(int $userID): ?array
    {
        if ($userID <= 0 || !$this->hasCredentialTable()) {
            return null;
        }

        try {
            $row = $this->getConnection()->fetchAssociative(
                'SELECT user_id, adaptive_hash, rollback_secret, legacy_retired '
                .'FROM '.self::CREDENTIAL_TABLE.' WHERE user_id = :userID',
                ['userID' => $userID],
            );

            return is_array($row) ? $row : null;
        } catch (\Throwable $exception) {
            $this->logger->warning('Adaptive credential storage could not be read.', [
                'userID' => $userID,
                'exception' => $exception,
            ]);

            return null;
        }
    }

    private function upsertCredential(
        int $userID,
        string $adaptiveHash,
        string $rollbackSecret,
        bool $legacyRetired,
    ): void {
        $connection = $this->getConnection();
        $now = (int) floor(microtime(true) * 1000);
        $exists = (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM '.self::CREDENTIAL_TABLE.' WHERE user_id = :userID',
            ['userID' => $userID],
        );
        $values = [
            'adaptive_hash' => $adaptiveHash,
            'rollback_secret' => $rollbackSecret,
            'legacy_retired' => $legacyRetired ? 1 : 0,
            'updated_at' => $now,
        ];
        if ($exists === 0) {
            $connection->insert(self::CREDENTIAL_TABLE, ['user_id' => $userID, 'created_at' => $now] + $values);

            return;
        }
        $connection->update(self::CREDENTIAL_TABLE, $values, ['user_id' => $userID]);
    }

    private function assertMigrationWritesReady(): void
    {
        if (!$this->hasCredentialTable()) {
            throw new \RuntimeException('Adaptive credential table is not installed.');
        }
        if ($this->rollbackKey === null) {
            throw new \RuntimeException('Adaptive credential rollback key is not configured.');
        }
    }

    private function hasCredentialTable(): bool
    {
        if ($this->credentialTableAvailable !== null) {
            return $this->credentialTableAvailable;
        }

        try {
            return $this->credentialTableAvailable = $this->getConnection()
                ->createSchemaManager()
                ->tablesExist([self::CREDENTIAL_TABLE]);
        } catch (\Throwable $exception) {
            $this->logger->warning('Could not inspect adaptive credential storage.', [
                'exception' => $exception,
            ]);

            return $this->credentialTableAvailable = false;
        }
    }

    private function hashAdaptivePassword(string $password): string
    {
        $hash = password_hash($password, PASSWORD_ARGON2ID, self::ARGON_OPTIONS);
        if (!is_string($hash) || !$this->isAdaptiveHash($hash)) {
            throw new \RuntimeException('Argon2id password hashing is unavailable.');
        }

        return $hash;
    }

    private function isAdaptiveHash(string $hash): bool
    {
        $info = password_get_info($hash);

        return ($info['algoName'] ?? 'unknown') === 'argon2id';
    }

    private function encryptRollbackMaterial(int $userID, string $salt, string $hash): string
    {
        if ($this->rollbackKey === null) {
            throw new \RuntimeException('Adaptive credential rollback key is not configured.');
        }
        $plaintext = json_encode(['salt' => $salt, 'hash' => $hash], JSON_THROW_ON_ERROR);
        $nonce = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt(
            $plaintext,
            self::CIPHER,
            $this->rollbackKey,
            OPENSSL_RAW_DATA,
            $nonce,
            $tag,
            $this->rollbackAad($userID),
            16,
        );
        if (!is_string($ciphertext) || strlen($tag) !== 16) {
            throw new \RuntimeException('Could not encrypt password rollback material.');
        }

        return self::SECRET_VERSION.'.'.base64_encode($nonce.$tag.$ciphertext);
    }

    /** @return array{salt: string, hash: string} */
    private function decryptRollbackMaterial(int $userID, string $secret): array
    {
        if ($this->rollbackKey === null) {
            throw new \RuntimeException('Adaptive credential rollback key is not configured.');
        }
        [$version, $encoded] = array_pad(explode('.', $secret, 2), 2, '');
        $payload = $version === self::SECRET_VERSION ? base64_decode($encoded, true) : false;
        if (!is_string($payload) || strlen($payload) <= 28) {
            throw new \RuntimeException(sprintf('Credential %d has invalid rollback material.', $userID));
        }
        $nonce = substr($payload, 0, 12);
        $tag = substr($payload, 12, 16);
        $ciphertext = substr($payload, 28);
        $plaintext = openssl_decrypt(
            $ciphertext,
            self::CIPHER,
            $this->rollbackKey,
            OPENSSL_RAW_DATA,
            $nonce,
            $tag,
            $this->rollbackAad($userID),
        );
        if (!is_string($plaintext)) {
            throw new \RuntimeException(sprintf('Credential %d rollback authentication failed.', $userID));
        }
        $material = json_decode($plaintext, true, 4, JSON_THROW_ON_ERROR);
        if (!is_array($material)
            || !is_string($material['salt'] ?? null)
            || !is_string($material['hash'] ?? null)
            || $material['salt'] === ''
            || preg_match('/^[a-f0-9]{64}$/D', $material['hash']) !== 1
        ) {
            throw new \RuntimeException(sprintf('Credential %d rollback material is malformed.', $userID));
        }

        return ['salt' => $material['salt'], 'hash' => $material['hash']];
    }

    private function rollbackAad(int $userID): string
    {
        return 'yenda-password-rollback:v1:user:'.$userID;
    }

    private function decodeRollbackKey(string $configuredKey): ?string
    {
        if ($configuredKey === '') {
            return null;
        }
        $encoded = str_starts_with($configuredKey, 'base64:')
            ? substr($configuredKey, strlen('base64:'))
            : $configuredKey;
        $decoded = base64_decode($encoded, true);

        return is_string($decoded) && strlen($decoded) === 32 ? $decoded : null;
    }

    private function writeLockClause(Connection $connection): string
    {
        return $connection->getDatabasePlatform() instanceof AbstractMySQLPlatform ? ' FOR UPDATE' : '';
    }

    private function getConnection(): Connection
    {
        return $this->getEntityManager()->getConnection();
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
