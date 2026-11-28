-- Structured recruitment pipeline, private interview notes and communication audit.
ALTER TABLE job_postings
  ADD COLUMN show_salary_range BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE job_applications
  MODIFY COLUMN job_posting_id INT NULL,
  ADD COLUMN job_opening_id INT NULL AFTER job_posting_id,
  ADD COLUMN current_stage_id INT NULL,
  ADD COLUMN decision ENUM('pending','passed','rejected','on_hold','hired','withdrawn') NOT NULL DEFAULT 'pending',
  ADD COLUMN source ENUM('public_posting','referral','sourced','direct') NOT NULL DEFAULT 'public_posting',
  ADD COLUMN applicant_location VARCHAR(255) NULL,
  ADD COLUMN experience_summary TEXT NULL,
  ADD COLUMN education_summary TEXT NULL,
  ADD COLUMN profile_links JSON NULL,
  ADD COLUMN privacy_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN privacy_consent_at DATETIME NULL,
  ADD COLUMN next_action_at DATETIME NULL,
  ADD COLUMN assigned_to INT NULL,
  ADD COLUMN hired_user_id INT NULL,
  ADD INDEX idx_job_applications_opening (job_opening_id),
  ADD INDEX idx_job_applications_stage (current_stage_id),
  ADD INDEX idx_job_applications_decision (decision),
  ADD INDEX idx_job_applications_assigned (assigned_to),
  ADD CONSTRAINT fk_job_applications_opening FOREIGN KEY (job_opening_id) REFERENCES job_openings(id),
  ADD CONSTRAINT fk_job_applications_assigned FOREIGN KEY (assigned_to) REFERENCES users(id),
  ADD CONSTRAINT fk_job_applications_hired_user FOREIGN KEY (hired_user_id) REFERENCES users(id);

UPDATE job_applications ja
JOIN job_postings jp ON jp.id = ja.job_posting_id
SET ja.job_opening_id = jp.job_opening_id,
    ja.decision = CASE
      WHEN ja.application_status = 'rejected' THEN 'rejected'
      WHEN ja.application_status = 'withdrawn' THEN 'withdrawn'
      ELSE 'pending'
    END;

CREATE TABLE IF NOT EXISTS recruitment_stages (
  id INT PRIMARY KEY AUTO_INCREMENT,
  job_opening_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  stage_type ENUM('review','interview','assessment','reference','offer','custom') NOT NULL DEFAULT 'custom',
  sort_order SMALLINT UNSIGNED NOT NULL,
  expected_days SMALLINT UNSIGNED NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recruitment_stages_opening FOREIGN KEY (job_opening_id) REFERENCES job_openings(id) ON DELETE CASCADE,
  CONSTRAINT fk_recruitment_stages_creator FOREIGN KEY (created_by) REFERENCES users(id),
  UNIQUE KEY uq_recruitment_stage_order (job_opening_id, sort_order),
  INDEX idx_recruitment_stages_opening (job_opening_id, is_active, sort_order)
);

CREATE TABLE IF NOT EXISTS recruitment_stage_history (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  job_application_id INT NOT NULL,
  from_stage_id INT NULL,
  to_stage_id INT NULL,
  decision ENUM('pending','passed','rejected','on_hold','hired','withdrawn') NOT NULL,
  explanation TEXT NULL,
  changed_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recruitment_history_application FOREIGN KEY (job_application_id) REFERENCES job_applications(id) ON DELETE CASCADE,
  CONSTRAINT fk_recruitment_history_from FOREIGN KEY (from_stage_id) REFERENCES recruitment_stages(id) ON DELETE SET NULL,
  CONSTRAINT fk_recruitment_history_to FOREIGN KEY (to_stage_id) REFERENCES recruitment_stages(id) ON DELETE SET NULL,
  CONSTRAINT fk_recruitment_history_user FOREIGN KEY (changed_by) REFERENCES users(id),
  INDEX idx_recruitment_history_application (job_application_id, created_at)
);

CREATE TABLE IF NOT EXISTS recruitment_interview_notes (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  job_application_id INT NOT NULL,
  stage_id INT NULL,
  interview_at DATETIME NULL,
  interview_type VARCHAR(80) NULL,
  note TEXT NOT NULL,
  recommendation ENUM('strong_yes','yes','undecided','no','strong_no') NULL,
  rating TINYINT UNSIGNED NULL,
  created_by INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recruitment_notes_application FOREIGN KEY (job_application_id) REFERENCES job_applications(id) ON DELETE CASCADE,
  CONSTRAINT fk_recruitment_notes_stage FOREIGN KEY (stage_id) REFERENCES recruitment_stages(id) ON DELETE SET NULL,
  CONSTRAINT fk_recruitment_notes_user FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_recruitment_notes_application (job_application_id, created_at)
);

CREATE TABLE IF NOT EXISTS recruitment_communications (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  job_application_id INT NOT NULL,
  recipient_email VARCHAR(255) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  body MEDIUMTEXT NOT NULL,
  sent_by INT NOT NULL,
  delivery_status ENUM('sent','failed') NOT NULL,
  provider_message_id VARCHAR(255) NULL,
  error_message VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recruitment_comms_application FOREIGN KEY (job_application_id) REFERENCES job_applications(id) ON DELETE CASCADE,
  CONSTRAINT fk_recruitment_comms_user FOREIGN KEY (sent_by) REFERENCES users(id),
  INDEX idx_recruitment_comms_application (job_application_id, created_at)
);

INSERT INTO recruitment_stages (job_opening_id, name, stage_type, sort_order, created_by)
SELECT jo.id, defaults.name, defaults.stage_type, defaults.sort_order, jo.created_by
FROM job_openings jo
JOIN (
  SELECT 'Application review' AS name, 'review' AS stage_type, 1 AS sort_order
  UNION ALL SELECT 'Interview', 'interview', 2
  UNION ALL SELECT 'Assessment', 'assessment', 3
  UNION ALL SELECT 'Reference checks', 'reference', 4
  UNION ALL SELECT 'Offer', 'offer', 5
) defaults
WHERE NOT EXISTS (SELECT 1 FROM recruitment_stages rs WHERE rs.job_opening_id = jo.id);

UPDATE job_applications ja
JOIN recruitment_stages rs ON rs.job_opening_id = ja.job_opening_id
  AND rs.sort_order = CASE
    WHEN ja.application_status IN ('shortlisted','interviewed') THEN 2
    WHEN ja.application_status = 'offered' THEN 5
    ELSE 1
  END
SET ja.current_stage_id = rs.id
WHERE ja.current_stage_id IS NULL;

INSERT INTO recruitment_stage_history (
  job_application_id, from_stage_id, to_stage_id, decision, explanation, changed_by, created_at
)
SELECT ja.id, NULL, ja.current_stage_id, ja.decision,
       'Imported from the existing application record', COALESCE(ja.reviewed_by,ja.hired_by),
       COALESCE(ja.reviewed_at,ja.applied_at)
FROM job_applications ja
WHERE NOT EXISTS (
  SELECT 1 FROM recruitment_stage_history h WHERE h.job_application_id = ja.id
);

ALTER TABLE job_applications
  ADD CONSTRAINT fk_job_applications_current_stage FOREIGN KEY (current_stage_id) REFERENCES recruitment_stages(id) ON DELETE SET NULL;
