-- KifKif tables for MariaDB 10.5+ or MySQL 5.7+ (collation utf8mb4_unicode_ci).
-- Select the KifKif database before running this script.
-- UUID values are stored as CHAR(36); generate them in the backend.
--
-- Inscription directe : l'utilisateur renseigne nom, numéro et email,
-- le backend l'enregistre dans `users`, crée une ligne dans `sessions`
-- et renvoie le token. Aucun email n'est envoyé (pas de login_codes).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS users (
  id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  email         VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  display_name  VARCHAR(40) NOT NULL,
  phone         VARCHAR(20) NOT NULL,
  payment_means JSON NOT NULL DEFAULT (JSON_ARRAY('Espèces')),
  consent_at    DATETIME(3) NULL,
  deleted_at    DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  CONSTRAINT chk_users_email CHECK (email = LOWER(email) AND CHAR_LENGTH(email) BETWEEN 3 AND 254),
  CONSTRAINT chk_users_display_name CHECK (CHAR_LENGTH(TRIM(display_name)) BETWEEN 1 AND 40),
  CONSTRAINT chk_users_phone CHECK (phone REGEXP '^[0-9+() .-]{6,20}$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id      CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at   DATETIME(3) NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_sessions_user_id (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `groups` (
  id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name        VARCHAR(60) NOT NULL,
  invite_code CHAR(6) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  round_cash  BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_groups_invite_code (invite_code),
  CONSTRAINT chk_groups_name CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 60),
  CONSTRAINT chk_groups_invite_code CHECK (invite_code REGEXP '^[A-HJ-NP-Z2-9]{6}$'),
  CONSTRAINT fk_groups_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS group_members (
  group_id  CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id   CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (group_id, user_id),
  KEY idx_group_members_user_id (user_id),
  CONSTRAINT fk_group_members_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_group_members_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expenses (
  id                CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  group_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payer_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  title             VARCHAR(80) NOT NULL,
  category          ENUM('elec','gaz','menage','internet','courses','loyer','autre') NOT NULL,
  amount_cents      INT NOT NULL,
  receipt_path      VARCHAR(500) NULL,
  receipt_purged_at DATETIME(3) NULL,
  status            ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reject_reason     VARCHAR(200) NULL,
  rejected_by       CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_expenses_group_created (group_id, created_at DESC),
  CONSTRAINT chk_expenses_title CHECK (CHAR_LENGTH(TRIM(title)) BETWEEN 1 AND 80),
  CONSTRAINT chk_expenses_amount CHECK (amount_cents > 0 AND amount_cents <= 10000000),
  CONSTRAINT fk_expenses_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_expenses_payer FOREIGN KEY (payer_id) REFERENCES users (id),
  CONSTRAINT fk_expenses_rejected_by FOREIGN KEY (rejected_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expense_shares (
  expense_id   CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id      CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  weight       INT NOT NULL,
  share_cents  INT NOT NULL,
  response     ENUM('accepted','rejected') NULL,
  responded_at DATETIME(3) NULL,
  PRIMARY KEY (expense_id, user_id),
  KEY idx_expense_shares_user_id (user_id),
  CONSTRAINT chk_expense_shares_weight CHECK (weight > 0),
  CONSTRAINT chk_expense_shares_amount CHECK (share_cents >= 0),
  CONSTRAINT fk_expense_shares_expense FOREIGN KEY (expense_id) REFERENCES expenses (id) ON DELETE CASCADE,
  CONSTRAINT fk_expense_shares_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id           CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  group_id     CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  from_id      CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  to_id        CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_cents INT NOT NULL,
  means        VARCHAR(30) NOT NULL,
  status       ENUM('pending','confirmed','disputed') NOT NULL DEFAULT 'pending',
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  responded_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_payments_group_created (group_id, created_at DESC),
  CONSTRAINT chk_payments_amount CHECK (amount_cents > 0 AND amount_cents <= 10000000),
  CONSTRAINT chk_payments_means CHECK (CHAR_LENGTH(means) <= 30),
  CONSTRAINT chk_payments_distinct_users CHECK (from_id <> to_id),
  CONSTRAINT fk_payments_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_payments_from FOREIGN KEY (from_id) REFERENCES users (id),
  CONSTRAINT fk_payments_to FOREIGN KEY (to_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS events (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  group_id   CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  name       VARCHAR(40) NOT NULL,
  props      JSON NOT NULL DEFAULT (JSON_OBJECT()),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_events_created_at (created_at),
  CONSTRAINT chk_events_name CHECK (CHAR_LENGTH(name) <= 40)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rate_limits (
  limit_key    VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  window_start DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  hits         INT NOT NULL DEFAULT 0,
  PRIMARY KEY (limit_key),
  CONSTRAINT chk_rate_limits_hits CHECK (hits >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;