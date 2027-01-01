<?php

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\DBAL\Platforms\MariaDBPlatform;
use Doctrine\DBAL\Platforms\SQLitePlatform;

/**
 * Explicit installer and read-only profile inspector for the additive registry.
 * Normal application boot and deployment never call install().
 */
final class ProjectIdentityRegistrySchema
{
    public const TABLE = 'yenda_project_identity';
    public const PROFILE = 'yenda-project-identity-v1';
    public const VERSION = 1;

    public function __construct(private readonly Connection $connection)
    {
    }

    /**
     * @return array{installed: bool, compatible: bool, profile: string, errors: list<string>}
     */
    public function status(): array
    {
        $installed = false;
        try {
            if (!$this->connection->createSchemaManager()->tablesExist([self::TABLE])) {
                return [
                    'installed' => false,
                    'compatible' => false,
                    'profile' => self::PROFILE,
                    'errors' => ['Registry table is not installed.'],
                ];
            }
            $installed = true;

            $platform = $this->connection->getDatabasePlatform();
            if ($platform instanceof AbstractMySQLPlatform) {
                return $this->mysqlStatus($platform);
            }
            if ($platform instanceof SQLitePlatform) {
                return $this->sqliteStatus();
            }

            return [
                'installed' => true,
                'compatible' => false,
                'profile' => self::PROFILE,
                'errors' => ['Unsupported database platform: '.$platform::class],
            ];
        } catch (\Throwable $exception) {
            return [
                'installed' => $installed,
                'compatible' => false,
                'profile' => self::PROFILE,
                'errors' => ['Registry schema inspection failed: '.$exception->getMessage()],
            ];
        }
    }

    /**
     * @return array{created: bool, status: array{installed: bool, compatible: bool, profile: string, errors: list<string>}}
     */
    public function install(): array
    {
        $status = $this->status();
        if ($status['installed']) {
            if (!$status['compatible']) {
                throw new \RuntimeException('Existing registry table is incompatible; refusing to alter or replace it. '.implode(' ', $status['errors']));
            }

            return ['created' => false, 'status' => $status];
        }

        $platform = $this->connection->getDatabasePlatform();
        if ($platform instanceof AbstractMySQLPlatform) {
            $this->connection->executeStatement(self::mysqlInstallSql());
        } elseif ($platform instanceof SQLitePlatform) {
            $this->connection->executeStatement(self::sqliteInstallSql());
        } else {
            throw new \RuntimeException('Registry installation is not supported for '.$platform::class.'.');
        }

        $installed = $this->status();
        if (!$installed['compatible']) {
            throw new \RuntimeException('Registry creation did not produce the supported profile: '.implode(' ', $installed['errors']));
        }

        return ['created' => true, 'status' => $installed];
    }

    public function assertCompatible(): void
    {
        $status = $this->status();
        if (!$status['compatible']) {
            throw new \RuntimeException('Project identity registry is unavailable or incompatible: '.implode(' ', $status['errors']));
        }
    }

    public static function mysqlInstallSql(): string
    {
        return <<<'SQL'
CREATE TABLE `yenda_project_identity` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `project_uuid` BINARY(16) NOT NULL,
  `local_project_id` BIGINT NULL,
  `provenance_kind` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source_project_uuid` BINARY(16) NULL,
  `lifecycle_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` BIGINT NOT NULL,
  `created_by_user_id` BIGINT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_project_identity_uuid` (`project_uuid`),
  UNIQUE KEY `UNIQ_yenda_project_identity_local_project` (`local_project_id`),
  KEY `IDX_yenda_project_identity_source` (`source_project_uuid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-project-identity-v1'
SQL;
    }

    private static function sqliteInstallSql(): string
    {
        return <<<'SQL'
CREATE TABLE yenda_project_identity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL DEFAULT 1,
  project_uuid BLOB NOT NULL,
  local_project_id INTEGER NULL,
  provenance_kind TEXT NOT NULL,
  source_project_uuid BLOB NULL,
  lifecycle_state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by_user_id INTEGER NULL,
  CONSTRAINT UNIQ_yenda_project_identity_uuid UNIQUE (project_uuid),
  CONSTRAINT UNIQ_yenda_project_identity_local_project UNIQUE (local_project_id),
  CHECK (length(project_uuid) = 16),
  CHECK (source_project_uuid IS NULL OR length(source_project_uuid) = 16)
)
SQL;
    }

    /**
     * @return array{installed: bool, compatible: bool, profile: string, errors: list<string>}
     */
    private function mysqlStatus(AbstractMySQLPlatform $platform): array
    {
        $errors = [];
        $columns = $this->connection->fetchAllAssociative(
            'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME '
            .'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY ORDINAL_POSITION',
            ['table' => self::TABLE],
        );
        $expectedNames = ['id', 'schema_version', 'project_uuid', 'local_project_id', 'provenance_kind', 'source_project_uuid', 'lifecycle_state', 'created_at', 'created_by_user_id'];
        $actualNames = array_map(static fn (array $column): string => (string) $column['COLUMN_NAME'], $columns);
        if ($actualNames !== $expectedNames) {
            $errors[] = 'Column set/order does not match profile v1.';
        }
        $byName = [];
        foreach ($columns as $column) {
            $byName[(string) $column['COLUMN_NAME']] = $column;
        }
        $this->expectMysqlColumn($errors, $byName, $platform, 'id', '/^bigint(?:\(\d+\))? unsigned$/', false, null, 'auto_increment');
        $this->expectMysqlColumn($errors, $byName, $platform, 'schema_version', '/^smallint(?:\(\d+\))? unsigned$/', false, '1');
        $this->expectMysqlColumn($errors, $byName, $platform, 'project_uuid', '/^binary\(16\)$/', false);
        $this->expectMysqlColumn($errors, $byName, $platform, 'local_project_id', '/^bigint(?:\(\d+\))?$/', true);
        $this->expectMysqlColumn($errors, $byName, $platform, 'provenance_kind', '/^varchar\(32\)$/', false, null, null, 'ascii', 'ascii_bin');
        $this->expectMysqlColumn($errors, $byName, $platform, 'source_project_uuid', '/^binary\(16\)$/', true);
        $this->expectMysqlColumn($errors, $byName, $platform, 'lifecycle_state', '/^varchar\(16\)$/', false, null, null, 'ascii', 'ascii_bin');
        $this->expectMysqlColumn($errors, $byName, $platform, 'created_at', '/^bigint(?:\(\d+\))?$/', false);
        $this->expectMysqlColumn($errors, $byName, $platform, 'created_by_user_id', '/^bigint(?:\(\d+\))?$/', true);

        $indexes = $this->connection->fetchAllAssociative(
            'SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS COLUMNS_IN_INDEX '
            .'FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table GROUP BY INDEX_NAME, NON_UNIQUE',
            ['table' => self::TABLE],
        );
        $actualIndexes = [];
        foreach ($indexes as $index) {
            $actualIndexes[(string) $index['INDEX_NAME']] = [(int) $index['NON_UNIQUE'], (string) $index['COLUMNS_IN_INDEX']];
        }
        foreach ([
            'PRIMARY' => [0, 'id'],
            'UNIQ_yenda_project_identity_uuid' => [0, 'project_uuid'],
            'UNIQ_yenda_project_identity_local_project' => [0, 'local_project_id'],
            'IDX_yenda_project_identity_source' => [1, 'source_project_uuid'],
        ] as $name => $expected) {
            if (($actualIndexes[$name] ?? null) !== $expected) {
                $errors[] = sprintf('Index %s does not match profile v1.', $name);
            }
        }
        $expectedIndexNames = ['IDX_yenda_project_identity_source', 'PRIMARY', 'UNIQ_yenda_project_identity_local_project', 'UNIQ_yenda_project_identity_uuid'];
        $actualIndexNames = array_keys($actualIndexes);
        sort($actualIndexNames);
        if ($actualIndexNames !== $expectedIndexNames) {
            $errors[] = 'Index set does not match profile v1.';
        }

        $table = $this->connection->fetchAssociative(
            'SELECT ENGINE, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table',
            ['table' => self::TABLE],
        );
        if (!is_array($table) || strcasecmp((string) ($table['ENGINE'] ?? ''), 'InnoDB') !== 0) {
            $errors[] = 'Storage engine must be InnoDB.';
        }
        if ((string) ($table['TABLE_COMMENT'] ?? '') !== self::PROFILE) {
            $errors[] = 'Table profile comment is missing or unsupported.';
        }
        $foreignKeyCount = (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = :table',
            ['table' => self::TABLE],
        );
        if ($foreignKeyCount !== 0) {
            $errors[] = 'Profile v1 uses application-managed detachment and permits no foreign keys.';
        }

        return ['installed' => true, 'compatible' => $errors === [], 'profile' => self::PROFILE, 'errors' => $errors];
    }

    /**
     * @param list<string> $errors
     * @param array<string, array<string, mixed>> $columns
     */
    private function expectMysqlColumn(
        array &$errors,
        array $columns,
        AbstractMySQLPlatform $platform,
        string $name,
        string $typePattern,
        bool $nullable,
        ?string $default = null,
        ?string $extra = null,
        ?string $charset = null,
        ?string $collation = null,
    ): void {
        $column = $columns[$name] ?? null;
        $actualDefault = is_array($column) ? ($column['COLUMN_DEFAULT'] ?? null) : null;
        // MariaDB 10.2.7+ exposes an SQL NULL default as the string "NULL".
        // A quoted string literal is exposed as "'NULL'" and remains distinct.
        if ($platform instanceof MariaDBPlatform && $actualDefault === 'NULL') {
            $actualDefault = null;
        }

        if (!is_array($column)
            || preg_match($typePattern, strtolower((string) $column['COLUMN_TYPE'])) !== 1
            || ((string) $column['IS_NULLABLE'] === 'YES') !== $nullable
            || ($actualDefault === null ? null : (string) $actualDefault) !== $default
            || ($extra !== null && !str_contains(strtolower((string) $column['EXTRA']), $extra))
            || ($charset !== null && (string) $column['CHARACTER_SET_NAME'] !== $charset)
            || ($collation !== null && (string) $column['COLLATION_NAME'] !== $collation)) {
            $errors[] = sprintf('Column %s does not match profile v1.', $name);
        }
    }

    /**
     * SQLite exists only as an executable contract-test platform.
     *
     * @return array{installed: bool, compatible: bool, profile: string, errors: list<string>}
     */
    private function sqliteStatus(): array
    {
        $errors = [];
        $columns = $this->connection->fetchAllAssociative('PRAGMA table_info('.self::TABLE.')');
        $actualNames = array_map(static fn (array $column): string => (string) $column['name'], $columns);
        $expectedNames = ['id', 'schema_version', 'project_uuid', 'local_project_id', 'provenance_kind', 'source_project_uuid', 'lifecycle_state', 'created_at', 'created_by_user_id'];
        if ($actualNames !== $expectedNames) {
            $errors[] = 'Column set/order does not match profile v1.';
        }
        $sql = (string) $this->connection->fetchOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :table", ['table' => self::TABLE]);
        foreach (['UNIQUE (project_uuid)', 'UNIQUE (local_project_id)', 'length(project_uuid) = 16', 'source_project_uuid IS NULL OR length(source_project_uuid) = 16'] as $fragment) {
            if (!str_contains($sql, $fragment)) {
                $errors[] = sprintf('SQLite test profile is missing %s.', $fragment);
            }
        }

        return ['installed' => true, 'compatible' => $errors === [], 'profile' => self::PROFILE, 'errors' => $errors];
    }
}
