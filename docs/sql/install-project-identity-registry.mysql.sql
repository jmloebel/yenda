-- F3-T4b additive portable Project identity registry, profile v1.
-- Run only after a verified coordinated backup and schema-status review.
-- The normal deploy does not execute this file. It never modifies a legacy table.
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-project-identity-v1';
