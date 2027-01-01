-- F3-T4c1 private Publication draft registry (profile v1).
-- Run only through the backup-gated operator procedure.
-- This file contains only additive CREATE TABLE statements.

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:publication';

CREATE TABLE `yenda_publication_draft` (
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `draft_version` BIGINT UNSIGNED NOT NULL,
  `updated_at` BIGINT NOT NULL,
  `updated_by_user_id` BIGINT NULL,
  PRIMARY KEY (`publication_id`),
  CONSTRAINT `FK_yenda_publication_draft_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:draft';

CREATE TABLE `yenda_publication_text` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `publication_id` BIGINT UNSIGNED NOT NULL,
  `field_kind` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_text` (`publication_id`, `field_kind`, `language`),
  CONSTRAINT `FK_yenda_publication_text_publication` FOREIGN KEY (`publication_id`) REFERENCES `yenda_publication` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:text';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:object-selection';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:view-selection';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:layer-selection';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:dependency';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:rights-scope';

CREATE TABLE `yenda_publication_statement_text` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rights_scope_id` BIGINT UNSIGNED NOT NULL,
  `statement_part` VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_statement_text` (`rights_scope_id`, `statement_part`, `language`),
  CONSTRAINT `FK_yenda_publication_statement_scope` FOREIGN KEY (`rights_scope_id`) REFERENCES `yenda_publication_rights_scope` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:statement-text';

CREATE TABLE `yenda_publication_provider_label` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rights_scope_id` BIGINT UNSIGNED NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` VARCHAR(4096) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_provider_label` (`rights_scope_id`, `language`),
  CONSTRAINT `FK_yenda_publication_provider_scope` FOREIGN KEY (`rights_scope_id`) REFERENCES `yenda_publication_rights_scope` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:provider-label';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:homepage';

CREATE TABLE `yenda_publication_homepage_label` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `homepage_id` BIGINT UNSIGNED NOT NULL,
  `language` VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value` VARCHAR(4096) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_homepage_label` (`homepage_id`, `language`),
  CONSTRAINT `FK_yenda_publication_homepage_label_parent` FOREIGN KEY (`homepage_id`) REFERENCES `yenda_publication_homepage` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:homepage-label';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:view-review';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:audit';

CREATE TABLE `yenda_publication_audit_entity` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `audit_id` BIGINT UNSIGNED NOT NULL,
  `entity_type` VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `entity_uuid` BINARY(16) NOT NULL,
  `reason_code` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UNIQ_yenda_publication_audit_entity` (`audit_id`, `entity_type`, `entity_uuid`),
  CONSTRAINT `FK_yenda_publication_audit_entity_event` FOREIGN KEY (`audit_id`) REFERENCES `yenda_publication_audit` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-drafts-v1:audit-entity';
