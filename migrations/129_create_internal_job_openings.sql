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
