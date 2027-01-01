<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\PublicationArtifactSchemaCommand;
use App\Service\ProjectIdentityRegistryReadiness;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationArtifactRegistryReadiness;
use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationDraftRegistryReadiness;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationOrigin;
use App\Service\PublicationRevisionRegistryReadiness;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\PublicationRevisionStorage;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Driver\PDO\MySQL\Driver as MySQLDriver;
use Doctrine\DBAL\DriverManager;
use Doctrine\DBAL\Platforms\AbstractPlatform;
use Doctrine\DBAL\Platforms\MariaDBPlatform;
use Doctrine\DBAL\Schema\AbstractSchemaManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$root = realpath(sys_get_temp_dir()).'/yenda-artifact-schema-'.bin2hex(random_bytes(6)); mkdir($root, 0700);
foreach (['staging', 'validated', 'revisions', 'blobs', 'blobs/sha256'] as $directory) { mkdir($root.'/'.$directory, 0700, true); chmod($root.'/'.$directory, 0700); }
$remove = static function (string $directory) use (&$remove): void { if (!is_dir($directory)) { return; } foreach (scandir($directory) ?: [] as $entry) { if ($entry === '.' || $entry === '..') { continue; } $path = $directory.'/'.$entry; is_dir($path) ? $remove($path) : @unlink($path); } @rmdir($directory); };
try {
    $connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]); $connection->executeStatement('PRAGMA foreign_keys = ON'); $connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    $identitySchema = new ProjectIdentityRegistrySchema($connection); $identitySchema->install();
    $draftSchema = new PublicationDraftRegistrySchema($connection); $draftSchema->install();
    $revisionSchema = new PublicationRevisionRegistrySchema($connection); $revisionSchema->install();
    $identityReadiness = new ProjectIdentityRegistryReadiness($identitySchema, $connection, true);
    $draftReadiness = new PublicationDraftRegistryReadiness($draftSchema, $identityReadiness, $connection, true);
    $revisionReadiness = new PublicationRevisionRegistryReadiness($revisionSchema, $draftReadiness, $connection, true);
    $schema = new PublicationArtifactRegistrySchema($connection); $storage = new PublicationRevisionStorage($root); $origin = new PublicationOrigin('http://127.0.0.1:8097', 'test');
    $results = [];
    $results['disabledDoesNotRequireSchemaOrStorage'] = (new PublicationArtifactRegistryReadiness($revisionReadiness, $schema, $storage, $origin, $connection, dirname(__DIR__, 2), false, 1))->check()['ok'];
    $results['enabledWithoutSchemaFailsClosed'] = !(new PublicationArtifactRegistryReadiness($revisionReadiness, $schema, $storage, $origin, $connection, dirname(__DIR__, 2), true, 1))->check()['ok'];
    $first = $schema->install(); $second = $schema->install();
    $results['exactInstallIsIdempotent'] = $first['created'] === [PublicationArtifactRegistrySchema::TABLE] && $first['status']['compatible'] && $second['created'] === [];
    $results['enabledExactEmptyCapabilityIsHealthy'] = (new PublicationArtifactRegistryReadiness($revisionReadiness, $schema, $storage, $origin, $connection, dirname(__DIR__, 2), true, 1))->check()['ok'];
    $reviewed = preg_replace('/^--.*\R/m', '', (string) file_get_contents(dirname(__DIR__, 2).'/docs/sql/install-publication-artifact-registry.mysql.sql'));
    $results['reviewedSqlMatchesInstaller'] = trim((string) $reviewed) === trim(PublicationArtifactRegistrySchema::mysqlStatement().';');
    $results['reviewedSqlIsAdditiveOnly'] = preg_match('/(?:^|;)\s*(?:ALTER\b|UPDATE\b|DELETE\s+FROM\b|DROP\b|TRUNCATE\b)/im', (string) $reviewed) !== 1;

    // MariaDB 11.8 reports deprecated integer display widths in
    // information_schema even though CREATE TABLE did not request them. This
    // fixture mirrors the real server metadata from the Docker image so a
    // successful creation can always be validated on the next idempotent run.
    $metadataConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
    $metadataConnection->executeStatement('CREATE TABLE '.PublicationArtifactRegistrySchema::TABLE.' (id INTEGER PRIMARY KEY)');
    $metadataSchemaManager = $metadataConnection->createSchemaManager();
    $column = static fn (string $name, string $type, mixed $default = null, string $extra = '', ?string $charset = null, ?string $collation = null): array => [
        'COLUMN_NAME' => $name,
        'COLUMN_TYPE' => $type,
        'IS_NULLABLE' => 'NO',
        'COLUMN_DEFAULT' => $default,
        'EXTRA' => $extra,
        'CHARACTER_SET_NAME' => $charset,
        'COLLATION_NAME' => $collation,
    ];
    $mariaDbColumns = [
        $column('id', 'bigint(20) unsigned', null, 'auto_increment'),
        $column('schema_version', 'smallint(5) unsigned', '1'),
        $column('revision_id', 'bigint(20) unsigned'),
        $column('integrity_profile', 'varchar(64)', null, '', 'ascii', 'ascii_bin'),
        $column('representation_profile', 'varchar(64)', null, '', 'ascii', 'ascii_bin'),
        $column('revision_digest', 'binary(32)'),
        $column('artifact_count', 'int(10) unsigned'),
        $column('media_count', 'int(10) unsigned'),
        $column('validated_at', 'bigint(20)'),
    ];
    $mariaDbConnection = static fn (array $columns): Connection => new class($metadataSchemaManager, $columns) extends Connection {
        /** @param list<array<string, mixed>> $columns */
        public function __construct(
            private readonly AbstractSchemaManager $metadataSchemaManager,
            private readonly array $columns,
        ) {
            parent::__construct([], new MySQLDriver());
        }

        public function getDatabasePlatform(): AbstractPlatform
        {
            return new MariaDBPlatform();
        }

        public function createSchemaManager(): AbstractSchemaManager
        {
            return $this->metadataSchemaManager;
        }

        public function fetchAssociative(string $query, array $params = [], array $types = []): array|false
        {
            if (str_contains($query, 'information_schema.TABLES')) {
                return [
                    'ENGINE' => 'InnoDB',
                    'TABLE_COMMENT' => PublicationArtifactRegistrySchema::PROFILE.':integrity',
                    'TABLE_COLLATION' => 'utf8mb4_uca1400_ai_ci',
                ];
            }
            if (str_contains($query, 'information_schema.KEY_COLUMN_USAGE')) {
                return [
                    'CONSTRAINT_NAME' => 'FK_yenda_publication_revision_integrity_revision',
                    'COLUMN_NAME' => 'revision_id',
                    'REFERENCED_TABLE_NAME' => PublicationRevisionRegistrySchema::REVISION,
                    'REFERENCED_COLUMN_NAME' => 'id',
                    'DELETE_RULE' => 'RESTRICT',
                ];
            }

            throw new LogicException('Unexpected artifact metadata query: '.$query);
        }

        public function fetchAllAssociative(string $query, array $params = [], array $types = []): array
        {
            if (str_contains($query, 'information_schema.COLUMNS')) {
                return $this->columns;
            }
            if (str_contains($query, 'information_schema.STATISTICS')) {
                return [
                    ['INDEX_NAME' => 'PRIMARY', 'NON_UNIQUE' => 0, 'COLUMN_NAME' => 'id'],
                    ['INDEX_NAME' => 'UNIQ_yenda_publication_revision_integrity_revision', 'NON_UNIQUE' => 0, 'COLUMN_NAME' => 'revision_id'],
                ];
            }

            throw new LogicException('Unexpected artifact metadata query: '.$query);
        }
    };
    $mariaDbStatus = (new PublicationArtifactRegistrySchema($mariaDbConnection($mariaDbColumns)))->status();
    $signedCountColumns = $mariaDbColumns;
    $signedCountColumns[6]['COLUMN_TYPE'] = 'int(10)';
    $signedCountStatus = (new PublicationArtifactRegistrySchema($mariaDbConnection($signedCountColumns)))->status();
    $results['mariaDbIntegerDisplayWidthsMatchArtifactProfile'] = $mariaDbStatus['compatible'];
    $results['mariaDbSignednessMismatchStillFailsClosed'] = !$signedCountStatus['compatible']
        && in_array(PublicationArtifactRegistrySchema::TABLE.'.artifact_count does not match profile v1.', $signedCountStatus['errors'], true);

    $incompatible = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]); $incompatible->executeStatement('CREATE TABLE yenda_publication_revision_integrity (id INTEGER PRIMARY KEY, preserve_marker TEXT)'); $incompatible->insert(PublicationArtifactRegistrySchema::TABLE, ['id' => 1, 'preserve_marker' => 'keep']);
    $incompatibleSchema = new PublicationArtifactRegistrySchema($incompatible);
    $results['incompatibleTableRefusedWithoutRepair'] = (static function () use ($incompatibleSchema, $incompatible): bool { try { $incompatibleSchema->install(); } catch (RuntimeException) { return $incompatible->fetchOne('SELECT preserve_marker FROM '.PublicationArtifactRegistrySchema::TABLE.' WHERE id = 1') === 'keep'; } return false; })();
    $command = new CommandTester(new PublicationArtifactSchemaCommand($schema, $revisionSchema));
    $results['operatorInstallRequiresExactConfirmation'] = $command->execute(['--dry-run' => true]) === Command::SUCCESS && $command->execute(['--install' => true]) === Command::INVALID && $command->execute(['--install' => true, '--confirm' => 'install-yenda-publication-artifacts-v1']) === Command::SUCCESS;
    $results['originAndLayoutAreSeparateCapabilities'] = $origin->get() === 'http://127.0.0.1:8097' && $storage->root() === $root;
    $failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) { fwrite(STDERR, 'Failed artifact schema assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally { $remove($root); }
