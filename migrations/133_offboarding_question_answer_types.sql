-- Expand exit questionnaire answer types beyond text, yes/no, date and dropdown.
-- Apply after migration 132 on an existing database.

ALTER TABLE offboarding_questions
  MODIFY COLUMN response_type ENUM(
    'short_text','long_text','yes_no','date','dropdown',
    'single_choice','multiple_choice','rating','acknowledgement','number'
  ) NOT NULL DEFAULT 'long_text',
  ADD COLUMN IF NOT EXISTS options_json JSON NULL AFTER response_type;
