CREATE TABLE IF NOT EXISTS customer_followup (
  owner_id VARCHAR(64) NOT NULL,
  team_id VARCHAR(64) NOT NULL,
  candidate_id VARCHAR(120) NOT NULL,
  stage ENUM('negotiating','unsuitable','regular'),
  grade ENUM('S','A','B','C'),
  recipient_email VARCHAR(254),
  manual_sent_at DATETIME(3),
  revision INT UNSIGNED NOT NULL,
  PRIMARY KEY (owner_id,team_id,candidate_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
;
CREATE TABLE IF NOT EXISTS dsh_followup_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  team_id VARCHAR(64) NOT NULL,
  record_id VARCHAR(120) NOT NULL,
  actor_id VARCHAR(64) NOT NULL,
  kind ENUM('note','manual','stage','recipient','grade') NOT NULL,
  content VARCHAR(2000) NOT NULL,
  next_at DATETIME(3),
  created_at DATETIME(3) NOT NULL,
  INDEX by_record(team_id,record_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
;
CREATE TABLE IF NOT EXISTS dsh_email_verification (
  team_id VARCHAR(64) NOT NULL,
  email VARCHAR(254) NOT NULL,
  status ENUM('queued','submitting','checking','valid','invalid','unknown','error') NOT NULL,
  request_id VARCHAR(128),
  next_at DATETIME(3),
  started_at DATETIME(3),
  checked_at DATETIME(3),
  note VARCHAR(160) NOT NULL DEFAULT '',
  PRIMARY KEY (team_id,email),
  INDEX verification_due (team_id,status,next_at),
  INDEX verification_request (team_id,request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
;
CREATE TABLE IF NOT EXISTS dsh_geeksend_opens (
  team_id VARCHAR(64) NOT NULL,
  owner_id VARCHAR(64) NOT NULL,
  message_id VARCHAR(255) NOT NULL,
  opened_at DATETIME(3) NOT NULL,
  PRIMARY KEY (team_id,owner_id,message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
