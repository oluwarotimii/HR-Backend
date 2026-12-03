-- Add configurable select options to exit questionnaire questions.
-- Apply once to databases that already have migration 131 installed.

ALTER TABLE offboarding_questions
  MODIFY COLUMN response_type ENUM('short_text','long_text','yes_no','date','dropdown') NOT NULL DEFAULT 'long_text',
  ADD COLUMN IF NOT EXISTS options_json JSON NULL AFTER response_type;
