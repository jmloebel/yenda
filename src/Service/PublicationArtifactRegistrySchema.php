<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\DBAL\Platforms\SQLitePlatform;

/** Exact additive T4d2 profile; no T4d1 table is altered. */
final class PublicationArtifactRegistrySchema
{
    public const PROFILE = 'yenda-publication-artifacts-v1';
    public const VERSION = 1;
    public const TABLE = 'yenda_publication_revision_integrity';

    public function __construct(private readonly Connection $connection) {}

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    public function status(): array
    {
        try {
            $manager = $this->connection->createSchemaManager();
            if (!$manager->tablesExist([self::TABLE])) {
                return $this->result(false, false, ['Publication artifact registry is not installed.']);
            }
            $platform = $this->connection->getDatabasePlatform();
            if ($platform instanceof SQLitePlatform) {
                $actual = (string) $this->connection->fetchOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :table", ['table' => self::TABLE]);
                $errors = $this->normalizeSql($actual) === $this->normalizeSql(self::sqliteStatement()) ? [] : [self::TABLE.' SQLite test shape does not match profile v1.'];
                return $this->result(true, $errors === [], $errors);
            }
            if (!$platform instanceof AbstractMySQLPlatform) {
                return $this->result(true, false, ['Unsupported database platform '.$platform::class.'.']);
            }
            return $this->mysqlStatus();
        } catch (\Throwable $exception) {
            return $this->result(false, false, ['Artifact schema inspection failed: '.$exception->getMessage()]);
        }
    }

    /** @return array{created:list<string>,status:array<string,mixed>} */
    public function install(): array
    {
        $platform = $this->connection->getDatabasePlatform();
        if (!$platform instanceof AbstractMySQLPlatform && !$platform instanceof SQLitePlatform) {
            throw new \RuntimeException('Publication artifact registry installation is unsupported for '.$platform::class.'.');
        }
        $manager = $this->connection->createSchemaManager();
        if ($manager->tablesExist([self::TABLE])) {
            $status = $this->status();
            if (!$status['compatible']) {
                throw new \RuntimeException('Existing Publication artifact table is incompatible; refusing to alter or replace it. '.implode(' ', $status['errors']));
            }
            return ['created' => [], 'status' => $status];
        }
        $this->connection->executeStatement($platform instanceof AbstractMySQLPlatform ? self::mysqlStatement() : self::sqliteStatement());
        $status = $this->status();
        if (!$status['compatible']) {
            throw new \RuntimeException('Publication artifact registry creation did not produce the supported profile. '.implode(' ', $status['errors']));
        }
        return ['created' => [self::TABLE], 'status' => $status];
    }

    public function assertCompatible(): void
    {
        if (!$this->status()['compatible']) {
            throw PublicationRevisionException::unavailable();
        }
    }

    public static function mysqlStatement(): string
    {
        return <<<'SQL'
CREATE TABLE `yenda_publication_revision_integrity` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `revision_id` BIGINT UNSIGNED NOT NULL,
  `integrity_profile` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `representation_profile` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `revision_digest` BINARY(32) NOT NULL,
  `artifact_count` INT UNSIGNED NOT NULL,
  `media_count` INT UNSIGNED NOT NULL,
  `validated_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_revision_integrity_revision` (`revision_id`),
  CONSTRAINT `FK_yenda_publication_revision_integrity_revision` FOREIGN KEY (`revision_id`) REFERENCES `yenda_publication_revision` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-artifacts-v1:integrity'
SQL;
    }

    public static function sqliteStatement(): string
    {
        return 'CREATE TABLE yenda_publication_revision_integrity (id INTEGER PRIMARY KEY AUTOINCREMENT, schema_version INTEGER NOT NULL DEFAULT 1, revision_id INTEGER NOT NULL UNIQUE, integrity_profile TEXT NOT NULL, representation_profile TEXT NOT NULL, revision_digest BLOB NOT NULL, artifact_count INTEGER NOT NULL, media_count INTEGER NOT NULL, validated_at INTEGER NOT NULL, FOREIGN KEY (revision_id) REFERENCES yenda_publication_revision(id) ON DELETE RESTRICT, CHECK (length(revision_digest) = 32))';
    }

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    private function mysqlStatus(): array
    {
        $errors = [];
        $table = $this->connection->fetchAssociative('SELECT ENGINE, TABLE_COMMENT, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table', ['table' => self::TABLE]);
        if (!is_array($table) || strcasecmp((string) ($table['ENGINE'] ?? ''), 'InnoDB') !== 0) { $errors[] = self::TABLE.' must use InnoDB.'; }
        if ((string) ($table['TABLE_COMMENT'] ?? '') !== self::PROFILE.':integrity') { $errors[] = self::TABLE.' has an unsupported profile comment.'; }
        if (!str_starts_with(strtolower((string) ($table['TABLE_COLLATION'] ?? '')), 'utf8mb4_')) { $errors[] = self::TABLE.' must use utf8mb4.'; }
        $expected = [
            'id' => ['bigint unsigned', false, null, true, false],
            'schema_version' => ['smallint unsigned', false, '1', false, false],
            'revision_id' => ['bigint unsigned', false, null, false, false],
            'integrity_profile' => ['varchar(64)', false, null, false, true],
            'representation_profile' => ['varchar(64)', false, null, false, true],
            'revision_digest' => ['binary(32)', false, null, false, false],
            'artifact_count' => ['int unsigned', false, null, false, false],
            'media_count' => ['int unsigned', false, null, false, false],
            'validated_at' => ['bigint', false, null, false, false],
        ];
        $columns = $this->connection->fetchAllAssociative('SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY ORDINAL_POSITION', ['table' => self::TABLE]);
        if (array_column($columns, 'COLUMN_NAME') !== array_keys($expected)) {
            $errors[] = self::TABLE.' column set/order does not match profile v1.';
        } else {
            foreach ($columns as $column) {
                [$type, $nullable, $default, $auto, $ascii] = $expected[(string) $column['COLUMN_NAME']];
                $actualDefault = $column['COLUMN_DEFAULT'] === null ? null : trim((string) $column['COLUMN_DEFAULT'], "'\"");
                if ($this->normalizeMysqlType((string) $column['COLUMN_TYPE']) !== $type
                    || (($column['IS_NULLABLE'] ?? '') === 'YES') !== $nullable
                    || $actualDefault !== $default
                    || str_contains(strtolower((string) $column['EXTRA']), 'auto_increment') !== $auto
                    || ($ascii && (strtolower((string) $column['CHARACTER_SET_NAME']) !== 'ascii' || strtolower((string) $column['COLLATION_NAME']) !== 'ascii_bin'))
                ) { $errors[] = self::TABLE.'.'.$column['COLUMN_NAME'].' does not match profile v1.'; }
            }
        }
        $indexes = [];
        foreach ($this->connection->fetchAllAssociative('SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY INDEX_NAME, SEQ_IN_INDEX', ['table' => self::TABLE]) as $row) {
            $name = (string) $row['INDEX_NAME'];
            $indexes[$name] ??= ['unique' => (int) $row['NON_UNIQUE'] === 0, 'columns' => []];
            $indexes[$name]['columns'][] = (string) $row['COLUMN_NAME'];
        }
        $expectedIndexes = ['PRIMARY' => ['unique' => true, 'columns' => ['id']], 'UNIQ_yenda_publication_revision_integrity_revision' => ['unique' => true, 'columns' => ['revision_id']]];
        ksort($indexes); ksort($expectedIndexes);
        if ($indexes !== $expectedIndexes) { $errors[] = self::TABLE.' index definitions do not match profile v1.'; }
        $foreign = $this->connection->fetchAssociative('SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = :table AND k.REFERENCED_TABLE_NAME IS NOT NULL', ['table' => self::TABLE]);
        if (!is_array($foreign)
            || ($foreign['CONSTRAINT_NAME'] ?? '') !== 'FK_yenda_publication_revision_integrity_revision'
            || ($foreign['COLUMN_NAME'] ?? '') !== 'revision_id'
            || ($foreign['REFERENCED_TABLE_NAME'] ?? '') !== PublicationRevisionRegistrySchema::REVISION
            || ($foreign['REFERENCED_COLUMN_NAME'] ?? '') !== 'id'
            || strtoupper((string) ($foreign['DELETE_RULE'] ?? '')) !== 'RESTRICT') {
            $errors[] = self::TABLE.' foreign-key definition does not match profile v1.';
        }
        return $this->result(true, $errors === [], $errors);
    }

    private function normalizeMysqlType(string $type): string
    {
        // MariaDB still reports integer display widths (for example
        // bigint(20) unsigned) even though they are not part of the storage
        // type. Accept only that semantically equivalent metadata spelling;
        // signedness, size and every non-integer type remain exact.
        return (string) preg_replace(
            '/\b(bigint|int|smallint)\(\d+\)/',
            '$1',
            strtolower(trim((string) preg_replace('/\s+/', ' ', $type))),
        );
    }

    private function normalizeSql(string $sql): string
    {
        return strtolower(trim((string) preg_replace('/\s+/', ' ', str_replace(['`', '"'], '', $sql))));
    }

    /** @param list<string> $errors */
    private function result(bool $installed, bool $compatible, array $errors): array
    {
        return ['installed' => $installed, 'compatible' => $compatible, 'profile' => self::PROFILE, 'errors' => $errors];
    }
}
