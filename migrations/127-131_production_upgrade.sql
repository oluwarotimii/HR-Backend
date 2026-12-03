-- Femtech production upgrade: migrations 127 through 131
-- Apply this file ONCE to an existing database where none of these migrations
-- (or partial versions of them) have already been applied.
-- Back up the database first. Do NOT run 000_all_migrations.sql on an existing DB.
-- This script intentionally does not assign leave permissions to any role.


-- ============================================================================
-- BEGIN 127_attendance_exception_behaviors.sql
-- ============================================================================
-- Make exception behavior explicit and preserve branch-calendar duty rules.
ALTER TABLE shift_exceptions
  MODIFY COLUMN exception_type VARCHAR(50) NOT NULL,
  ADD COLUMN IF NOT EXISTS destination_branch_id INT NULL;

ALTER TABLE shift_exception_types
  ADD COLUMN IF NOT EXISTS behavior VARCHAR(40) NOT NULL DEFAULT 'schedule_adjustment',
  ADD COLUMN IF NOT EXISTS allows_closed_day TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS requires_punches TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS requires_gps TINYINT(1) NOT NULL DEFAULT 1;

UPDATE shift_exception_types SET behavior = 'schedule_adjustment', allows_closed_day = 0 WHERE code IN ('late_start', 'early_release', 'special_schedule');
UPDATE shift_exception_types SET behavior = 'day_off', allows_closed_day = 0, requires_punches = 0, requires_gps = 0 WHERE code = 'day_off';
UPDATE shift_exception_types SET allows_closed_day = 1 WHERE code = 'holiday_work';

INSERT INTO shift_exception_types (name, code, description, icon, color, is_system, sort_order, behavior, allows_closed_day, requires_punches, requires_gps)
VALUES
  ('Site Work', 'site_work', 'Work at an approved site; capture clock-in GPS coordinates for later map review without enforcing the normal branch geofence.', 'MapPin', 'bg-teal-100 text-teal-700', TRUE, 9, 'site_work', 0, 1, 1),
  ('Business Travel', 'travel_excused', 'Approved business travel is excused duty; no attendance punches are required.', 'Plane', 'bg-sky-100 text-sky-700', TRUE, 10, 'excused', 0, 0, 0),
  ('Branch Posting', 'branch_posting', 'Temporary work at another branch. Keeps the home branch and permits duty on a normally closed day.', 'Building2', 'bg-violet-100 text-violet-700', TRUE, 11, 'branch_posting', 1, 1, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), behavior = VALUES(behavior), allows_closed_day = VALUES(allows_closed_day), requires_punches = VALUES(requires_punches), requires_gps = VALUES(requires_gps);

ALTER TABLE attendance
  MODIFY COLUMN status ENUM('present', 'absent', 'late', 'half_day', 'leave', 'holiday', 'holiday-working', 'weekend', 'off', 'excused', 'early_departure') DEFAULT 'absent',
  ADD COLUMN IF NOT EXISTS shift_exception_id INT NULL,
  ADD COLUMN IF NOT EXISTS worked_branch_id INT NULL;
-- END 127_attendance_exception_behaviors.sql


-- ============================================================================
-- BEGIN 128_leave_manager_clearance.sql
-- ============================================================================
-- Add the manager clearance stage before HR leave approval.
ALTER TABLE leave_requests
  MODIFY COLUMN status ENUM('submitted', 'cleared', 'approved', 'rejected', 'cancelled') DEFAULT 'submitted',
  ADD COLUMN IF NOT EXISTS cleared_by INT NULL,
  ADD COLUMN IF NOT EXISTS cleared_at DATETIME NULL;

-- Migration 127 may already exist on an installation with the older site-work GPS policy.
UPDATE shift_exception_types
SET description = 'Work at an approved site; capture clock-in GPS coordinates for later map review without enforcing the normal branch geofence.',
    requires_gps = 1
WHERE code = 'site_work';

-- Permission assignment remains an administrator-controlled role setting.
-- END 128_leave_manager_clearance.sql


-- ============================================================================
-- BEGIN 129_create_internal_job_openings.sql
-- ============================================================================
-- Separate the internal role being filled from its optional public job ad.
-- Existing job postings are preserved and backfilled as one opening each.

CREATE TABLE IF NOT EXISTS job_openings (
  id INT PRIMARY KEY AUTO_INCREMENT,
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL,
  department_id INT NULL,
  branch_id INT NULL,
  location VARCHAR(255) NULL,
  salary_range_min DECIMAL(10,2) NULL,
  salary_range_max DECIMAL(10,2) NULL,
  employment_type ENUM('full_time', 'part_time', 'contract', 'internship', 'temporary') DEFAULT 'full_time',
  experience_level ENUM('entry', 'mid', 'senior', 'executive') NULL,
  headcount SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  hiring_manager_id INT NULL,
  target_start_date DATE NULL,
  status ENUM('draft', 'pending_approval', 'open', 'on_hold', 'filled', 'cancelled', 'archived') NOT NULL DEFAULT 'draft',
  created_by INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_job_openings_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_job_openings_branch FOREIGN KEY (branch_id) REFERENCES branches(id),
  CONSTRAINT fk_job_openings_hiring_manager FOREIGN KEY (hiring_manager_id) REFERENCES users(id),
  CONSTRAINT fk_job_openings_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_job_openings_status (status),
  INDEX idx_job_openings_department (department_id),
  INDEX idx_job_openings_manager (hiring_manager_id),
  INDEX idx_job_openings_created_at (created_at)
);

ALTER TABLE job_postings
  ADD COLUMN job_opening_id INT NULL AFTER id;

INSERT INTO job_openings (
  id, title, description, department_id, location, salary_range_min,
  salary_range_max, employment_type, experience_level, target_start_date,
  status, created_by, created_at, updated_at
)
SELECT
  jp.id,
  jp.title,
  jp.description,
  jp.department_id,
  jp.location,
  jp.salary_range_min,
  jp.salary_range_max,
  jp.employment_type,
  jp.experience_level,
  jp.start_date,
  CASE
    WHEN jp.is_active = FALSE THEN 'archived'
    WHEN jp.status = 'draft' THEN 'draft'
    WHEN jp.status = 'filled' THEN 'filled'
    WHEN jp.status = 'closed' THEN 'on_hold'
    ELSE 'open'
  END,
  jp.posted_by,
  jp.created_at,
  jp.updated_at
FROM job_postings jp;

UPDATE job_postings SET job_opening_id = id;

ALTER TABLE job_postings
  MODIFY COLUMN job_opening_id INT NOT NULL,
  ADD INDEX idx_job_postings_opening (job_opening_id),
  ADD CONSTRAINT fk_job_postings_opening FOREIGN KEY (job_opening_id) REFERENCES job_openings(id);
-- END 129_create_internal_job_openings.sql


-- ============================================================================
-- BEGIN 130_recruitment_pipeline.sql
-- ============================================================================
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
-- END 130_recruitment_pipeline.sql


-- ============================================================================
-- BEGIN 131_create_offboarding_workflow.sql
-- ============================================================================
-- Resignation submissions and configurable offboarding questionnaire.
-- Permission keys are registered in the application but are not assigned to roles here.

CREATE TABLE IF NOT EXISTS resignation_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  staff_id INT NOT NULL,
  user_id INT NOT NULL,
  letter_text LONGTEXT NOT NULL,
  letter_file_path VARCHAR(500) NULL,
  letter_file_name VARCHAR(255) NULL,
  proposed_last_working_date DATE NOT NULL,
  reason_for_leaving TEXT NULL,
  status ENUM('submitted','under_review','approved','rejected','withdrawn','offboarding','completed') NOT NULL DEFAULT 'submitted',
  employee_submitted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by INT NULL,
  reviewed_at DATETIME NULL,
  hr_notes TEXT NULL,
  offboarding_submitted_at DATETIME NULL,
  completed_by INT NULL,
  completed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_resignation_staff FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE RESTRICT,
  CONSTRAINT fk_resignation_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_resignation_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_resignation_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_resignation_user_status (user_id, status),
  INDEX idx_resignation_status_date (status, employee_submitted_at),
  INDEX idx_resignation_last_workday (proposed_last_working_date)
);

CREATE TABLE IF NOT EXISTS offboarding_questions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  question_text VARCHAR(1000) NOT NULL,
  response_type ENUM('short_text','long_text','yes_no','date') NOT NULL DEFAULT 'long_text',
  is_required TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_by INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_offboarding_question_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_offboarding_question_active (is_active, sort_order)
);

CREATE TABLE IF NOT EXISTS offboarding_answers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  resignation_request_id INT NOT NULL,
  question_id INT NOT NULL,
  answer_text TEXT NULL,
  answered_by INT NOT NULL,
  answered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_offboarding_answer_request FOREIGN KEY (resignation_request_id) REFERENCES resignation_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_offboarding_answer_question FOREIGN KEY (question_id) REFERENCES offboarding_questions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_offboarding_answer_user FOREIGN KEY (answered_by) REFERENCES users(id) ON DELETE RESTRICT,
  UNIQUE KEY uq_offboarding_answer (resignation_request_id, question_id),
  INDEX idx_offboarding_answer_request (resignation_request_id)
);
-- END 131_create_offboarding_workflow.sql
