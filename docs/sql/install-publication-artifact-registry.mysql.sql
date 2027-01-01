-- F3-T4d2 exact additive profile. Review and run only after a verified backup.
-- It never alters legacy or F3-T4d1 tables and contains no data mutation.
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='yenda-publication-artifacts-v1:integrity';
