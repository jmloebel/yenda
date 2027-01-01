-- F3-T4d1 private Publication Revision registry (profile v1).
-- Run only through the backup-gated operator procedure.
-- Additive registry/fingerprint evidence only: no artifact tree and no media CAS.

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:revision';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:media-fingerprint';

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-revisions-v1:audit';
