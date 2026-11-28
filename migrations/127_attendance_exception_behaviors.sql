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
