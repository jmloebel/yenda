<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-adaptive-password-contract-'.bin2hex(random_bytes(6));
$rollbackKey = base64_encode(hash('sha256', 'yenda-adaptive-contract-key', true));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_PASSWORD_HASH_MIGRATION' => 'on-success',
    'YENDA_PASSWORD_ROLLBACK_KEY' => 'base64:'.$rollbackKey,
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLUser;
use App\Kernel;
use App\Security\LegacyPasswordHashManager;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$removeDirectory = static function (string $directory) use (&$removeDirectory): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (scandir($directory) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $path = $directory.'/'.$entry;
        is_dir($path) ? $removeDirectory($path) : @unlink($path);
    }
    @rmdir($directory);
};

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $services = $kernel->getContainer()->get('test.service_container');
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());
    $connection = $entityManager->getConnection();
    $connection->executeStatement(
        'CREATE TABLE yenda_user_credential ('
        .'user_id INTEGER NOT NULL PRIMARY KEY, '
        .'adaptive_hash VARCHAR(255) NOT NULL, '
        .'rollback_secret TEXT NOT NULL, '
        .'legacy_retired INTEGER NOT NULL DEFAULT 0, '
        .'created_at BIGINT NOT NULL, '
        .'updated_at BIGINT NOT NULL, '
        .'FOREIGN KEY (user_id) REFERENCES yluser(id) ON DELETE CASCADE'
        .')',
    );

    $alice = new YLUser('Alice', 'Archaeologist', 'alice@example.test', 'alice', 'alice-secret');
    $bob = new YLUser('Bob', 'Researcher', 'bob@example.test', 'bob', 'bob-secret');
    $entityManager->persist($alice);
    $entityManager->persist($bob);
    $entityManager->flush();
    $ids = ['alice' => $alice->getId(), 'bob' => $bob->getId()];
    $legacyBefore = $connection->fetchAssociative(
        'SELECT salt, passwordhash FROM yluser WHERE id = :id',
        ['id' => $ids['alice']],
    );
    if (!is_array($legacyBefore)) {
        throw new RuntimeException('Legacy verifier fixture was not persisted.');
    }
    $entityManager->clear();

    $requestSequence = 0;
    $clientAddressPrefix = '2001:db8:52:'.bin2hex(random_bytes(4));
    $request = static function (
        string $method,
        string $path,
        string $username,
        string $password,
        mixed $payload = null,
    ) use ($kernel, &$requestSequence, $clientAddressPrefix): array {
        $requestSequence++;
        $server = [
            'REMOTE_ADDR' => $clientAddressPrefix.'::'.$requestSequence,
            'HTTPS' => 'on',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
        ];
        if ($payload !== null) {
            $server['CONTENT_TYPE'] = 'application/json';
        }
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            server: $server,
            content: $payload === null ? null : json_encode($payload, JSON_THROW_ON_ERROR),
        );
        $response = $kernel->handle($httpRequest);
        $body = $response->getContent();
        $decoded = $body;
        if (is_string($body) && $body !== '') {
            try {
                $decoded = json_decode($body, true, 32, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
            }
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $decoded,
            'authentication' => $response->headers->get('X-Yenda-Authentication'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $passwordHashes = $services->get(LegacyPasswordHashManager::class);
    if (!$passwordHashes instanceof LegacyPasswordHashManager) {
        throw new RuntimeException('Password hash manager unavailable.');
    }

    $responses = [];
    $responses['wrongLegacyPassword'] = $request('GET', '/api/legacy/authenticate', 'bob', 'not-bob-secret');
    $bobRowsAfterFailure = (int) $connection->fetchOne(
        'SELECT COUNT(*) FROM yenda_user_credential WHERE user_id = :id',
        ['id' => $ids['bob']],
    );

    $responses['legacyMigrated'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');
    $credentialAfterMigration = $connection->fetchAssociative(
        'SELECT adaptive_hash, rollback_secret, legacy_retired FROM yenda_user_credential WHERE user_id = :id',
        ['id' => $ids['alice']],
    );
    $legacyRetained = $connection->fetchAssociative(
        'SELECT salt, passwordhash FROM yluser WHERE id = :id',
        ['id' => $ids['alice']],
    );
    $auditAfterMigration = $passwordHashes->audit();
    $responses['javaBasicAfterMigration'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');

    // Once present, the adaptive row must be authoritative even while the
    // unchanged legacy verifier still matches the original password.
    $migratedAdaptiveHash = (string) $credentialAfterMigration['adaptive_hash'];
    $connection->update('yenda_user_credential', [
        'adaptive_hash' => password_hash('adaptive-only-secret', PASSWORD_ARGON2ID, [
            'memory_cost' => 65536,
            'time_cost' => 4,
            'threads' => 1,
        ]),
    ], ['user_id' => $ids['alice']]);
    $responses['legacyCannotBypassAdaptive'] = $request(
        'GET',
        '/api/legacy/authenticate',
        'alice',
        'alice-secret',
    );
    $responses['adaptiveIsAuthoritative'] = $request(
        'GET',
        '/api/legacy/authenticate',
        'alice',
        'adaptive-only-secret',
    );
    $connection->update('yenda_user_credential', [
        'adaptive_hash' => $migratedAdaptiveHash,
    ], ['user_id' => $ids['alice']]);

    $retired = $passwordHashes->retireLegacyVerifiers();
    $legacyAfterRetirement = $connection->fetchAssociative(
        'SELECT salt, passwordhash FROM yluser WHERE id = :id',
        ['id' => $ids['alice']],
    );
    $responses['javaBasicAfterRetirement'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');

    $connection->executeStatement(
        "CREATE TRIGGER fail_adaptive_password_update BEFORE UPDATE ON yenda_user_credential "
        ."WHEN NEW.adaptive_hash <> OLD.adaptive_hash "
        ."BEGIN SELECT RAISE(ABORT, 'fixture adaptive password failure'); END",
    );
    $responses['passwordChangeRolledBack'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$ids['alice'],
        'alice',
        'alice-secret',
        'blocked-secret',
    );
    $connection->executeStatement('DROP TRIGGER fail_adaptive_password_update');
    $responses['currentPasswordAfterRollback'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');
    $responses['blockedPasswordAfterRollback'] = $request('GET', '/api/legacy/authenticate', 'alice', 'blocked-secret');

    $responses['passwordChangedWhileRetired'] = $request(
        'PATCH',
        '/api/legacy/updateUserPassword/'.$ids['alice'],
        'alice',
        'alice-secret',
        'alice-modern-secret',
    );
    $responses['oldPasswordRejected'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-secret');
    $responses['newPasswordAccepted'] = $request('GET', '/api/legacy/authenticate', 'alice', 'alice-modern-secret');
    $legacyStillRetired = $connection->fetchAssociative(
        'SELECT salt, passwordhash FROM yluser WHERE id = :id',
        ['id' => $ids['alice']],
    );

    $restored = $passwordHashes->restoreLegacyVerifiers();
    $legacyAfterRestore = $connection->fetchAssociative(
        'SELECT salt, passwordhash FROM yluser WHERE id = :id',
        ['id' => $ids['alice']],
    );
    $auditAfterRestore = $passwordHashes->audit();
    $currentRollbackSecret = (string) $connection->fetchOne(
        'SELECT rollback_secret FROM yenda_user_credential WHERE user_id = :id',
        ['id' => $ids['alice']],
    );
    $connection->update('yenda_user_credential', [
        'rollback_secret' => 'v1.invalid',
    ], ['user_id' => $ids['alice']]);
    $auditWithCorruptRollback = $passwordHashes->audit();
    $connection->update('yenda_user_credential', [
        'rollback_secret' => $currentRollbackSecret,
    ], ['user_id' => $ids['alice']]);
    $connection->executeStatement('DROP TABLE yenda_user_credential');
    $entityManager->clear();
    $responses['preAdaptiveRollbackLogin'] = $request(
        'GET',
        '/api/legacy/authenticate',
        'alice',
        'alice-modern-secret',
    );

    echo json_encode([
        'ids' => $ids,
        'responses' => $responses,
        'bobRowsAfterFailure' => $bobRowsAfterFailure,
        'legacyBefore' => $legacyBefore,
        'credentialAfterMigration' => [
            'argon2id' => is_array($credentialAfterMigration)
                && str_starts_with((string) $credentialAfterMigration['adaptive_hash'], '$argon2id$'),
            'rollbackEncrypted' => is_array($credentialAfterMigration)
                && str_starts_with((string) $credentialAfterMigration['rollback_secret'], 'v1.')
                && !str_contains((string) $credentialAfterMigration['rollback_secret'], (string) $legacyBefore['passwordhash']),
            'legacyRetired' => is_array($credentialAfterMigration) ? (int) $credentialAfterMigration['legacy_retired'] : null,
        ],
        'legacyRetained' => $legacyRetained,
        'auditAfterMigration' => $auditAfterMigration,
        'retired' => $retired,
        'legacyAfterRetirement' => $legacyAfterRetirement,
        'legacyStillRetired' => $legacyStillRetired,
        'restored' => $restored,
        'legacyAfterRestore' => $legacyAfterRestore,
        'restoredHashMatchesNewPassword' => is_array($legacyAfterRestore)
            && hash_equals(
                (string) $legacyAfterRestore['passwordhash'],
                hash('sha256', (string) $legacyAfterRestore['salt'].'alice-modern-secret'),
            ),
        'auditAfterRestore' => $auditAfterRestore,
        'auditWithCorruptRollback' => $auditWithCorruptRollback,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
