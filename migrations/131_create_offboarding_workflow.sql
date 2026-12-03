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
