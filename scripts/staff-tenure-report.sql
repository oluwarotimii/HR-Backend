-- Staff directory / tenure report
-- Purpose: pull every live (non-soft-deleted) staff member with their joined
-- date and how long they have been with the company, in years + months.
--
-- Usage:
--   mysql -u <user> -p <database> < scripts/staff-tenure-report.sql
--
-- Notes:
--   * "Live" = staff.deleted_at IS NULL AND users.deleted_at IS NULL.
--   * Tenure is measured in whole months from joining_date to today
--     (CURDATE()), then split into years + remaining months.
--   * No status filter is applied, so active/inactive/on_leave/terminated
--     staff are all included. Uncomment the status line below if needed.

-- ============================================================================
-- 1. Detailed staff list (longest-serving first)
-- ============================================================================
SELECT
  s.employee_id                                  AS `Employee ID`,
  u.full_name                                    AS `Full Name`,
  u.email                                        AS `Email`,
  s.joining_date                                 AS `Joining Date`,
  CASE WHEN s.joining_date IS NULL THEN NULL
       ELSE FLOOR(t.total_months / 12) END       AS `Tenure Years`,
  CASE WHEN s.joining_date IS NULL THEN NULL
       ELSE t.total_months % 12 END              AS `Tenure Months`,
  CASE WHEN s.joining_date IS NULL THEN 'Not set'
       ELSE CONCAT(
         FLOOR(t.total_months / 12), ' year',
         IF(FLOOR(t.total_months / 12) = 1, '', 's'), ' ',
         t.total_months % 12, ' month',
         IF(t.total_months % 12 = 1, '', 's')
       )
  END                                            AS `Tenure`,
  t.total_months                                 AS `Total Months`,
  s.status                                       AS `Staff Status`,
  u.status                                       AS `User Status`,
  s.designation                                  AS `Designation`,
  s.department                                   AS `Department`,
  b.name                                         AS `Branch`,
  s.employment_type                              AS `Employment Type`,
  s.work_mode                                    AS `Work Mode`,
  COALESCE(NULLIF(s.phone_number, ''), u.phone)  AS `Phone`
FROM staff s
JOIN users u        ON u.id = s.user_id
LEFT JOIN branches b ON b.id = s.branch_id
LEFT JOIN (
  SELECT
    id,
    CASE WHEN joining_date IS NULL THEN NULL
         ELSE GREATEST(TIMESTAMPDIFF(MONTH, joining_date, CURDATE()), 0)
    END AS total_months
  FROM staff
) t ON t.id = s.id
WHERE s.deleted_at IS NULL
  AND u.deleted_at IS NULL
  -- AND s.status = 'active'                         -- optional: active only
  -- AND s.branch_id = 1                             -- optional: one branch
  -- AND s.department = 'Engineering'                -- optional: one department
  -- AND (u.full_name LIKE '%name%' OR u.email LIKE '%name%')  -- optional
ORDER BY s.joining_date IS NULL, s.joining_date ASC, u.full_name ASC;

-- ============================================================================
-- 2. Cumulative summary across all live staff
-- ============================================================================
SELECT
  COUNT(*)                                       AS `Total Staff`,
  SUM(s.status = 'active')                       AS `Active`,
  SUM(s.status = 'inactive')                     AS `Inactive`,
  SUM(s.status = 'on_leave')                     AS `On Leave`,
  SUM(s.status = 'terminated')                   AS `Terminated`,
  SUM(t.total_months IS NULL)                    AS `Missing Joining Date`,
  ROUND(AVG(t.total_months), 1)                  AS `Avg Tenure Months`,
  SUM(t.total_months)                            AS `Combined Tenure Months`,
  FLOOR(SUM(t.total_months) / 12)                AS `Combined Tenure Years`,
  SUM(t.total_months) % 12                       AS `Combined Tenure Remaining Months`
FROM staff s
JOIN users u        ON u.id = s.user_id
LEFT JOIN (
  SELECT
    id,
    CASE WHEN joining_date IS NULL THEN NULL
         ELSE GREATEST(TIMESTAMPDIFF(MONTH, joining_date, CURDATE()), 0)
    END AS total_months
  FROM staff
) t ON t.id = s.id
WHERE s.deleted_at IS NULL
  AND u.deleted_at IS NULL;

-- ============================================================================
-- 3. Optional: same summary broken down by department
-- ============================================================================
SELECT
  COALESCE(s.department, 'Unassigned')           AS `Department`,
  COUNT(*)                                       AS `Total Staff`,
  SUM(s.status = 'active')                       AS `Active`,
  ROUND(AVG(t.total_months), 1)                  AS `Avg Tenure Months`,
  FLOOR(SUM(t.total_months) / 12)                AS `Combined Tenure Years`,
  SUM(t.total_months) % 12                       AS `Combined Tenure Remaining Months`
FROM staff s
JOIN users u        ON u.id = s.user_id
LEFT JOIN (
  SELECT
    id,
    CASE WHEN joining_date IS NULL THEN NULL
         ELSE GREATEST(TIMESTAMPDIFF(MONTH, joining_date, CURDATE()), 0)
    END AS total_months
  FROM staff
) t ON t.id = s.id
WHERE s.deleted_at IS NULL
  AND u.deleted_at IS NULL
GROUP BY COALESCE(s.department, 'Unassigned')
ORDER BY `Total Staff` DESC, `Department` ASC;
