-- =====================================================================
-- CleanShift - demo database schema
-- Target: MySQL 8.0+ / MariaDB 10.4+ (InnoDB, utf8mb4)
--
-- DEMO ENVIRONMENT ONLY. Contains no real personal data and has no
-- connection to any production or company system.
-- =====================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS shift_tasks;
DROP TABLE IF EXISTS shifts;
DROP TABLE IF EXISTS absences;
DROP TABLE IF EXISTS site_skills;
DROP TABLE IF EXISTS user_skills;
DROP TABLE IF EXISTS sites;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS skills;

SET FOREIGN_KEY_CHECKS = 1;

-- ---------------------------------------------------------------------
-- Competences a cleaner can hold and a site can require
-- ---------------------------------------------------------------------
CREATE TABLE skills (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(40)  NOT NULL,
  name        VARCHAR(120) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_skills_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Staff. Two roles: supervisor (plans work) and cleaner (does work).
-- weekly_max_hours drives the "max hours exceeded" exception.
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  full_name         VARCHAR(120) NOT NULL,
  email             VARCHAR(160) NOT NULL,
  role              ENUM('supervisor','cleaner') NOT NULL DEFAULT 'cleaner',
  password_hash     VARCHAR(255) NOT NULL,
  phone             VARCHAR(40)      DEFAULT NULL,
  weekly_max_hours  DECIMAL(5,2) NOT NULL DEFAULT 38.00,
  home_city         VARCHAR(80)      DEFAULT NULL,
  is_active         TINYINT(1)   NOT NULL DEFAULT 1,
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role (role, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE user_skills (
  user_id   INT UNSIGNED NOT NULL,
  skill_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, skill_id),
  KEY idx_user_skills_skill (skill_id),
  CONSTRAINT fk_user_skills_user  FOREIGN KEY (user_id)  REFERENCES users(id)  ON DELETE CASCADE,
  CONSTRAINT fk_user_skills_skill FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Customer sites that get cleaned (fictional companies)
-- ---------------------------------------------------------------------
CREATE TABLE sites (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name             VARCHAR(140) NOT NULL,
  address          VARCHAR(200) NOT NULL,
  city             VARCHAR(80)  NOT NULL,
  -- travel_zone is a deliberately crude proxy for geography: two shifts
  -- in different zones need a bigger gap between them than two in the same zone.
  travel_zone      VARCHAR(40)  NOT NULL DEFAULT 'central',
  access_info      VARCHAR(255)     DEFAULT NULL,
  contact_name     VARCHAR(120)     DEFAULT NULL,
  contact_phone    VARCHAR(40)      DEFAULT NULL,
  is_active        TINYINT(1)   NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  KEY idx_sites_zone (travel_zone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE site_skills (
  site_id   INT UNSIGNED NOT NULL,
  skill_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (site_id, skill_id),
  KEY idx_site_skills_skill (skill_id),
  CONSTRAINT fk_site_skills_site  FOREIGN KEY (site_id)  REFERENCES sites(id)  ON DELETE CASCADE,
  CONSTRAINT fk_site_skills_skill FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Absences (sick leave, vacation, ...). Reporting one triggers the main
-- workflow: find the affected shifts and re-staff them.
-- ---------------------------------------------------------------------
CREATE TABLE absences (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  reason      ENUM('sick','vacation','training','other') NOT NULL DEFAULT 'sick',
  starts_at   DATETIME NOT NULL,
  ends_at     DATETIME NOT NULL,
  status      ENUM('active','cancelled') NOT NULL DEFAULT 'active',
  note        VARCHAR(255)     DEFAULT NULL,
  created_by  INT UNSIGNED     DEFAULT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_absences_user_window (user_id, status, starts_at, ends_at),
  CONSTRAINT fk_absences_user    FOREIGN KEY (user_id)    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_absences_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Shifts: one cleaning visit to one site in one time window.
--
--   version          -> optimistic locking, guards against two
--                       supervisors editing the same shift
--   needs_attention  -> set when the absence workflow leaves a shift
--                       unstaffed; drives the triage list
--   skill_override / -> supervisor knowingly accepted a soft rule
--   hours_override      violation; kept for the audit trail
-- ---------------------------------------------------------------------
CREATE TABLE shifts (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  site_id           INT UNSIGNED NOT NULL,
  assigned_user_id  INT UNSIGNED     DEFAULT NULL,
  starts_at         DATETIME     NOT NULL,
  ends_at           DATETIME     NOT NULL,
  status            ENUM('unassigned','assigned','in_progress','completed','missed','cancelled')
                    NOT NULL DEFAULT 'unassigned',
  instructions      VARCHAR(255)     DEFAULT NULL,
  needs_attention   TINYINT(1)   NOT NULL DEFAULT 0,
  skill_override    TINYINT(1)   NOT NULL DEFAULT 0,
  hours_override    TINYINT(1)   NOT NULL DEFAULT 0,
  checked_in_at     DATETIME         DEFAULT NULL,
  checked_out_at    DATETIME         DEFAULT NULL,
  completion_note   VARCHAR(500)     DEFAULT NULL,
  cancel_reason     VARCHAR(255)     DEFAULT NULL,
  version           INT UNSIGNED NOT NULL DEFAULT 1,
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_shifts_window (starts_at, ends_at),
  KEY idx_shifts_user_window (assigned_user_id, starts_at),
  KEY idx_shifts_site (site_id, starts_at),
  KEY idx_shifts_attention (needs_attention, starts_at),
  CONSTRAINT fk_shifts_site FOREIGN KEY (site_id)          REFERENCES sites(id) ON DELETE CASCADE,
  CONSTRAINT fk_shifts_user FOREIGN KEY (assigned_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- The checklist the cleaner ticks off on site
-- ---------------------------------------------------------------------
CREATE TABLE shift_tasks (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  shift_id    INT UNSIGNED NOT NULL,
  label       VARCHAR(160) NOT NULL,
  is_done     TINYINT(1)   NOT NULL DEFAULT 0,
  done_at     DATETIME         DEFAULT NULL,
  sort_order  INT          NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_shift_tasks_shift (shift_id, sort_order),
  CONSTRAINT fk_shift_tasks_shift FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Simulated outbox. The demo NEVER sends anything: messages a real
-- system would SMS or e-mail are only written here and shown in the UI.
-- ---------------------------------------------------------------------
CREATE TABLE notifications (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipient_user_id  INT UNSIGNED     DEFAULT NULL,
  recipient_label    VARCHAR(160) NOT NULL,
  channel            ENUM('sms','email','push') NOT NULL DEFAULT 'sms',
  subject            VARCHAR(160) NOT NULL,
  body               VARCHAR(1000) NOT NULL,
  shift_id           INT UNSIGNED     DEFAULT NULL,
  created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_notifications_created (created_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Append-only audit trail; every state change is recorded here
-- ---------------------------------------------------------------------
CREATE TABLE audit_log (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  entity_type    VARCHAR(40)  NOT NULL,
  entity_id      INT UNSIGNED     DEFAULT NULL,
  action         VARCHAR(60)  NOT NULL,
  actor_user_id  INT UNSIGNED     DEFAULT NULL,
  actor_label    VARCHAR(120)     DEFAULT NULL,
  summary        VARCHAR(400) NOT NULL,
  payload        TEXT             DEFAULT NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_entity (entity_type, entity_id),
  KEY idx_audit_created (created_at),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
