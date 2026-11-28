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

-- Configure the custom Shift Manager role for the first step only.
INSERT IGNORE INTO roles_permissions (role_id, permission, allow_deny)
SELECT id, 'leave:clear', 'allow'
FROM roles
WHERE LOWER(TRIM(name)) IN ('shift manager', 'shift managers');

DELETE rp FROM roles_permissions rp
JOIN roles r ON r.id = rp.role_id
WHERE LOWER(TRIM(r.name)) IN ('shift manager', 'shift managers')
  AND rp.permission = 'leave:approve';
