<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\DBAL\Platforms\SQLitePlatform;

/** Explicit, additive profile-v1 schema for private Revision build attempts. */
final class PublicationRevisionRegistrySchema
{
    public const PROFILE = 'yenda-publication-revisions-v1';
    public const VERSION = 1;
    public const REVISION = 'yenda_publication_revision';
    public const MEDIA = 'yenda_publication_revision_media';
    public const AUDIT = 'yenda_publication_revision_audit';

    public function __construct(private readonly Connection $connection)
    {
    }

    /** @return list<string> */
    public static function tables(): array
    {
        return [self::REVISION, self::MEDIA, self::AUDIT];
    }

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    public function status(): array
    {
        try {
            $manager = $this->connection->createSchemaManager();
            $existing = array_values(array_filter(self::tables(), static fn (string $table): bool => $manager->tablesExist([$table])));
            if ($existing === []) {
                return $this->result(false, false, ['Publication Revision registry is not installed.']);
            }
            $errors = [];
            foreach (array_diff(self::tables(), $existing) as $missing) {
                $errors[] = 'Required table '.$missing.' is missing.';
            }
            foreach ($existing as $table) {
                array_push($errors, ...$this->tableErrors($table));
            }

            return $this->result(true, $errors === [], $errors);
        } catch (\Throwable $exception) {
            return $this->result(false, false, ['Revision schema inspection failed: '.$exception->getMessage()]);
        }
    }

    /** @return array{created:list<string>,status:array{installed:bool,compatible:bool,profile:string,errors:list<string>}} */
    public function install(): array
    {
        $platform = $this->connection->getDatabasePlatform();
        if (!$platform instanceof AbstractMySQLPlatform && !$platform instanceof SQLitePlatform) {
            throw new \RuntimeException('Publication Revision registry installation is unsupported for '.$platform::class.'.');
        }
        $manager = $this->connection->createSchemaManager();
        $existing = [];
        foreach (self::tables() as $table) {
            if (!$manager->tablesExist([$table])) {
                continue;
            }
            $existing[] = $table;
            $errors = $this->tableErrors($table);
            if ($errors !== []) {
                throw new \RuntimeException('Existing Publication Revision table is incompatible; refusing to alter or replace it. '.implode(' ', $errors));
            }
        }
        $statements = $platform instanceof AbstractMySQLPlatform ? self::mysqlInstallStatements() : self::sqliteInstallStatements();
        $created = [];
        foreach ($statements as $table => $sql) {
            if (in_array($table, $existing, true)) {
                continue;
            }
            $this->connection->executeStatement($sql);
            $created[] = $table;
        }
        $status = $this->status();
        if (!$status['compatible']) {
            throw new \RuntimeException('Publication Revision registry creation did not produce the supported profile: '.implode(' ', $status['errors']));
        }

        return ['created' => $created, 'status' => $status];
    }

    public function assertCompatible(): void
    {
        if (!$this->status()['compatible']) {
            throw PublicationRevisionException::unavailable();
        }
    }

    /** @return array<string,string> */
    public static function mysqlInstallStatements(): array
    {
        return [
            self::REVISION => <<<'SQL'
CREATE TABLE `yenda_publication_revision` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `revision_uuid` BINARY(16) NOT NULL,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `project_uuid` BINARY(16) NOT NULL,
  `source_draft_version` BIGINT UNSIGNED NOT NULL,
  `source_snapshot_profile` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `representation_profile` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `lifecycle_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` BIGINT NOT NULL,
  `created_by_user_id` BIGINT NULL,
  `lease_owner_hash` BINARY(32) NULL,
  `lease_expires_at` BIGINT NULL,
  `source_fingerprint` BINARY(32) NULL,
  `media_fingerprint` BINARY(32) NULL,
  `failure_reason` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `failed_at` BIGINT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_revision_uuid` (`revision_uuid`),
  KEY `IDX_yenda_publication_revision_publication_state` (`publication_id`, `lifecycle_state`),
  KEY `IDX_yenda_publication_revision_lease` (`lifecycle_state`, `lease_expires_at`),
  CONSTRAINT `FK_yenda_publication_revision_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:revision'
SQL,
            self::MEDIA => <<<'SQL'
CREATE TABLE `yenda_publication_revision_media` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `revision_id` BIGINT UNSIGNED NOT NULL,
  `view_uuid` BINARY(16) NOT NULL,
  `sha256` BINARY(32) NOT NULL,
  `byte_length` BIGINT UNSIGNED NOT NULL,
  `media_type` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `pixel_width` INT UNSIGNED NOT NULL,
  `pixel_height` INT UNSIGNED NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_revision_media_view` (`revision_id`, `view_uuid`),
  CONSTRAINT `FK_yenda_publication_revision_media_revision` FOREIGN KEY (`revision_id`) REFERENCES `yenda_publication_revision` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:media-fingerprint'
SQL,
            self::AUDIT => <<<'SQL'
CREATE TABLE `yenda_publication_revision_audit` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `revision_id` BIGINT UNSIGNED NOT NULL,
  `occurred_at` BIGINT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `state_before` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `state_after` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  KEY `IDX_yenda_publication_revision_audit_revision` (`revision_id`, `occurred_at`),
  CONSTRAINT `FK_yenda_publication_revision_audit_revision` FOREIGN KEY (`revision_id`) REFERENCES `yenda_publication_revision` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:audit'
SQL,
        ];
    }

    /** @return array<string,string> */
    public static function sqliteInstallStatements(): array
    {
        return [
            self::REVISION => 'CREATE TABLE yenda_publication_revision (id INTEGER PRIMARY KEY AUTOINCREMENT, schema_version INTEGER NOT NULL DEFAULT 1, revision_uuid BLOB NOT NULL UNIQUE, publication_id INTEGER NOT NULL, project_uuid BLOB NOT NULL, source_draft_version INTEGER NOT NULL, source_snapshot_profile TEXT NOT NULL, representation_profile TEXT NOT NULL, lifecycle_state TEXT NOT NULL, created_at INTEGER NOT NULL, created_by_user_id INTEGER NULL, lease_owner_hash BLOB NULL, lease_expires_at INTEGER NULL, source_fingerprint BLOB NULL, media_fingerprint BLOB NULL, failure_reason TEXT NULL, failed_at INTEGER NULL, FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE RESTRICT, CHECK (length(revision_uuid) = 16), CHECK (length(project_uuid) = 16), CHECK (lease_owner_hash IS NULL OR length(lease_owner_hash) = 32), CHECK (source_fingerprint IS NULL OR length(source_fingerprint) = 32), CHECK (media_fingerprint IS NULL OR length(media_fingerprint) = 32))',
            self::MEDIA => 'CREATE TABLE yenda_publication_revision_media (id INTEGER PRIMARY KEY AUTOINCREMENT, revision_id INTEGER NOT NULL, view_uuid BLOB NOT NULL, sha256 BLOB NOT NULL, byte_length INTEGER NOT NULL, media_type TEXT NOT NULL, pixel_width INTEGER NOT NULL, pixel_height INTEGER NOT NULL, UNIQUE (revision_id, view_uuid), FOREIGN KEY (revision_id) REFERENCES yenda_publication_revision(id) ON DELETE CASCADE, CHECK (length(view_uuid) = 16), CHECK (length(sha256) = 32))',
            self::AUDIT => 'CREATE TABLE yenda_publication_revision_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, revision_id INTEGER NOT NULL, occurred_at INTEGER NOT NULL, actor_user_id INTEGER NULL, action_code TEXT NOT NULL, state_before TEXT NULL, state_after TEXT NOT NULL, reason_code TEXT NULL, FOREIGN KEY (revision_id) REFERENCES yenda_publication_revision(id) ON DELETE RESTRICT)',
        ];
    }

    /** @return list<string> */
    private function tableErrors(string $table): array
    {
        $platform = $this->connection->getDatabasePlatform();
        $expected = ($platform instanceof AbstractMySQLPlatform ? self::mysqlInstallStatements() : self::sqliteInstallStatements())[$table] ?? null;
        if (!is_string($expected)) {
            return ['Unexpected Publication Revision table '.$table.'.'];
        }
        if ($platform instanceof SQLitePlatform) {
            $actual = (string) $this->connection->fetchOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :table", ['table' => $table]);

            return $this->normalizeSql($actual) === $this->normalizeSql($expected) ? [] : [$table.' SQLite test shape does not match profile v1.'];
        }
        if (!$platform instanceof AbstractMySQLPlatform) {
            return ['Unsupported database platform '.$platform::class.'.'];
        }
        $errors = [];
        $row = $this->connection->fetchAssociative(
            'SELECT ENGINE, TABLE_COMMENT, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table',
            ['table' => $table],
        );
        if (!is_array($row) || strcasecmp((string) ($row['ENGINE'] ?? ''), 'InnoDB') !== 0) {
            $errors[] = $table.' must use InnoDB.';
        }
        if (!str_starts_with((string) ($row['TABLE_COMMENT'] ?? ''), self::PROFILE.':')) {
            $errors[] = $table.' has an unsupported profile comment.';
        }
        if (!str_starts_with(strtolower((string) ($row['TABLE_COLLATION'] ?? '')), 'utf8mb4_')) {
            $errors[] = $table.' must use a utf8mb4 table collation.';
        }
        $expectedColumns = $this->mysqlColumns($expected);
        $actualColumns = $this->connection->fetchAllAssociative(
            'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY ORDINAL_POSITION',
            ['table' => $table],
        );
        if (array_column($actualColumns, 'COLUMN_NAME') !== array_keys($expectedColumns)) {
            $errors[] = $table.' column set/order does not match profile v1.';
        } else {
            foreach ($actualColumns as $column) {
                $profile = $expectedColumns[(string) $column['COLUMN_NAME']];
                $default = $column['COLUMN_DEFAULT'] === null ? null : trim((string) $column['COLUMN_DEFAULT'], "'\"");
                if (is_string($default) && strcasecmp($default, 'NULL') === 0) {
                    $default = null;
                }
                if ($this->normalizeMysqlType((string) $column['COLUMN_TYPE']) !== $profile['type']
                    || (($column['IS_NULLABLE'] ?? null) === 'YES') !== $profile['nullable']
                    || $default !== $profile['default']
                    || str_contains(strtolower((string) ($column['EXTRA'] ?? '')), 'auto_increment') !== $profile['autoIncrement']
                    || ($profile['ascii'] && (strtolower((string) ($column['CHARACTER_SET_NAME'] ?? '')) !== 'ascii' || strtolower((string) ($column['COLLATION_NAME'] ?? '')) !== 'ascii_bin'))) {
                    $errors[] = $table.'.'.$column['COLUMN_NAME'].' does not match the profile-v1 column contract.';
                }
            }
        }
        $expectedIndexes = $this->mysqlIndexes($expected);
        $actualIndexes = [];
        foreach ($this->connection->fetchAllAssociative('SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY INDEX_NAME, SEQ_IN_INDEX', ['table' => $table]) as $index) {
            $name = (string) $index['INDEX_NAME'];
            $actualIndexes[$name] ??= ['unique' => (int) $index['NON_UNIQUE'] === 0, 'columns' => []];
            $actualIndexes[$name]['columns'][] = (string) $index['COLUMN_NAME'];
        }
        ksort($expectedIndexes);
        ksort($actualIndexes);
        if ($expectedIndexes !== $actualIndexes) {
            $errors[] = $table.' index definitions do not match profile v1.';
        }
        $expectedForeignKeys = $this->mysqlForeignKeys($expected);
        $actualForeignKeys = [];
        foreach ($this->connection->fetchAllAssociative('SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = :table AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION', ['table' => $table]) as $foreignKey) {
            $name = (string) $foreignKey['CONSTRAINT_NAME'];
            $actualForeignKeys[$name] ??= ['columns' => [], 'referencedTable' => (string) $foreignKey['REFERENCED_TABLE_NAME'], 'referencedColumns' => [], 'deleteRule' => strtoupper((string) $foreignKey['DELETE_RULE'])];
            $actualForeignKeys[$name]['columns'][] = (string) $foreignKey['COLUMN_NAME'];
            $actualForeignKeys[$name]['referencedColumns'][] = (string) $foreignKey['REFERENCED_COLUMN_NAME'];
        }
        ksort($expectedForeignKeys);
        ksort($actualForeignKeys);
        if ($expectedForeignKeys !== $actualForeignKeys) {
            $errors[] = $table.' foreign-key definitions do not match profile v1.';
        }

        return $errors;
    }

    /** @return array<string,array{type:string,nullable:bool,default:?string,autoIncrement:bool,ascii:bool}> */
    private function mysqlColumns(string $sql): array
    {
        preg_match_all('/^\s*`([^`]+)`\s+([A-Z]+(?:\(\d+\))?(?:\s+UNSIGNED)?)([^\n]*?)(?:,)?$/mi', $sql, $matches, PREG_SET_ORDER);
        $profiles = [];
        foreach ($matches as $match) {
            $tail = strtoupper((string) $match[3]);
            preg_match('/\bDEFAULT\s+(?:\'([^\']*)\'|([^\s,]+))/i', (string) $match[3], $default);
            $profiles[(string) $match[1]] = [
                'type' => $this->normalizeMysqlType((string) $match[2]),
                'nullable' => !str_contains($tail, 'NOT NULL'),
                'default' => isset($default[1]) && $default[1] !== '' ? $default[1] : (isset($default[2]) ? trim($default[2], "'\"") : null),
                'autoIncrement' => str_contains($tail, 'AUTO_INCREMENT'),
                'ascii' => str_contains($tail, 'CHARACTER SET ASCII') && str_contains($tail, 'COLLATE ASCII_BIN'),
            ];
        }

        return $profiles;
    }

    /** @return array<string,array{unique:bool,columns:list<string>}> */
    private function mysqlIndexes(string $sql): array
    {
        $profiles = [];
        if (preg_match('/PRIMARY KEY \(([^)]+)\)/i', $sql, $primary) === 1) {
            $profiles['PRIMARY'] = ['unique' => true, 'columns' => $this->identifiers($primary[1])];
        }
        preg_match_all('/^\s*(UNIQUE )?KEY `([^`]+)` \(([^)]+)\)/mi', $sql, $matches, PREG_SET_ORDER);
        foreach ($matches as $match) {
            $profiles[(string) $match[2]] = ['unique' => trim((string) $match[1]) !== '', 'columns' => $this->identifiers((string) $match[3])];
        }

        return $profiles;
    }

    /** @return array<string,array{columns:list<string>,referencedTable:string,referencedColumns:list<string>,deleteRule:string}> */
    private function mysqlForeignKeys(string $sql): array
    {
        preg_match_all('/CONSTRAINT `([^`]+)` FOREIGN KEY \(([^)]+)\) REFERENCES `([^`]+)` \(([^)]+)\) ON DELETE (CASCADE|RESTRICT)/i', $sql, $matches, PREG_SET_ORDER);
        $profiles = [];
        foreach ($matches as $match) {
            $profiles[(string) $match[1]] = ['columns' => $this->identifiers((string) $match[2]), 'referencedTable' => (string) $match[3], 'referencedColumns' => $this->identifiers((string) $match[4]), 'deleteRule' => strtoupper((string) $match[5])];
        }

        return $profiles;
    }

    /** @return list<string> */
    private function identifiers(string $value): array
    {
        return array_values(array_map(static fn (string $item): string => trim($item, " `\t\n\r\0\x0B"), explode(',', $value)));
    }

    private function normalizeMysqlType(string $type): string
    {
        return (string) preg_replace('/\b(bigint|int|smallint)\(\d+\)/', '$1', strtolower(trim((string) preg_replace('/\s+/', ' ', $type))));
    }

    private function normalizeSql(string $sql): string
    {
        return strtolower(trim((string) preg_replace('/\s+/', ' ', str_replace(['`', '"'], '', $sql))));
    }

    /** @param list<string> $errors @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    private function result(bool $installed, bool $compatible, array $errors): array
    {
        return ['installed' => $installed, 'compatible' => $compatible, 'profile' => self::PROFILE, 'errors' => $errors];
    }
}
