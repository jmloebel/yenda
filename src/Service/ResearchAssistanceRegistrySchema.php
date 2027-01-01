<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\DBAL\Platforms\SQLitePlatform;

/** Exact additive F4-T1 profile. Legacy tables are never altered. */
final class ResearchAssistanceRegistrySchema
{
    public const PROFILE = 'yenda-research-assistance-v1';
    public const VERSION = 1;
    public const PROJECT_TASK = 'yenda_assistance_project_task';
    public const SUGGESTION = 'yenda_assistance_suggestion';
    public const EVENT = 'yenda_assistance_event';

    public function __construct(private readonly Connection $connection) {}

    /** @return list<string> */
    public static function tables(): array { return [self::PROJECT_TASK, self::SUGGESTION, self::EVENT]; }

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    public function status(): array
    {
        try {
            $manager = $this->connection->createSchemaManager();
            $present = array_values(array_filter(self::tables(), static fn (string $table): bool => $manager->tablesExist([$table])));
            if ($present === []) return $this->result(false, false, ['Research assistance registry is not installed.']);
            if (count($present) !== count(self::tables())) return $this->result(true, false, ['Research assistance registry is partially installed.']);
            $platform = $this->connection->getDatabasePlatform();
            if ($platform instanceof SQLitePlatform) {
                $errors = [];
                foreach (self::sqliteTableStatements() as $index => $expected) {
                    $table = self::tables()[$index];
                    $actual = (string) $this->connection->fetchOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :table", ['table' => $table]);
                    if ($this->normalizeSql($actual) !== $this->normalizeSql($expected)) $errors[] = $table.' SQLite test shape does not match profile v1.';
                }
                foreach (self::sqliteIndexStatements() as $name => $expected) {
                    $actual = (string) $this->connection->fetchOne("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = :name", ['name' => $name]);
                    if ($this->normalizeSql($actual) !== $this->normalizeSql($expected)) $errors[] = $name.' SQLite test index does not match profile v1.';
                }
                return $this->result(true, $errors === [], $errors);
            }
            if (!$platform instanceof AbstractMySQLPlatform) return $this->result(true, false, ['Unsupported database platform '.$platform::class.'.']);
            return $this->mysqlStatus();
        } catch (\Throwable $exception) {
            return $this->result(false, false, ['Research assistance schema inspection failed: '.$exception->getMessage()]);
        }
    }

    /** @return array{created:list<string>,status:array<string,mixed>} */
    public function install(): array
    {
        $platform = $this->connection->getDatabasePlatform();
        if (!$platform instanceof AbstractMySQLPlatform && !$platform instanceof SQLitePlatform) {
            throw new \RuntimeException('Research assistance registry installation is unsupported for '.$platform::class.'.');
        }
        $manager = $this->connection->createSchemaManager();
        $present = array_values(array_filter(self::tables(), static fn (string $table): bool => $manager->tablesExist([$table])));
        if ($present !== []) {
            $status = $this->status();
            if (!$status['compatible']) throw new \RuntimeException('Existing Research assistance tables are incompatible; refusing to alter or replace them. '.implode(' ', $status['errors']));
            return ['created' => [], 'status' => $status];
        }
        $statements = $platform instanceof AbstractMySQLPlatform ? self::mysqlInstallStatements() : self::sqliteInstallStatements();
        foreach ($statements as $statement) $this->connection->executeStatement($statement);
        $status = $this->status();
        if (!$status['compatible']) throw new \RuntimeException('Research assistance registry creation did not produce the supported profile.');
        return ['created' => self::tables(), 'status' => $status];
    }

    /** @return list<string> */
    public static function mysqlInstallStatements(): array
    {
        return [
<<<'SQL'
CREATE TABLE `yenda_assistance_project_task` (
  `project_id` BIGINT NOT NULL,
  `task_code` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `provider_profile_id` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `enabled_at` BIGINT NOT NULL,
  `enabled_by_user_id` BIGINT NULL,
  `updated_at` BIGINT NOT NULL,
  `updated_by_user_id` BIGINT NULL,
  PRIMARY KEY (`project_id`, `task_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-research-assistance-v1:project-task'
SQL,
<<<'SQL'
CREATE TABLE `yenda_assistance_suggestion` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `suggestion_uuid` BINARY(16) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `requested_by_user_id` BIGINT NOT NULL,
  `task_code` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `provider_class` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `provider_profile_id` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `policy_id` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `generator_name` VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `generator_version` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `generator_digest` BINARY(32) NOT NULL,
  `lifecycle_state` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source_id` BIGINT NOT NULL,
  `source_uuid` BINARY(16) NOT NULL,
  `source_fingerprint` BINARY(32) NOT NULL,
  `target_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `target_id` BIGINT NOT NULL,
  `target_uuid` BINARY(16) NOT NULL,
  `target_record_id` BIGINT NULL,
  `target_key` VARCHAR(255) NULL,
  `target_language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `target_before_fingerprint` BINARY(32) NOT NULL,
  `proposal_media_type` VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `proposal_digest` BINARY(32) NOT NULL,
  `proposal_payload` MEDIUMTEXT NOT NULL,
  `evidence_payload` TEXT NOT NULL,
  `requested_at` BIGINT NOT NULL,
  `started_at` BIGINT NULL,
  `ready_at` BIGINT NULL,
  `expires_at` BIGINT NOT NULL,
  `decided_at` BIGINT NULL,
  `decided_by_user_id` BIGINT NULL,
  `corrected` TINYINT(1) NOT NULL DEFAULT 0,
  `final_value_digest` BINARY(32) NULL,
  `adoption_token_digest` BINARY(32) NULL,
  `adoption_expires_at` BIGINT NULL,
  `applied_at` BIGINT NULL,
  `failure_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_assistance_suggestion_uuid` (`suggestion_uuid`),
  KEY `IDX_yenda_assistance_requester_state` (`project_id`, `requested_by_user_id`, `lifecycle_state`),
  KEY `IDX_yenda_assistance_target_state` (`project_id`, `target_type`, `target_id`, `lifecycle_state`),
  KEY `IDX_yenda_assistance_state_expiry` (`lifecycle_state`, `expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-research-assistance-v1:suggestion'
SQL,
<<<'SQL'
CREATE TABLE `yenda_assistance_event` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `suggestion_id` BIGINT UNSIGNED NOT NULL,
  `occurred_at` BIGINT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `event_code` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `state_before` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `state_after` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  KEY `IDX_yenda_assistance_event_suggestion` (`suggestion_id`, `occurred_at`),
  CONSTRAINT `FK_yenda_assistance_event_suggestion` FOREIGN KEY (`suggestion_id`) REFERENCES `yenda_assistance_suggestion` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-research-assistance-v1:event'
SQL,
        ];
    }

    /** @return list<string> */
    public static function sqliteInstallStatements(): array
    {
        return [...self::sqliteTableStatements(), ...array_values(self::sqliteIndexStatements())];
    }

    /** @return list<string> */
    private static function sqliteTableStatements(): array
    {
        return [
            'CREATE TABLE yenda_assistance_project_task (project_id INTEGER NOT NULL, task_code TEXT NOT NULL, schema_version INTEGER NOT NULL DEFAULT 1, provider_profile_id TEXT NOT NULL, enabled_at INTEGER NOT NULL, enabled_by_user_id INTEGER NULL, updated_at INTEGER NOT NULL, updated_by_user_id INTEGER NULL, PRIMARY KEY (project_id, task_code))',
            'CREATE TABLE yenda_assistance_suggestion (id INTEGER PRIMARY KEY AUTOINCREMENT, schema_version INTEGER NOT NULL DEFAULT 1, suggestion_uuid BLOB NOT NULL UNIQUE, project_id INTEGER NOT NULL, requested_by_user_id INTEGER NOT NULL, task_code TEXT NOT NULL, provider_class TEXT NOT NULL, provider_profile_id TEXT NOT NULL, policy_id TEXT NOT NULL, generator_name TEXT NOT NULL, generator_version TEXT NOT NULL, generator_digest BLOB NOT NULL, lifecycle_state TEXT NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, source_uuid BLOB NOT NULL, source_fingerprint BLOB NOT NULL, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, target_uuid BLOB NOT NULL, target_record_id INTEGER NULL, target_key TEXT NULL, target_language TEXT NULL, target_before_fingerprint BLOB NOT NULL, proposal_media_type TEXT NOT NULL, proposal_digest BLOB NOT NULL, proposal_payload TEXT NOT NULL, evidence_payload TEXT NOT NULL, requested_at INTEGER NOT NULL, started_at INTEGER NULL, ready_at INTEGER NULL, expires_at INTEGER NOT NULL, decided_at INTEGER NULL, decided_by_user_id INTEGER NULL, corrected INTEGER NOT NULL DEFAULT 0, final_value_digest BLOB NULL, adoption_token_digest BLOB NULL, adoption_expires_at INTEGER NULL, applied_at INTEGER NULL, failure_code TEXT NULL, CHECK (length(suggestion_uuid) = 16), CHECK (length(generator_digest) = 32), CHECK (length(source_uuid) = 16), CHECK (length(source_fingerprint) = 32), CHECK (length(target_uuid) = 16), CHECK (length(target_before_fingerprint) = 32), CHECK (length(proposal_digest) = 32), CHECK (final_value_digest IS NULL OR length(final_value_digest) = 32), CHECK (adoption_token_digest IS NULL OR length(adoption_token_digest) = 32))',
            'CREATE TABLE yenda_assistance_event (id INTEGER PRIMARY KEY AUTOINCREMENT, schema_version INTEGER NOT NULL DEFAULT 1, suggestion_id INTEGER NOT NULL, occurred_at INTEGER NOT NULL, actor_user_id INTEGER NULL, event_code TEXT NOT NULL, state_before TEXT NULL, state_after TEXT NOT NULL, reason_code TEXT NULL, FOREIGN KEY (suggestion_id) REFERENCES yenda_assistance_suggestion(id) ON DELETE CASCADE)',
        ];
    }

    /** @return array<string,string> */
    private static function sqliteIndexStatements(): array
    {
        return [
            'IDX_yenda_assistance_requester_state' => 'CREATE INDEX IDX_yenda_assistance_requester_state ON yenda_assistance_suggestion (project_id, requested_by_user_id, lifecycle_state)',
            'IDX_yenda_assistance_target_state' => 'CREATE INDEX IDX_yenda_assistance_target_state ON yenda_assistance_suggestion (project_id, target_type, target_id, lifecycle_state)',
            'IDX_yenda_assistance_state_expiry' => 'CREATE INDEX IDX_yenda_assistance_state_expiry ON yenda_assistance_suggestion (lifecycle_state, expires_at)',
            'IDX_yenda_assistance_event_suggestion' => 'CREATE INDEX IDX_yenda_assistance_event_suggestion ON yenda_assistance_event (suggestion_id, occurred_at)',
        ];
    }

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    private function mysqlStatus(): array
    {
        $errors = [];
        $expectedColumns = [
            self::PROJECT_TASK => ['project_id','task_code','schema_version','provider_profile_id','enabled_at','enabled_by_user_id','updated_at','updated_by_user_id'],
            self::SUGGESTION => ['id','schema_version','suggestion_uuid','project_id','requested_by_user_id','task_code','provider_class','provider_profile_id','policy_id','generator_name','generator_version','generator_digest','lifecycle_state','source_type','source_id','source_uuid','source_fingerprint','target_type','target_id','target_uuid','target_record_id','target_key','target_language','target_before_fingerprint','proposal_media_type','proposal_digest','proposal_payload','evidence_payload','requested_at','started_at','ready_at','expires_at','decided_at','decided_by_user_id','corrected','final_value_digest','adoption_token_digest','adoption_expires_at','applied_at','failure_code'],
            self::EVENT => ['id','schema_version','suggestion_id','occurred_at','actor_user_id','event_code','state_before','state_after','reason_code'],
        ];
        $comments = [self::PROJECT_TASK => self::PROFILE.':project-task', self::SUGGESTION => self::PROFILE.':suggestion', self::EVENT => self::PROFILE.':event'];
        foreach (self::tables() as $table) {
            $shape = $this->connection->fetchAssociative('SELECT ENGINE, TABLE_COMMENT, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table', ['table' => $table]);
            if (!is_array($shape) || strcasecmp((string) ($shape['ENGINE'] ?? ''), 'InnoDB') !== 0) $errors[] = $table.' must use InnoDB.';
            if ((string) ($shape['TABLE_COMMENT'] ?? '') !== $comments[$table]) $errors[] = $table.' has an unsupported profile comment.';
            if (!str_starts_with(strtolower((string) ($shape['TABLE_COLLATION'] ?? '')), 'utf8mb4_')) $errors[] = $table.' must use utf8mb4.';
            $columns = $this->connection->fetchFirstColumn('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY ORDINAL_POSITION', ['table' => $table]);
            if ($columns !== $expectedColumns[$table]) $errors[] = $table.' column set/order does not match profile v1.';
        }
        $binaryColumns = $this->connection->fetchAllKeyValue("SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME), COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND ((TABLE_NAME = :suggestion AND COLUMN_NAME IN ('suggestion_uuid','generator_digest','source_uuid','source_fingerprint','target_uuid','target_before_fingerprint','proposal_digest','final_value_digest','adoption_token_digest'))) ORDER BY TABLE_NAME, ORDINAL_POSITION", ['suggestion' => self::SUGGESTION]);
        $expectedBinaryColumns = [
            self::SUGGESTION.'.suggestion_uuid' => 'binary(16)',
            self::SUGGESTION.'.generator_digest' => 'binary(32)',
            self::SUGGESTION.'.source_uuid' => 'binary(16)',
            self::SUGGESTION.'.source_fingerprint' => 'binary(32)',
            self::SUGGESTION.'.target_uuid' => 'binary(16)',
            self::SUGGESTION.'.target_before_fingerprint' => 'binary(32)',
            self::SUGGESTION.'.proposal_digest' => 'binary(32)',
            self::SUGGESTION.'.final_value_digest' => 'binary(32)',
            self::SUGGESTION.'.adoption_token_digest' => 'binary(32)',
        ];
        if (array_map('strtolower', $binaryColumns) !== $expectedBinaryColumns) $errors[] = 'Research assistance binary identities/digests do not match profile v1.';
        $indexRows = $this->connection->fetchAllAssociative('SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (:task, :suggestion, :event) ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX', ['task' => self::PROJECT_TASK, 'suggestion' => self::SUGGESTION, 'event' => self::EVENT]);
        $indexes = [];
        foreach ($indexRows as $row) {
            $key = $row['TABLE_NAME'].'.'.$row['INDEX_NAME'];
            $indexes[$key] ??= ['unique' => (int) $row['NON_UNIQUE'] === 0, 'columns' => []];
            $indexes[$key]['columns'][] = (string) $row['COLUMN_NAME'];
        }
        $expectedIndexes = [
            self::PROJECT_TASK.'.PRIMARY' => ['unique'=>true,'columns'=>['project_id','task_code']],
            self::SUGGESTION.'.PRIMARY' => ['unique'=>true,'columns'=>['id']],
            self::SUGGESTION.'.UNIQ_yenda_assistance_suggestion_uuid' => ['unique'=>true,'columns'=>['suggestion_uuid']],
            self::SUGGESTION.'.IDX_yenda_assistance_requester_state' => ['unique'=>false,'columns'=>['project_id','requested_by_user_id','lifecycle_state']],
            self::SUGGESTION.'.IDX_yenda_assistance_target_state' => ['unique'=>false,'columns'=>['project_id','target_type','target_id','lifecycle_state']],
            self::SUGGESTION.'.IDX_yenda_assistance_state_expiry' => ['unique'=>false,'columns'=>['lifecycle_state','expires_at']],
            self::EVENT.'.PRIMARY' => ['unique'=>true,'columns'=>['id']],
            self::EVENT.'.IDX_yenda_assistance_event_suggestion' => ['unique'=>false,'columns'=>['suggestion_id','occurred_at']],
        ];
        ksort($indexes); ksort($expectedIndexes);
        if ($indexes !== $expectedIndexes) $errors[] = 'Research assistance index definitions do not match profile v1.';
        $foreignKeys = $this->connection->fetchAllAssociative('SELECT k.CONSTRAINT_NAME AS constraint_name, k.TABLE_NAME AS table_name, k.COLUMN_NAME AS column_name, k.REFERENCED_TABLE_NAME AS referenced_table_name, k.REFERENCED_COLUMN_NAME AS referenced_column_name, r.DELETE_RULE AS delete_rule FROM information_schema.KEY_COLUMN_USAGE k INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = :event AND k.REFERENCED_TABLE_NAME IS NOT NULL', ['event' => self::EVENT]);
        if ($foreignKeys !== [[
            'constraint_name' => 'FK_yenda_assistance_event_suggestion',
            'table_name' => self::EVENT,
            'column_name' => 'suggestion_id',
            'referenced_table_name' => self::SUGGESTION,
            'referenced_column_name' => 'id',
            'delete_rule' => 'CASCADE',
        ]]) $errors[] = 'Research assistance event foreign key does not match profile v1.';
        return $this->result(true, $errors === [], $errors);
    }

    private function normalizeSql(string $sql): string { return strtolower(trim((string) preg_replace('/\s+/', ' ', str_replace(['`', '"'], '', $sql)))); }

    /** @param list<string> $errors @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    private function result(bool $installed, bool $compatible, array $errors): array { return ['installed'=>$installed,'compatible'=>$compatible,'profile'=>self::PROFILE,'errors'=>$errors]; }
}
