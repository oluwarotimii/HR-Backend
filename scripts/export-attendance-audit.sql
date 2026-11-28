-- Read-only attendance and duty-day audit export for the last three months.
--
-- phpMyAdmin steps:
--   1. Select the live database, open the SQL tab, paste/run this whole file.
--   2. Use Export below the results and choose JSON to download one file.
--   3. Upload that JSON file here.
--
-- This returns ONE result set. Each row has a `section` and a JSON `record`.
-- The live database is not modified. GPS coordinates/addresses and personal
-- reasons/notes for leave or exceptions are omitted.

SELECT 'date_range' AS section,
       CAST(JSON_OBJECT(
         'start_date', DATE_SUB(CURDATE(), INTERVAL 3 MONTH),
         'end_date', CURDATE()
       ) AS CHAR CHARACTER SET utf8mb4) AS record

UNION ALL

SELECT 'attendance' AS section,
       CAST(JSON_OBJECT(
         'id', a.id,
         'user_id', a.user_id,
         'full_name', u.full_name,
         'employee_id', s.employee_id,
         'current_branch_id', s.branch_id,
         'current_branch_name', b.name,
         'current_branch_code', b.code,
         'current_staff_status', s.status,
         'date', a.date,
         'status', a.status,
         'check_in_time', a.check_in_time,
         'check_out_time', a.check_out_time,
         'location_verified', a.location_verified,
         'notes', a.notes,
         'scheduled_start_time', a.scheduled_start_time,
         'scheduled_end_time', a.scheduled_end_time,
         'scheduled_break_duration_minutes', a.scheduled_break_duration_minutes,
         'is_late', a.is_late,
         'is_early_departure', a.is_early_departure,
         'actual_working_hours', a.actual_working_hours,
         'is_locked', a.is_locked,
         'locked_at', a.locked_at,
         'locked_by', a.locked_by,
         'lock_reason', a.lock_reason,
         'created_at', a.created_at,
         'updated_at', a.updated_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM attendance a
LEFT JOIN users u ON u.id = a.user_id
LEFT JOIN staff s ON s.user_id = a.user_id
LEFT JOIN branches b ON b.id = s.branch_id
WHERE a.date BETWEEN DATE_SUB(CURDATE(), INTERVAL 3 MONTH) AND CURDATE()

UNION ALL

SELECT 'staff' AS section,
       CAST(JSON_OBJECT(
         'user_id', s.user_id,
         'employee_id', s.employee_id,
         'full_name', u.full_name,
         'branch_id', s.branch_id,
         'branch_name', b.name,
         'branch_code', b.code,
         'staff_status', s.status,
         'user_status', u.status
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM staff s
LEFT JOIN users u ON u.id = s.user_id
LEFT JOIN branches b ON b.id = s.branch_id

UNION ALL

SELECT 'branch' AS section,
       CAST(JSON_OBJECT(
         'branch_id', id,
         'name', name,
         'code', code,
         'status', status,
         'auto_mark_absent_enabled', auto_mark_absent_enabled,
         'auto_mark_absent_time', auto_mark_absent_time,
         'auto_mark_absent_timezone', auto_mark_absent_timezone,
         'attendance_lock_date', attendance_lock_date
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM branches

UNION ALL

SELECT 'branch_working_day' AS section,
       CAST(JSON_OBJECT(
         'branch_id', branch_id,
         'day_of_week', day_of_week,
         'is_working_day', is_working_day,
         'start_time', start_time,
         'end_time', end_time,
         'break_duration_minutes', break_duration_minutes,
         'updated_at', updated_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM branch_working_days

UNION ALL

SELECT 'shift_exception' AS section,
       CAST(JSON_OBJECT(
         'id', id,
         'user_id', user_id,
         'shift_assignment_id', shift_assignment_id,
         'exception_date', exception_date,
         'exception_type', exception_type,
         'original_start_time', original_start_time,
         'original_end_time', original_end_time,
         'new_start_time', new_start_time,
         'new_end_time', new_end_time,
         'new_break_duration_minutes', new_break_duration_minutes,
         'status', status,
         'approved_by', approved_by,
         'approved_at', approved_at,
         'created_by', created_by,
         'created_at', created_at,
         'updated_at', updated_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM shift_exceptions
WHERE exception_date BETWEEN DATE_SUB(CURDATE(), INTERVAL 3 MONTH) AND CURDATE()

UNION ALL

SELECT 'holiday' AS section,
       CAST(JSON_OBJECT(
         'id', id,
         'holiday_name', holiday_name,
         'date', date,
         'branch_id', branch_id,
         'is_mandatory', is_mandatory,
         'created_at', created_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM holidays
WHERE date BETWEEN DATE_SUB(CURDATE(), INTERVAL 3 MONTH) AND CURDATE()

UNION ALL

SELECT 'leave_history' AS section,
       CAST(JSON_OBJECT(
         'id', id,
         'user_id', user_id,
         'leave_type_id', leave_type_id,
         'start_date', start_date,
         'end_date', end_date,
         'days_taken', days_taken,
         'status', status,
         'approved_at', approved_at,
         'created_at', created_at,
         'updated_at', updated_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM leave_history
WHERE start_date <= CURDATE()
  AND end_date >= DATE_SUB(CURDATE(), INTERVAL 3 MONTH)

UNION ALL

SELECT 'leave_request' AS section,
       CAST(JSON_OBJECT(
         'id', id,
         'user_id', user_id,
         'leave_type_id', leave_type_id,
         'start_date', start_date,
         'end_date', end_date,
         'days_requested', days_requested,
         'status', status,
         'reviewed_by', reviewed_by,
         'reviewed_at', reviewed_at,
         'cancelled_by', cancelled_by,
         'cancelled_at', cancelled_at,
         'created_at', created_at,
         'updated_at', updated_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM leave_requests
WHERE start_date <= CURDATE()
  AND end_date >= DATE_SUB(CURDATE(), INTERVAL 3 MONTH)

UNION ALL

SELECT 'audit_log' AS section,
       CAST(JSON_OBJECT(
         'id', id,
         'user_id', user_id,
         'action', action,
         'entity_type', entity_type,
         'entity_id', entity_id,
         'before_data', JSON_OBJECT(
           'branch_id', JSON_EXTRACT(before_data, '$.branch_id'),
           'status', JSON_EXTRACT(before_data, '$.status'),
           'day_of_week', JSON_EXTRACT(before_data, '$.day_of_week'),
           'is_working_day', JSON_EXTRACT(before_data, '$.is_working_day'),
           'exception_date', JSON_EXTRACT(before_data, '$.exception_date'),
           'exception_type', JSON_EXTRACT(before_data, '$.exception_type'),
           'new_start_time', JSON_EXTRACT(before_data, '$.new_start_time'),
           'new_end_time', JSON_EXTRACT(before_data, '$.new_end_time'),
           'date', JSON_EXTRACT(before_data, '$.date')
         ),
         'after_data', JSON_OBJECT(
           'branch_id', JSON_EXTRACT(after_data, '$.branch_id'),
           'status', JSON_EXTRACT(after_data, '$.status'),
           'day_of_week', JSON_EXTRACT(after_data, '$.day_of_week'),
           'is_working_day', JSON_EXTRACT(after_data, '$.is_working_day'),
           'exception_date', JSON_EXTRACT(after_data, '$.exception_date'),
           'exception_type', JSON_EXTRACT(after_data, '$.exception_type'),
           'new_start_time', JSON_EXTRACT(after_data, '$.new_start_time'),
           'new_end_time', JSON_EXTRACT(after_data, '$.new_end_time'),
           'date', JSON_EXTRACT(after_data, '$.date')
         ),
         'created_at', created_at
       ) AS CHAR CHARACTER SET utf8mb4) AS record
FROM audit_logs
WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 3 MONTH)
  AND created_at < DATE_ADD(CURDATE(), INTERVAL 1 DAY)
  AND entity_type IN ('attendance', 'staff', 'branch', 'branch_working_day', 'shift_exception')

ORDER BY section;
