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
