CREATE TABLE IF NOT EXISTS customer_followup (
  owner_id VARCHAR(64) NOT NULL,
  team_id VARCHAR(64) NOT NULL,
  candidate_id VARCHAR(120) NOT NULL,
  stage ENUM('negotiating','unsuitable','regular'),
  grade ENUM('S','A','B','C'),
  manual_sent_at DATETIME(3),
  revision INT UNSIGNED NOT NULL,
  PRIMARY KEY (owner_id,team_id,candidate_id),
  CHECK (grade IS NULL OR stage='regular')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
;
CREATE TABLE IF NOT EXISTS dsh_followup_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  team_id VARCHAR(64) NOT NULL,
  record_id VARCHAR(120) NOT NULL,
  actor_id VARCHAR(64) NOT NULL,
  kind ENUM('note','manual','stage') NOT NULL,
  content VARCHAR(2000) NOT NULL,
  next_at DATETIME(3),
  created_at DATETIME(3) NOT NULL,
  INDEX by_record(team_id,record_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
;
CREATE TABLE IF NOT EXISTS dsh_first_letter_settings (
  team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
  automatic BOOLEAN NOT NULL DEFAULT FALSE,
  skill_mode ENUM('default','imported') NOT NULL DEFAULT 'default',
  skill_name VARCHAR(160) NOT NULL DEFAULT '', skill_text TEXT NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id,owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
;
CREATE TABLE IF NOT EXISTS dsh_first_letters (
  id CHAR(36) PRIMARY KEY, team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
  candidate_id VARCHAR(120) NOT NULL, customer_id VARCHAR(120), recipient VARCHAR(254) NOT NULL,
  status ENUM('writing','draft','queued','sending','sent','write_failed','send_failed','uncertain') NOT NULL,
  skill_name VARCHAR(160) NOT NULL, subject VARCHAR(160) NOT NULL DEFAULT '', body TEXT NOT NULL,
  detail VARCHAR(500) NOT NULL DEFAULT '', sent_at DATETIME(3), attempted_at DATETIME(3), revision INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY by_candidate(team_id,candidate_id), UNIQUE KEY by_customer(team_id,customer_id),
  INDEX queue(team_id,owner_id,status,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
;
CREATE TABLE IF NOT EXISTS dsh_sending_policies (
  team_id VARCHAR(64) NOT NULL, owner_id VARCHAR(64) NOT NULL,
  policy JSON NOT NULL, zones JSON NOT NULL, revision INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY(team_id,owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
;
CREATE TABLE IF NOT EXISTS dsh_mail_followups (
  id CHAR(36) PRIMARY KEY, parent_id CHAR(36) NOT NULL, trigger_key CHAR(64) NOT NULL,
  kind ENUM('reply','silent') NOT NULL, round_no INT UNSIGNED NOT NULL,
  status ENUM('writing','queued','sending','sent','write_failed','send_failed','uncertain','cancelled') NOT NULL,
  subject VARCHAR(160) NOT NULL DEFAULT '', body TEXT NOT NULL, skill_name VARCHAR(160) NOT NULL DEFAULT '',
  detail VARCHAR(500) NOT NULL DEFAULT '', sent_at DATETIME(3), attempted_at DATETIME(3), revision INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY once_per_trigger(parent_id,kind,trigger_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
;
CREATE TABLE IF NOT EXISTS dsh_first_letter_rewrites (
  letter_id CHAR(36) PRIMARY KEY,
  skill_mode ENUM('default','imported') NOT NULL,
  skill_name VARCHAR(160) NOT NULL,
  skill_text TEXT NOT NULL,
  FOREIGN KEY(letter_id) REFERENCES dsh_first_letters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
