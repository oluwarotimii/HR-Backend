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
