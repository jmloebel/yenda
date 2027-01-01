<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\DBAL\Platforms\SQLitePlatform;

/**
 * Explicit profile-v1 installer/inspector for private publication draft state.
 * Application boot and normal deployment never call install().
 */
final class PublicationDraftRegistrySchema
{
    public const PROFILE = 'yenda-publication-drafts-v1';
    public const VERSION = 1;
    public const PUBLICATION = 'yenda_publication';
    public const DRAFT = 'yenda_publication_draft';
    public const TEXT = 'yenda_publication_text';
    public const OBJECT_SELECTION = 'yenda_publication_object';
    public const VIEW_SELECTION = 'yenda_publication_view';
    public const LAYER_SELECTION = 'yenda_publication_layer';
    public const DEPENDENCY = 'yenda_publication_dependency';
    public const RIGHTS_SCOPE = 'yenda_publication_rights_scope';
    public const STATEMENT_TEXT = 'yenda_publication_statement_text';
    public const PROVIDER_LABEL = 'yenda_publication_provider_label';
    public const HOMEPAGE = 'yenda_publication_homepage';
    public const HOMEPAGE_LABEL = 'yenda_publication_homepage_label';
    public const VIEW_REVIEW = 'yenda_publication_view_review';
    public const AUDIT = 'yenda_publication_audit';
    public const AUDIT_ENTITY = 'yenda_publication_audit_entity';

    public function __construct(private readonly Connection $connection)
    {
    }

    /** @return list<string> */
    public static function tables(): array
    {
        return [
            self::PUBLICATION,
            self::DRAFT,
            self::TEXT,
            self::OBJECT_SELECTION,
            self::VIEW_SELECTION,
            self::LAYER_SELECTION,
            self::DEPENDENCY,
            self::RIGHTS_SCOPE,
            self::STATEMENT_TEXT,
            self::PROVIDER_LABEL,
            self::HOMEPAGE,
            self::HOMEPAGE_LABEL,
            self::VIEW_REVIEW,
            self::AUDIT,
            self::AUDIT_ENTITY,
        ];
    }

    /** @return array{installed:bool,compatible:bool,profile:string,errors:list<string>} */
    public function status(): array
    {
        try {
            $schemaManager = $this->connection->createSchemaManager();
            $existing = [];
            foreach (self::tables() as $table) {
                if ($schemaManager->tablesExist([$table])) {
                    $existing[] = $table;
                }
            }
            if ($existing === []) {
                return $this->result(false, false, ['Publication draft registry is not installed.']);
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
            return $this->result(false, false, ['Draft schema inspection failed: '.$exception->getMessage()]);
        }
    }

    /** @return array{created:list<string>,status:array{installed:bool,compatible:bool,profile:string,errors:list<string>}} */
    public function install(): array
    {
        $platform = $this->connection->getDatabasePlatform();
        if (!$platform instanceof AbstractMySQLPlatform && !$platform instanceof SQLitePlatform) {
            throw new \RuntimeException('Publication draft registry installation is unsupported for '.$platform::class.'.');
        }

        $schemaManager = $this->connection->createSchemaManager();
        $existing = [];
        foreach (self::tables() as $table) {
            if ($schemaManager->tablesExist([$table])) {
                $existing[] = $table;
                $errors = $this->tableErrors($table);
                if ($errors !== []) {
                    throw new \RuntimeException('Existing publication draft table is incompatible; refusing to alter or replace it. '.implode(' ', $errors));
                }
            }
        }

        $statements = $platform instanceof AbstractMySQLPlatform ? self::mysqlInstallStatements() : self::sqliteInstallStatements();
        $created = [];
        foreach ($statements as $table => $statement) {
            if (in_array($table, $existing, true)) {
                continue;
            }
            $this->connection->executeStatement($statement);
            $created[] = $table;
        }

        $status = $this->status();
        if (!$status['compatible']) {
            throw new \RuntimeException('Publication draft registry creation did not produce the supported profile: '.implode(' ', $status['errors']));
        }

        return ['created' => $created, 'status' => $status];
    }

    public function assertCompatible(): void
    {
        $status = $this->status();
        if (!$status['compatible']) {
            throw PublicationDraftException::unavailable();
        }
    }

    /** @return array<string,string> */
    public static function mysqlInstallStatements(): array
    {
        return [
            self::PUBLICATION => <<<'SQL'
CREATE TABLE `yenda_publication` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `publication_uuid` BINARY(16) NOT NULL,
  `project_identity_id` BIGINT UNSIGNED NOT NULL,
  `lifecycle_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_at` BIGINT NOT NULL,
  `created_by_user_id` BIGINT NULL,
  `discarded_at` BIGINT NULL,
  `discarded_by_user_id` BIGINT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_uuid` (`publication_uuid`),
  KEY `IDX_yenda_publication_project_state` (`project_identity_id`, `lifecycle_state`),
  CONSTRAINT `FK_yenda_publication_project_identity` FOREIGN KEY (`project_identity_id`) REFERENCES `yenda_project_identity` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:publication'
SQL,
            self::DRAFT => <<<'SQL'
CREATE TABLE `yenda_publication_draft` (
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `draft_version` BIGINT UNSIGNED NOT NULL,
  `updated_at` BIGINT NOT NULL,
  `updated_by_user_id` BIGINT NULL,
  PRIMARY KEY (`publication_id`),
  CONSTRAINT `FK_yenda_publication_draft_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:draft'
SQL,
            self::TEXT => <<<'SQL'
CREATE TABLE `yenda_publication_text` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `field_kind` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_text` (`publication_id`, `field_kind`, `language`),
  CONSTRAINT `FK_yenda_publication_text_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:text'
SQL,
            self::OBJECT_SELECTION => <<<'SQL'
CREATE TABLE `yenda_publication_object` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `object_uuid` BINARY(16) NOT NULL,
  `position` INT UNSIGNED NOT NULL,
  `inclusion_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_object_uuid` (`publication_id`, `object_uuid`),
  UNIQUE KEY `UNIQ_yenda_publication_object_position` (`publication_id`, `position`),
  CONSTRAINT `FK_yenda_publication_object_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:object-selection'
SQL,
            self::VIEW_SELECTION => <<<'SQL'
CREATE TABLE `yenda_publication_view` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `object_selection_id` BIGINT UNSIGNED NOT NULL,
  `view_uuid` BINARY(16) NOT NULL,
  `position` INT UNSIGNED NOT NULL,
  `inclusion_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_view_uuid` (`object_selection_id`, `view_uuid`),
  UNIQUE KEY `UNIQ_yenda_publication_view_position` (`object_selection_id`, `position`),
  KEY `IDX_yenda_publication_view_uuid` (`view_uuid`),
  CONSTRAINT `FK_yenda_publication_view_object` FOREIGN KEY (`object_selection_id`) REFERENCES `yenda_publication_object` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:view-selection'
SQL,
            self::LAYER_SELECTION => <<<'SQL'
CREATE TABLE `yenda_publication_layer` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `view_selection_id` BIGINT UNSIGNED NOT NULL,
  `layer_uuid` BINARY(16) NOT NULL,
  `position` INT UNSIGNED NOT NULL,
  `inclusion_state` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_layer_uuid` (`view_selection_id`, `layer_uuid`),
  UNIQUE KEY `UNIQ_yenda_publication_layer_position` (`view_selection_id`, `position`),
  KEY `IDX_yenda_publication_layer_uuid` (`layer_uuid`),
  CONSTRAINT `FK_yenda_publication_layer_view` FOREIGN KEY (`view_selection_id`) REFERENCES `yenda_publication_view` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:layer-selection'
SQL,
            self::DEPENDENCY => <<<'SQL'
CREATE TABLE `yenda_publication_dependency` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `decision_key` BINARY(32) NOT NULL,
  `source_layer_uuid` BINARY(16) NOT NULL,
  `dependency_kind` VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `target_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `target_uuid` BINARY(16) NULL,
  `decision` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `decided_at` BIGINT NOT NULL,
  `decided_by_user_id` BIGINT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_dependency` (`publication_id`, `decision_key`),
  KEY `IDX_yenda_publication_dependency_source` (`publication_id`, `source_layer_uuid`),
  CONSTRAINT `FK_yenda_publication_dependency_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:dependency'
SQL,
            self::RIGHTS_SCOPE => <<<'SQL'
CREATE TABLE `yenda_publication_rights_scope` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `scope_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `scope_uuid` BINARY(16) NOT NULL,
  `inheritance_mode` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rights_review_state` VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rights_uri` VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `statement_review_state` VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `provider_review_state` VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `provider_id` VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `homepage_review_state` VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_rights_scope` (`publication_id`, `scope_type`, `scope_uuid`),
  CONSTRAINT `FK_yenda_publication_rights_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:rights-scope'
SQL,
            self::STATEMENT_TEXT => <<<'SQL'
CREATE TABLE `yenda_publication_statement_text` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rights_scope_id` BIGINT UNSIGNED NOT NULL,
  `statement_part` VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_statement_text` (`rights_scope_id`, `statement_part`, `language`),
  CONSTRAINT `FK_yenda_publication_statement_scope` FOREIGN KEY (`rights_scope_id`) REFERENCES `yenda_publication_rights_scope` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:statement-text'
SQL,
            self::PROVIDER_LABEL => <<<'SQL'
CREATE TABLE `yenda_publication_provider_label` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rights_scope_id` BIGINT UNSIGNED NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` VARCHAR(4096) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_provider_label` (`rights_scope_id`, `language`),
  CONSTRAINT `FK_yenda_publication_provider_scope` FOREIGN KEY (`rights_scope_id`) REFERENCES `yenda_publication_rights_scope` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:provider-label'
SQL,
            self::HOMEPAGE => <<<'SQL'
CREATE TABLE `yenda_publication_homepage` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rights_scope_id` BIGINT UNSIGNED NOT NULL,
  `owner_kind` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `position` INT UNSIGNED NOT NULL,
  `url` VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_homepage_position` (`rights_scope_id`, `owner_kind`, `position`),
  UNIQUE KEY `UNIQ_yenda_publication_homepage_url` (`rights_scope_id`, `owner_kind`, `url`),
  CONSTRAINT `FK_yenda_publication_homepage_scope` FOREIGN KEY (`rights_scope_id`) REFERENCES `yenda_publication_rights_scope` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:homepage'
SQL,
            self::HOMEPAGE_LABEL => <<<'SQL'
CREATE TABLE `yenda_publication_homepage_label` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `homepage_id` BIGINT UNSIGNED NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` VARCHAR(4096) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_homepage_label` (`homepage_id`, `language`),
  CONSTRAINT `FK_yenda_publication_homepage_label_parent` FOREIGN KEY (`homepage_id`) REFERENCES `yenda_publication_homepage` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:homepage-label'
SQL,
            self::VIEW_REVIEW => <<<'SQL'
CREATE TABLE `yenda_publication_view_review` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `view_uuid` BINARY(16) NOT NULL,
  `effective_scope_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `effective_scope_uuid` BINARY(16) NOT NULL,
  `configuration_digest` BINARY(32) NOT NULL,
  `confirmed_at` BIGINT NOT NULL,
  `confirmed_by_user_id` BIGINT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_view_review` (`publication_id`, `view_uuid`),
  CONSTRAINT `FK_yenda_publication_view_review_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:view-review'
SQL,
            self::AUDIT => <<<'SQL'
CREATE TABLE `yenda_publication_audit` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `occurred_at` BIGINT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `draft_version_before` BIGINT UNSIGNED NULL,
  `draft_version_after` BIGINT UNSIGNED NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  KEY `IDX_yenda_publication_audit_time` (`publication_id`, `occurred_at`, `id`),
  CONSTRAINT `FK_yenda_publication_audit_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:audit'
SQL,
            self::AUDIT_ENTITY => <<<'SQL'
CREATE TABLE `yenda_publication_audit_entity` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `audit_id` BIGINT UNSIGNED NOT NULL,
  `entity_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `entity_uuid` BINARY(16) NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_audit_entity` (`audit_id`, `entity_type`, `entity_uuid`),
  CONSTRAINT `FK_yenda_publication_audit_entity_event` FOREIGN KEY (`audit_id`) REFERENCES `yenda_publication_audit` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:audit-entity'
SQL,
        ];
    }

    /** @return array<string,string> */
    public static function sqliteInstallStatements(): array
    {
        $mysql = self::mysqlInstallStatements();

        return [
            self::PUBLICATION => 'CREATE TABLE yenda_publication (id INTEGER PRIMARY KEY AUTOINCREMENT, schema_version INTEGER NOT NULL DEFAULT 1, publication_uuid BLOB NOT NULL UNIQUE, project_identity_id INTEGER NOT NULL, lifecycle_state TEXT NOT NULL, created_at INTEGER NOT NULL, created_by_user_id INTEGER NULL, discarded_at INTEGER NULL, discarded_by_user_id INTEGER NULL, FOREIGN KEY (project_identity_id) REFERENCES yenda_project_identity(id) ON DELETE RESTRICT, CHECK (length(publication_uuid) = 16))',
            self::DRAFT => 'CREATE TABLE yenda_publication_draft (publication_id INTEGER PRIMARY KEY, draft_version INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by_user_id INTEGER NULL, FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE)',
            self::TEXT => 'CREATE TABLE yenda_publication_text (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, field_kind TEXT NOT NULL, language TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (publication_id, field_kind, language), FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE)',
            self::OBJECT_SELECTION => 'CREATE TABLE yenda_publication_object (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, object_uuid BLOB NOT NULL, position INTEGER NOT NULL, inclusion_state TEXT NOT NULL, reason_code TEXT NULL, UNIQUE (publication_id, object_uuid), UNIQUE (publication_id, position), FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE, CHECK (length(object_uuid) = 16))',
            self::VIEW_SELECTION => 'CREATE TABLE yenda_publication_view (id INTEGER PRIMARY KEY AUTOINCREMENT, object_selection_id INTEGER NOT NULL, view_uuid BLOB NOT NULL, position INTEGER NOT NULL, inclusion_state TEXT NOT NULL, reason_code TEXT NULL, UNIQUE (object_selection_id, view_uuid), UNIQUE (object_selection_id, position), FOREIGN KEY (object_selection_id) REFERENCES yenda_publication_object(id) ON DELETE CASCADE, CHECK (length(view_uuid) = 16))',
            self::LAYER_SELECTION => 'CREATE TABLE yenda_publication_layer (id INTEGER PRIMARY KEY AUTOINCREMENT, view_selection_id INTEGER NOT NULL, layer_uuid BLOB NOT NULL, position INTEGER NOT NULL, inclusion_state TEXT NOT NULL, reason_code TEXT NULL, UNIQUE (view_selection_id, layer_uuid), UNIQUE (view_selection_id, position), FOREIGN KEY (view_selection_id) REFERENCES yenda_publication_view(id) ON DELETE CASCADE, CHECK (length(layer_uuid) = 16))',
            self::DEPENDENCY => 'CREATE TABLE yenda_publication_dependency (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, decision_key BLOB NOT NULL, source_layer_uuid BLOB NOT NULL, dependency_kind TEXT NOT NULL, target_type TEXT NOT NULL, target_uuid BLOB NULL, decision TEXT NOT NULL, decided_at INTEGER NOT NULL, decided_by_user_id INTEGER NULL, UNIQUE (publication_id, decision_key), FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE, CHECK (length(decision_key) = 32), CHECK (length(source_layer_uuid) = 16), CHECK (target_uuid IS NULL OR length(target_uuid) = 16))',
            self::RIGHTS_SCOPE => 'CREATE TABLE yenda_publication_rights_scope (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, scope_type TEXT NOT NULL, scope_uuid BLOB NOT NULL, inheritance_mode TEXT NOT NULL, rights_review_state TEXT NOT NULL, rights_uri TEXT NULL, statement_review_state TEXT NOT NULL, provider_review_state TEXT NOT NULL, provider_id TEXT NULL, homepage_review_state TEXT NOT NULL, UNIQUE (publication_id, scope_type, scope_uuid), FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE, CHECK (length(scope_uuid) = 16))',
            self::STATEMENT_TEXT => 'CREATE TABLE yenda_publication_statement_text (id INTEGER PRIMARY KEY AUTOINCREMENT, rights_scope_id INTEGER NOT NULL, statement_part TEXT NOT NULL, language TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (rights_scope_id, statement_part, language), FOREIGN KEY (rights_scope_id) REFERENCES yenda_publication_rights_scope(id) ON DELETE CASCADE)',
            self::PROVIDER_LABEL => 'CREATE TABLE yenda_publication_provider_label (id INTEGER PRIMARY KEY AUTOINCREMENT, rights_scope_id INTEGER NOT NULL, language TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (rights_scope_id, language), FOREIGN KEY (rights_scope_id) REFERENCES yenda_publication_rights_scope(id) ON DELETE CASCADE)',
            self::HOMEPAGE => 'CREATE TABLE yenda_publication_homepage (id INTEGER PRIMARY KEY AUTOINCREMENT, rights_scope_id INTEGER NOT NULL, owner_kind TEXT NOT NULL, position INTEGER NOT NULL, url TEXT NOT NULL, UNIQUE (rights_scope_id, owner_kind, position), UNIQUE (rights_scope_id, owner_kind, url), FOREIGN KEY (rights_scope_id) REFERENCES yenda_publication_rights_scope(id) ON DELETE CASCADE)',
            self::HOMEPAGE_LABEL => 'CREATE TABLE yenda_publication_homepage_label (id INTEGER PRIMARY KEY AUTOINCREMENT, homepage_id INTEGER NOT NULL, language TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (homepage_id, language), FOREIGN KEY (homepage_id) REFERENCES yenda_publication_homepage(id) ON DELETE CASCADE)',
            self::VIEW_REVIEW => 'CREATE TABLE yenda_publication_view_review (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, view_uuid BLOB NOT NULL, effective_scope_type TEXT NOT NULL, effective_scope_uuid BLOB NOT NULL, configuration_digest BLOB NOT NULL, confirmed_at INTEGER NOT NULL, confirmed_by_user_id INTEGER NULL, UNIQUE (publication_id, view_uuid), FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE CASCADE, CHECK (length(view_uuid) = 16), CHECK (length(effective_scope_uuid) = 16), CHECK (length(configuration_digest) = 32))',
            self::AUDIT => 'CREATE TABLE yenda_publication_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id INTEGER NOT NULL, occurred_at INTEGER NOT NULL, actor_user_id INTEGER NULL, action_code TEXT NOT NULL, draft_version_before INTEGER NULL, draft_version_after INTEGER NULL, reason_code TEXT NULL, FOREIGN KEY (publication_id) REFERENCES yenda_publication(id) ON DELETE RESTRICT)',
            self::AUDIT_ENTITY => 'CREATE TABLE yenda_publication_audit_entity (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INTEGER NOT NULL, entity_type TEXT NOT NULL, entity_uuid BLOB NOT NULL, reason_code TEXT NULL, UNIQUE (audit_id, entity_type, entity_uuid), FOREIGN KEY (audit_id) REFERENCES yenda_publication_audit(id) ON DELETE RESTRICT, CHECK (length(entity_uuid) = 16))',
        ];
    }

    /** @return list<string> */
    private function tableErrors(string $table): array
    {
        $platform = $this->connection->getDatabasePlatform();
        $expectedSql = ($platform instanceof AbstractMySQLPlatform ? self::mysqlInstallStatements() : self::sqliteInstallStatements())[$table] ?? null;
        if ($expectedSql === null) {
            return ['Unexpected publication draft table '.$table.'.'];
        }

        if ($platform instanceof AbstractMySQLPlatform) {
            $row = $this->connection->fetchAssociative(
                'SELECT ENGINE, TABLE_COMMENT, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table',
                ['table' => $table],
            );
            $errors = [];
            if (!is_array($row) || strcasecmp((string) ($row['ENGINE'] ?? ''), 'InnoDB') !== 0) {
                $errors[] = $table.' must use InnoDB.';
            }
            if (!str_starts_with((string) ($row['TABLE_COMMENT'] ?? ''), self::PROFILE.':')) {
                $errors[] = $table.' has an unsupported profile comment.';
            }
            if (!str_starts_with(strtolower((string) ($row['TABLE_COLLATION'] ?? '')), 'utf8mb4_')) {
                $errors[] = $table.' must use a utf8mb4 table collation.';
            }

            $expectedColumns = $this->columnProfilesFromCreate($expectedSql);
            $actualColumns = $this->connection->fetchAllAssociative(
                'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME '
                .'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY ORDINAL_POSITION',
                ['table' => $table],
            );
            if (array_column($actualColumns, 'COLUMN_NAME') !== array_keys($expectedColumns)) {
                $errors[] = $table.' column set/order does not match profile v1.';
            } else {
                foreach ($actualColumns as $column) {
                    $name = (string) $column['COLUMN_NAME'];
                    $expected = $expectedColumns[$name];
                    $actualDefault = $column['COLUMN_DEFAULT'];
                    if ($actualDefault !== null) {
                        $actualDefault = trim((string) $actualDefault, "'\"");
                        if (strcasecmp($actualDefault, 'NULL') === 0) {
                            $actualDefault = null;
                        }
                    }
                    if ($this->normalizeMysqlType((string) $column['COLUMN_TYPE']) !== $expected['type']
                        || (($column['IS_NULLABLE'] ?? null) === 'YES') !== $expected['nullable']
                        || $actualDefault !== $expected['default']
                        || str_contains(strtolower((string) ($column['EXTRA'] ?? '')), 'auto_increment') !== $expected['autoIncrement']
                        || ($expected['ascii'] && (strtolower((string) ($column['CHARACTER_SET_NAME'] ?? '')) !== 'ascii'
                            || strtolower((string) ($column['COLLATION_NAME'] ?? '')) !== 'ascii_bin'))) {
                        $errors[] = $table.'.'.$name.' does not match the profile-v1 column contract.';
                    }
                }
            }

            $expectedIndexes = $this->indexProfilesFromCreate($expectedSql);
            $actualIndexes = [];
            foreach ($this->connection->fetchAllAssociative(
                'SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS '
                .'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ORDER BY INDEX_NAME, SEQ_IN_INDEX',
                ['table' => $table],
            ) as $index) {
                $name = (string) $index['INDEX_NAME'];
                $actualIndexes[$name] ??= ['unique' => (int) $index['NON_UNIQUE'] === 0, 'columns' => []];
                $actualIndexes[$name]['columns'][] = (string) $index['COLUMN_NAME'];
            }
            ksort($expectedIndexes);
            ksort($actualIndexes);
            if ($actualIndexes !== $expectedIndexes) {
                $errors[] = $table.' index definitions do not match profile v1.';
            }

            $expectedForeignKeys = $this->foreignKeyProfilesFromCreate($expectedSql);
            $actualForeignKeys = [];
            foreach ($this->connection->fetchAllAssociative(
                'SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE '
                .'FROM information_schema.KEY_COLUMN_USAGE k INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS r '
                .'ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME '
                .'WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = :table AND k.REFERENCED_TABLE_NAME IS NOT NULL '
                .'ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION',
                ['table' => $table],
            ) as $foreignKey) {
                $name = (string) $foreignKey['CONSTRAINT_NAME'];
                $actualForeignKeys[$name] ??= [
                    'columns' => [],
                    'referencedTable' => (string) $foreignKey['REFERENCED_TABLE_NAME'],
                    'referencedColumns' => [],
                    'deleteRule' => strtoupper((string) $foreignKey['DELETE_RULE']),
                ];
                $actualForeignKeys[$name]['columns'][] = (string) $foreignKey['COLUMN_NAME'];
                $actualForeignKeys[$name]['referencedColumns'][] = (string) $foreignKey['REFERENCED_COLUMN_NAME'];
            }
            ksort($expectedForeignKeys);
            ksort($actualForeignKeys);
            if ($actualForeignKeys !== $expectedForeignKeys) {
                $errors[] = $table.' foreign-key definitions do not match profile v1.';
            }

            return $errors;
        }

        if ($platform instanceof SQLitePlatform) {
            $actualSql = (string) $this->connection->fetchOne(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :table",
                ['table' => $table],
            );
            if ($this->normalizeSql($actualSql) !== $this->normalizeSql($expectedSql)) {
                return [$table.' SQLite test shape does not match profile v1.'];
            }

            return [];
        }

        return ['Unsupported database platform '.$platform::class.'.'];
    }

    /** @return array<string,array{type:string,nullable:bool,default:?string,autoIncrement:bool,ascii:bool}> */
    private function columnProfilesFromCreate(string $sql): array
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
    private function indexProfilesFromCreate(string $sql): array
    {
        $profiles = [];
        if (preg_match('/PRIMARY KEY \(([^)]+)\)/i', $sql, $primary) === 1) {
            $profiles['PRIMARY'] = ['unique' => true, 'columns' => $this->identifierList($primary[1])];
        }
        preg_match_all('/^\s*(UNIQUE )?KEY `([^`]+)` \(([^)]+)\)/mi', $sql, $matches, PREG_SET_ORDER);
        foreach ($matches as $match) {
            $profiles[(string) $match[2]] = ['unique' => trim((string) $match[1]) !== '', 'columns' => $this->identifierList((string) $match[3])];
        }

        return $profiles;
    }

    /** @return array<string,array{columns:list<string>,referencedTable:string,referencedColumns:list<string>,deleteRule:string}> */
    private function foreignKeyProfilesFromCreate(string $sql): array
    {
        preg_match_all('/CONSTRAINT `([^`]+)` FOREIGN KEY \(([^)]+)\) REFERENCES `([^`]+)` \(([^)]+)\) ON DELETE (CASCADE|RESTRICT)/i', $sql, $matches, PREG_SET_ORDER);
        $profiles = [];
        foreach ($matches as $match) {
            $profiles[(string) $match[1]] = [
                'columns' => $this->identifierList((string) $match[2]),
                'referencedTable' => (string) $match[3],
                'referencedColumns' => $this->identifierList((string) $match[4]),
                'deleteRule' => strtoupper((string) $match[5]),
            ];
        }

        return $profiles;
    }

    /** @return list<string> */
    private function identifierList(string $value): array
    {
        return array_values(array_map(static fn (string $item): string => trim($item, " `\t\n\r\0\x0B"), explode(',', $value)));
    }

    private function normalizeMysqlType(string $type): string
    {
        $type = strtolower(trim((string) preg_replace('/\s+/', ' ', $type)));

        return (string) preg_replace('/\b(bigint|int|smallint)\(\d+\)/', '$1', $type);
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
