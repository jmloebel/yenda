-- Yenda adaptive password storage (additive, MySQL/MariaDB)
--
-- Review and execute this file manually as a database administrator only after
-- a verified backup. The normal setup, deploy, preflight and application boot
-- paths never execute it. It does not alter or rewrite any legacy table or row.

CREATE TABLE `yenda_user_credential` (
  `user_id` bigint(20) NOT NULL,
  `adaptive_hash` varchar(255) NOT NULL,
  `rollback_secret` text NOT NULL,
  `legacy_retired` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` bigint(20) NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `FK_yenda_user_credential_user_id`
    FOREIGN KEY (`user_id`) REFERENCES `yluser` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
