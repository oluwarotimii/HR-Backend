import { Router, Request, Response } from 'express';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import AttendanceModel from '../models/attendance.model';
import AuditLogModel from '../models/audit-log.model';
import HolidayModel from '../models/holiday.model';
import { ShiftSchedulingService } from '../services/shift-scheduling.service';
import AttendanceProcessorWorker from '../workers/attendance-processor.worker';
import attendanceProcessRoutes from './attendance-process.route';
import attendanceSettingsRoutes from './attendance-settings.route';
import attendanceCheckRoutes from './attendance-check.route';
import branchTimeMappingRoutes from './branch-time-mapping.route';
import attendanceLeaderboardRoutes from './attendance-leaderboard.route';
import attendanceCreateRoutes from './attendance-create.route';
import { pool } from '../config/database';

const router = Router();

// GET /api/attendance/history/user/:userId - Get attendance history for a specific user
router.get('/history/user/:userId', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const userIdParam = req.params.userId;
    const userIdStr = Array.isArray(userIdParam) ? userIdParam[0] : userIdParam;
    const userId = parseInt(userIdStr as string);
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;

    if (isNaN(userId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID'
      });
    }

    // Check if user can access this user's attendance
    if (currentUserId !== userId && currentUserRole !== 1 && currentUserRole !== 3) { // Not the same user and not admin/HR
      return res.status(403).json({
        success: false,
        message: 'Cannot access other users\' attendance records'
      });
    }

    const attendanceRecords = await AttendanceModel.findByUserId(userId);

    return res.json({
      success: true,
      message: 'Attendance history retrieved successfully',
      data: { attendance: attendanceRecords }
    });
  } catch (error) {
    console.error('Get attendance history error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance - Get attendance records
router.get('/', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { userId, date, startDate, endDate, status } = req.query;
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;

    // Regular users can only view their own attendance
    // Admins and managers can view others' attendance
    let targetUserId = currentUserId;
    if (currentUserRole === 1 || currentUserRole === 3) { // Assuming admin/HR roles
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      targetUserId = userId ? parseInt(userIdStr as string) : currentUserId;
    } else if (userId) {
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      if (parseInt(userIdStr as string) !== currentUserId) {
        return res.status(403).json({
          success: false,
          message: 'Cannot view other users\' attendance records'
        });
      }
    }

    let attendanceRecords: any[];

    if (date) {
      // Get attendance for specific date
      const singleAttendance = await AttendanceModel.findByUserIdAndDate(targetUserId!, new Date(date as string));
      attendanceRecords = singleAttendance ? [singleAttendance] : [];
    } else if (startDate && endDate) {
      // Get attendance for date range
      attendanceRecords = await AttendanceModel.findByDateRange(targetUserId!, new Date(startDate as string), new Date(endDate as string));
    } else {
      // Get all attendance for user
      attendanceRecords = await AttendanceModel.findByUserId(targetUserId!);
    }

    // Filter by status if provided
    if (status) {
      attendanceRecords = attendanceRecords.filter(record => record.status === status);
    }

    return res.json({
      success: true,
      message: 'Attendance records retrieved successfully',
      data: { attendance: attendanceRecords }
    });
  } catch (error) {
    console.error('Get attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/my - Get current user's attendance records (self-access without specific permission)
router.get('/my', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const { date, startDate, endDate, status } = req.query;
    const currentUserId = req.currentUser?.id;

    let attendanceRecords: any[];

    if (date) {
      // Get attendance for specific date
      const singleAttendance = await AttendanceModel.findByUserIdAndDate(currentUserId!, new Date(date as string));
      attendanceRecords = singleAttendance ? [singleAttendance] : [];
    } else if (startDate && endDate) {
      // Get attendance for date range
      attendanceRecords = await AttendanceModel.findByDateRange(currentUserId!, new Date(startDate as string), new Date(endDate as string));
    } else {
      // Get all attendance for user
      attendanceRecords = await AttendanceModel.findByUserId(currentUserId!);
    }

    // Filter by status if provided
    if (status) {
      attendanceRecords = attendanceRecords.filter(record => record.status === status);
    }

    return res.json({
      success: true,
      message: 'Your attendance records retrieved successfully',
      data: { attendance: attendanceRecords }
    });
  } catch (error) {
    console.error('Get my attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/summary - Get attendance summary
router.get('/summary', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { userId, startDate, endDate } = req.query;
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;

    // Determine whose attendance to summarize
    let targetUserId = currentUserId;
    if (currentUserRole === 1 || currentUserRole === 3) { // Admin/HR
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      targetUserId = userId ? parseInt(userIdStr as string) : currentUserId;
    } else if (userId) {
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      if (parseInt(userIdStr as string) !== currentUserId) {
        return res.status(403).json({
          success: false,
          message: 'Cannot view other users\' attendance summary'
        });
      }
    }

    if (!startDate || !endDate) {
      return res.status(400).json({
      success: false,
      message: 'startDate and endDate are required for summary'
    });
  }

    const summary = await AttendanceModel.getAttendanceSummary(
      targetUserId!,
      new Date(startDate as string),
      new Date(endDate as string)
    );

    const percentage = await AttendanceModel.getAttendancePercentage(
      targetUserId!,
      new Date(startDate as string),
      new Date(endDate as string)
    );

    return res.json({
      success: true,
      message: 'Attendance summary retrieved successfully',
      data: {
        summary: {
          ...summary,
          attendance_percentage: percentage
        }
      }
    });
  } catch (error) {
    console.error('Get attendance summary error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/my/summary - Get current user's attendance summary (self-access without specific permission)
router.get('/my/summary', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const { startDate, endDate } = req.query;
    const currentUserId = req.currentUser?.id;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'startDate and endDate are required for summary'
      });
    }

    const summary = await AttendanceModel.getAttendanceSummary(
      currentUserId!,
      new Date(startDate as string),
      new Date(endDate as string)
    );

    const percentage = await AttendanceModel.getAttendancePercentage(
      currentUserId!,
      new Date(startDate as string),
      new Date(endDate as string)
    );

    return res.json({
      success: true,
      message: 'Your attendance summary retrieved successfully',
      data: {
        summary: {
          ...summary,
          attendance_percentage: percentage
        }
      }
    });
  } catch (error) {
    console.error('Get my attendance summary error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/reports/monthly - Generate monthly attendance reports
router.get('/reports/monthly', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { year, month, userId } = req.query;
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;

    // Validate required parameters
    if (!year || !month) {
      return res.status(400).json({
        success: false,
        message: 'Year and month are required for monthly report'
      });
    }

    const yearNum = parseInt(year as string);
    const monthNum = parseInt(month as string);

    if (isNaN(yearNum) || isNaN(monthNum) || monthNum < 1 || monthNum > 12) {
      return res.status(400).json({
        success: false,
        message: 'Valid year and month (1-12) are required'
      });
    }

    // Determine whose attendance to report on
    let targetUserId = currentUserId;
    if (currentUserRole === 1 || currentUserRole === 3) { // Admin/HR
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      targetUserId = userId ? parseInt(userIdStr as string) : currentUserId;
    } else if (userId) {
      const userIdStr = Array.isArray(userId) ? userId[0] : typeof userId === 'string' ? userId : '';
      if (parseInt(userIdStr as string) !== currentUserId) {
        return res.status(403).json({
          success: false,
          message: 'Cannot view other users\' attendance reports'
        });
      }
    }

    // Calculate start and end dates for the month
    const startDate = new Date(yearNum, monthNum - 1, 1); // Month is 0-indexed in JS
    const endDate = new Date(yearNum, monthNum, 0); // Last day of the month

    // Get attendance records for the month
    const attendanceRecords = await AttendanceModel.findByDateRange(targetUserId!, startDate, endDate);

    // Calculate monthly summary
    const monthlySummary = await AttendanceModel.getAttendanceSummary(targetUserId!, startDate, endDate);
    const monthlyPercentage = await AttendanceModel.getAttendancePercentage(targetUserId!, startDate, endDate);

    return res.json({
      success: true,
      message: 'Monthly attendance report generated successfully',
      data: {
        report: {
          year: yearNum,
          month: monthNum,
          user_id: targetUserId,
          attendance_records: attendanceRecords,
          summary: {
            ...monthlySummary,
            attendance_percentage: monthlyPercentage
          }
        }
      }
    });
  } catch (error) {
    console.error('Get monthly attendance report error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/records - Get all attendance records (with optional filters and pagination)
router.get('/records', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { page, limit, userId, date, startDate, endDate, status } = req.query;
    const currentPage = parseInt(page as string) || 1;
    const perPage = parseInt(limit as string) || 20;
    const offset = (currentPage - 1) * perPage;

    // Build query conditions
    // Deactivated/terminated staff shouldn't clutter the ordinary attendance
    // list — a NULL s.status (no staff row) is kept, since that's not a
    // deactivation case.
    let query = `SELECT a.*, u.full_name, s.employee_id
                 FROM attendance a
                 LEFT JOIN staff s ON a.user_id = s.user_id
                 LEFT JOIN users u ON a.user_id = u.id
                 WHERE (s.status IS NULL OR s.status NOT IN ('inactive', 'terminated'))`;
    const params: any[] = [];

    if (userId) {
      const userIdNum = parseInt(userId as string);
      if (!isNaN(userIdNum)) {
        query += ' AND a.user_id = ?';
        params.push(userIdNum);
      }
    }

    if (date) {
      query += ' AND DATE(a.date) = ?';
      params.push(date);  // Use raw date string, let MySQL handle it
    } else if (startDate && endDate) {
      query += ' AND a.date BETWEEN ? AND ?';
      params.push(startDate, endDate);  // Use raw date strings
    }

    if (status) {
      query += ' AND a.status = ?';
      params.push(status);
    }

    // Add ordering and pagination
    query += ' ORDER BY a.date DESC, a.created_at DESC LIMIT ? OFFSET ?';
    params.push(perPage, offset);

    console.log('Attendance records query:', query);
    console.log('Params:', params);

    // Also get total count for pagination metadata
    let countQuery = `SELECT COUNT(*) as total FROM attendance a
                       LEFT JOIN staff s ON a.user_id = s.user_id
                       WHERE (s.status IS NULL OR s.status NOT IN ('inactive', 'terminated'))`;
    const countParams: any[] = [];

    if (userId) {
      const userIdNum = parseInt(userId as string);
      if (!isNaN(userIdNum)) {
        countQuery += ' AND a.user_id = ?';
        countParams.push(userIdNum);
      }
    }

    if (date) {
      countQuery += ' AND DATE(a.date) = ?';
      countParams.push(date);
    } else if (startDate && endDate) {
      countQuery += ' AND a.date BETWEEN ? AND ?';
      countParams.push(startDate, endDate);
    }

    if (status) {
      countQuery += ' AND a.status = ?';
      countParams.push(status);
    }

    const [countResult] = await pool.execute(countQuery, countParams);
    const totalRecords = (countResult as any[])[0]?.total || 0;
    const totalPages = Math.ceil(totalRecords / perPage);

    const [rows] = await pool.execute(query, params);

    return res.json({
      success: true,
      message: 'Attendance records retrieved successfully',
      data: {
        attendance: rows,
        pagination: {
          current_page: currentPage,
          per_page: perPage,
          total_records: totalRecords,
          total_pages: totalPages
        }
      }
    });
  } catch (error: any) {
    console.error('Get attendance records error:', error);
    console.error('Error details:', {
      message: error.message,
      code: error.code,
      errno: error.errno,
      sql: error.sql,
      sqlMessage: error.sqlMessage
    });
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
});

// GET /api/attendance/staff-data - Get staff attendance data for dashboard
router.get('/staff-data', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, branchId, departmentId } = req.query;

    // Build query to get staff attendance summary
    const attendanceJoinClause = startDate && endDate
      ? 'LEFT JOIN attendance a ON s.user_id = a.user_id AND a.date BETWEEN ? AND ?'
      : 'LEFT JOIN attendance a ON s.user_id = a.user_id';

    let query = `
      SELECT
        s.id,
        s.user_id,
        u.full_name,
        s.employee_id,
        COALESCE(d.name, s.department) as department,
        b.name as branch,
        COUNT(a.id) as total_days,
        COUNT(CASE WHEN a.status = 'present' THEN 1 END) as present_count,
        SUM(CASE WHEN a.status = 'late' OR a.is_late = 1 THEN 1 ELSE 0 END) as late_count,
        SUM(CASE WHEN a.is_early_departure = 1 THEN 1 ELSE 0 END) as early_count,
        COUNT(CASE WHEN a.status = 'absent' THEN 1 END) as absent_count,
        COUNT(CASE WHEN a.status = 'leave' THEN 1 END) as leave_count,
        COUNT(CASE WHEN a.status = 'holiday' THEN 1 END) as holiday_count,
        ROUND((COUNT(CASE WHEN a.status IN ('present', 'late', 'half_day') THEN 1 END) / NULLIF(COUNT(a.id), 0)) * 100, 2) as attendance_percentage,
        ROUND((SUM(CASE WHEN a.status = 'late' OR a.is_late = 1 THEN 1 ELSE 0 END) / NULLIF(COUNT(a.id), 0)) * 100, 2) as late_percentage,
        ROUND((SUM(CASE WHEN a.is_early_departure = 1 THEN 1 ELSE 0 END) / NULLIF(COUNT(a.id), 0)) * 100, 2) as early_percentage
      FROM staff s
      LEFT JOIN users u ON s.user_id = u.id
      LEFT JOIN departments d ON d.branch_id = s.branch_id AND d.name = s.department
      LEFT JOIN branches b ON s.branch_id = b.id
      ${attendanceJoinClause}
      WHERE s.status = 'active' AND u.status = 'active'
    `;

    const params: any[] = [];

    if (startDate && endDate) {
      params.push(startDate, endDate);
    }

    if (branchId) {
      query += ' AND s.branch_id = ?';
      params.push(branchId);
    }

    if (departmentId) {
      // `staff` stores department name (VARCHAR). `departmentId` refers to `departments.id`.
      query += ' AND d.id = ?';
      params.push(departmentId);
    }

    query += `
      GROUP BY s.id, s.user_id, u.full_name, s.employee_id, COALESCE(d.name, s.department), b.name
      ORDER BY u.full_name
    `;

    const [results] = await pool.execute(query, params);

    return res.json({
      success: true,
      message: 'Staff attendance data retrieved successfully',
      data: { staff: results, staffAttendanceData: results }
    });
  } catch (error) {
    console.error('Get staff attendance data error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/monthly-stats - Get monthly attendance statistics for the last 6 months
router.get('/monthly-stats', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const months: any[] = [];
    const now = new Date();

    for (let i = 5; i >= 0; i--) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const startDate = new Date(date.getFullYear(), date.getMonth(), 1);
      const endDate = new Date(date.getFullYear(), date.getMonth() + 1, 0);

      const [rows] = await pool.execute(
        `SELECT
          COUNT(CASE WHEN status = 'present' THEN 1 END) as present,
          COUNT(CASE WHEN status = 'absent' THEN 1 END) as absent,
          COUNT(CASE WHEN status = 'late' THEN 1 END) as late,
          COUNT(CASE WHEN status = 'leave' THEN 1 END) as leaves
         FROM attendance
         WHERE date BETWEEN ? AND ?`,
        [startDate, endDate]
      ) as [any[], any];

      const monthName = date.toLocaleString('default', { month: 'short' });
      months.push({
        month: `${monthName} ${date.getFullYear()}`,
        ...(rows[0] || { present: 0, absent: 0, late: 0, leaves: 0 })
      });
    }

    return res.json({
      success: true,
      message: 'Monthly attendance statistics retrieved successfully',
      data: { monthlyStats: months }
    });
  } catch (error) {
    console.error('Get monthly stats error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/flagged-non-working - Find attendance records marked as a
// "working" status (present/late/half_day/early_departure) on a date the staff
// member's branch was closed, or that was a holiday. Lets admins catch cases
// like a manual edit or override slipping through, instead of finding them by
// accident. Supports optional startDate/endDate/branchId filters + pagination.
router.get('/flagged-non-working', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, branchId, page, limit } = req.query;
    const currentPage = parseInt(page as string) || 1;
    const perPage = Math.min(parseInt(limit as string) || 50, 200);
    const offset = (currentPage - 1) * perPage;

    let query = `
      SELECT a.id, a.user_id, a.date, a.status, a.check_in_time, a.check_out_time, a.notes,
             u.full_name, s.employee_id, s.branch_id, b.name as branch_name,
             bwd.is_working_day, h.holiday_name
      FROM attendance a
      LEFT JOIN staff s ON a.user_id = s.user_id
      LEFT JOIN users u ON a.user_id = u.id
      LEFT JOIN branches b ON s.branch_id = b.id
      LEFT JOIN branch_working_days bwd
        ON bwd.branch_id = s.branch_id AND bwd.day_of_week = LOWER(DAYNAME(a.date))
      LEFT JOIN holidays h
        ON h.date = a.date AND (h.branch_id IS NULL OR h.branch_id = s.branch_id)
      WHERE a.status IN ('present', 'late', 'half_day', 'early_departure')
        AND ((bwd.id IS NOT NULL AND bwd.is_working_day = 0) OR h.id IS NOT NULL)
    `;
    const params: any[] = [];

    if (startDate && endDate) {
      query += ' AND a.date BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }
    if (branchId) {
      query += ' AND s.branch_id = ?';
      params.push(parseInt(branchId as string));
    }

    const countQuery = query.replace(
      /SELECT a\.id[\s\S]*?FROM attendance a/,
      'SELECT COUNT(*) as total FROM attendance a'
    );
    const [countResult] = await pool.execute(countQuery, params);
    const totalRecords = (countResult as any[])[0]?.total || 0;

    query += ' ORDER BY a.date DESC, a.id DESC LIMIT ? OFFSET ?';
    params.push(perPage, offset);

    const [rows] = await pool.execute(query, params);

    return res.json({
      success: true,
      message: 'Flagged attendance records retrieved successfully',
      data: {
        records: rows,
        pagination: {
          current_page: currentPage,
          per_page: perPage,
          total_records: totalRecords,
          total_pages: Math.ceil(totalRecords / perPage)
        }
      }
    });
  } catch (error) {
    console.error('Get flagged attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// DELETE /api/attendance/:id - Delete attendance record (admin only)
router.delete('/:id', authenticateJWT, checkPermission('attendance:delete'), async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const attendanceId = parseInt(idStr as string);

    if (isNaN(attendanceId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attendance ID'
      });
    }

    const existingAttendance = await AttendanceModel.findById(attendanceId);
    if (!existingAttendance) {
      return res.status(404).json({
        success: false,
        message: 'Attendance record not found'
      });
    }

    const isCentralAttendanceAdmin = [1, 3].includes(Number(req.currentUser?.role_id));
    if (!isCentralAttendanceAdmin) {
      const [staffRows]: any = await pool.execute('SELECT branch_id FROM staff WHERE user_id = ? AND deleted_at IS NULL LIMIT 1', [existingAttendance.user_id]);
      const managerBranchId = Number(req.currentUser?.branch_id);
      if (!staffRows.length || !managerBranchId || Number(staffRows[0].branch_id) !== managerBranchId) {
        return res.status(403).json({ success: false, message: 'You can only edit attendance records for staff in your assigned branch.' });
      }
    }

    await AttendanceModel.delete(attendanceId);

    const currentUserId = req.currentUser?.id;
    if (currentUserId) {
      await AuditLogModel.create({
        user_id: currentUserId,
        action: 'delete',
        entity_type: 'attendance',
        entity_id: attendanceId,
        before_data: existingAttendance,
        ip_address: req.ip as string,
        user_agent: req.headers['user-agent'] as string
      });
    }

    return res.json({
      success: true,
      message: 'Attendance record deleted successfully'
    });
  } catch (error) {
    console.error('Delete attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// PUT /api/attendance/:id - Update attendance record (admin only)
router.put('/:id', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const attendanceId = parseInt(idStr as string);
    const { status, check_in_time, check_out_time, location_verified, notes, override_non_working_day, override_reason } = req.body;

    if (isNaN(attendanceId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attendance ID'
      });
    }

    const existingAttendance = await AttendanceModel.findById(attendanceId);
    if (!existingAttendance) {
      return res.status(404).json({
        success: false,
        message: 'Attendance record not found'
      });
    }

    // Guard against marking someone present/late/half_day/early_departure on a day
    // their branch is closed, they are on holiday, or on approved leave — mirrors
    // the validation already enforced on self-service check-in, but allows an
    // explicit, reasoned override since a human admin may legitimately need one
    // (e.g. staff genuinely worked on an off day).
    const workingStatuses = ['present', 'late', 'half_day', 'early_departure'];
    if (status !== undefined && workingStatuses.includes(status) && override_non_working_day && !String(override_reason || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'A reason is required to override a non-working day.'
      });
    }
    if (status !== undefined && workingStatuses.includes(status) && !override_non_working_day) {
      const effectiveSchedule = await ShiftSchedulingService.getEffectiveScheduleForDate(
        existingAttendance.user_id,
        new Date(existingAttendance.date)
      );

      if (effectiveSchedule?.schedule_type === 'leave') {
        return res.status(409).json({
          success: false,
          requires_override: true,
          schedule_type: 'leave',
          message: 'This staff member is on approved leave for this date. Confirm to override and mark them as ' + status + ' anyway.'
        });
      }

      if (!effectiveSchedule || !effectiveSchedule.start_time) {
        const isHoliday = await HolidayModel.isHoliday(new Date(existingAttendance.date));
        const scheduleType = (isHoliday || effectiveSchedule?.schedule_type === 'holiday') ? 'holiday' : 'non_working_day';
        return res.status(409).json({
          success: false,
          requires_override: true,
          schedule_type: scheduleType,
          message: scheduleType === 'holiday'
            ? `This date is a holiday. Confirm to override and mark this staff member as ${status} anyway.`
            : `This staff member's branch is closed on this date (${effectiveSchedule?.schedule_note || 'non-working day'}). Confirm to override and mark them as ${status} anyway.`
        });
      }
    }

    const updateData: any = {};
    if (status !== undefined) updateData.status = status;
    if (check_in_time !== undefined) updateData.check_in_time = check_in_time;
    if (check_out_time !== undefined) updateData.check_out_time = check_out_time;
    if (location_verified !== undefined) updateData.location_verified = location_verified;
    if (notes !== undefined) updateData.notes = notes;
    if (override_non_working_day && String(override_reason || '').trim()) {
      const existingNotes = String(existingAttendance.notes || '').trim();
      const reasonNote = `Attendance override: ${String(override_reason).trim()}`;
      updateData.notes = [existingNotes, String(notes || '').trim(), reasonNote].filter(Boolean).join('\n');
    }

    const updatedAttendance = await AttendanceModel.update(attendanceId, updateData);

    const currentUserId = req.currentUser?.id;
    const isOverride = status !== undefined && workingStatuses.includes(status) && !!override_non_working_day;
    if (currentUserId) {
      await AuditLogModel.create({
        user_id: currentUserId,
        action: isOverride ? 'override_non_working_day' : 'update',
        entity_type: 'attendance',
        entity_id: attendanceId,
        before_data: existingAttendance,
        after_data: isOverride ? { ...updatedAttendance, override_reason } : updatedAttendance,
        ip_address: req.ip as string,
        user_agent: req.headers['user-agent'] as string
      });
    }

    return res.json({
      success: true,
      message: 'Attendance record updated successfully',
      data: { attendance: updatedAttendance }
    });
  } catch (error) {
    console.error('Update attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/records/:id - Get specific attendance record by ID (alternative route)
router.get('/records/:id', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const attendanceId = parseInt(idStr as string);

    if (isNaN(attendanceId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attendance ID'
      });
    }

    const attendanceRecord = await AttendanceModel.findById(attendanceId);
    if (!attendanceRecord) {
      return res.status(404).json({
        success: false,
        message: 'Attendance record not found'
      });
    }

    // Check if user can access this record
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;
    if (attendanceRecord.user_id !== currentUserId && currentUserRole !== 1 && currentUserRole !== 3) {
      return res.status(403).json({
        success: false,
        message: 'Cannot access other users\' attendance records'
      });
    }

    return res.json({
      success: true,
      message: 'Attendance record retrieved successfully',
      data: { attendance: attendanceRecord }
    });
  } catch (error) {
    console.error('Get attendance record by ID error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/my/:id - Get current user's specific attendance record (self-access without specific permission)
router.get('/my/:id', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const attendanceId = parseInt(idStr as string);

    if (isNaN(attendanceId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attendance ID'
      });
    }

    const attendanceRecord = await AttendanceModel.findById(attendanceId);
    if (!attendanceRecord) {
      return res.status(404).json({
        success: false,
        message: 'Attendance record not found'
      });
    }

    // Check if this record belongs to the current user
    const currentUserId = req.currentUser?.id;
    if (attendanceRecord.user_id !== currentUserId) {
      return res.status(403).json({
        success: false,
        message: 'Cannot access other users\' attendance records'
      });
    }

    return res.json({
      success: true,
      message: 'Your attendance record retrieved successfully',
      data: { attendance: attendanceRecord }
    });
  } catch (error) {
    console.error('Get my attendance by ID error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/holidays - Get holidays that affect attendance
router.get('/holidays', authenticateJWT, checkPermission('attendance:view'), async (req: Request, res: Response) => {
  try {
    const { branchId, date, startDate, endDate } = req.query;

    let holidays;
    if (startDate && endDate) {
      // Get holidays in date range
      const startDateStr = Array.isArray(startDate) ? startDate[0] : startDate;
      const endDateStr = Array.isArray(endDate) ? endDate[0] : endDate;
      
      if (typeof startDateStr !== 'string' || typeof endDateStr !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'startDate and endDate must be valid date strings'
        });
      }

      const branchIdStr = Array.isArray(branchId) ? branchId[0] : branchId;
      const branchIdNum = branchIdStr ? parseInt(branchIdStr as string) : undefined;

      holidays = await HolidayModel.getHolidaysInRange(
        new Date(startDateStr),
        new Date(endDateStr),
        branchIdNum
      );
    } else if (branchId) {
      // Get holidays for specific branch
      const branchIdStr = Array.isArray(branchId) ? branchId[0] : branchId;
      const branchIdNum = parseInt(branchIdStr as string);
      
      if (isNaN(branchIdNum)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid branch ID'
        });
      }
      
      holidays = await HolidayModel.findByBranch(branchIdNum);
    } else if (date) {
      // Get holidays for specific date
      const dateStr = Array.isArray(date) ? date[0] : date;
      
      if (typeof dateStr !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'date must be a valid date string'
        });
      }
      
      holidays = await HolidayModel.findByDate(new Date(dateStr));
    } else {
      // Get all holidays
      holidays = await HolidayModel.findAll();
    }

    return res.json({
      success: true,
      message: 'Holidays retrieved successfully',
      data: { holidays }
    });
  } catch (error) {
    console.error('Get holidays error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/attendance/holidays/:id - Get specific holiday that affects attendance
router.get('/holidays/:id', authenticateJWT, checkPermission('attendance:view'), async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const holidayId = parseInt(idStr as string);

    if (isNaN(holidayId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid holiday ID'
      });
    }

    const holiday = await HolidayModel.findById(holidayId);
    if (!holiday) {
      return res.status(404).json({
        success: false,
        message: 'Holiday not found'
      });
    }

    return res.json({
      success: true,
      message: 'Holiday retrieved successfully',
      data: { holiday }
    });
  } catch (error) {
    console.error('Get holiday error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// POST /api/attendance/process-daily - Process attendance for all users for a specific date (typically called by scheduler)
router.post('/process-daily', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const { date } = req.body;

    if (!date) {
      return res.status(400).json({
        success: false,
        message: 'Date is required'
      });
    }

    // Get all active staff members
    const [staffResults] = await pool.execute(
      `SELECT s.user_id FROM staff s
       JOIN users u ON s.user_id = u.id
       WHERE s.status = 'active' AND u.status = 'active'`
    ) as [any[], any];

    const userIds = staffResults.map((staff: any) => staff.user_id);

    // Delegate to the single shared decision logic (holiday/leave/branch
    // working-days/absent) instead of re-implementing it here — this endpoint
    // used to check the legacy shift_timings table directly with no branch or
    // weekend awareness at all, which is exactly the bug class fixed elsewhere
    // this session.
    const results = [];
    for (const userId of userIds) {
      const outcome = await AttendanceProcessorWorker.processAttendanceForUser(userId, new Date(date));
      if (outcome === 'skipped') {
        results.push({ user_id: userId, status: 'skipped', message: 'Attendance already exists for this date' });
        continue;
      }
      const newAttendance = await AttendanceModel.findByUserIdAndDate(userId, new Date(date));
      results.push({ user_id: userId, status: 'success', attendance: newAttendance });
    }

    return res.status(201).json({
      success: true,
      message: 'Daily attendance processing completed for all active staff',
      data: { results }
    });

  } catch (error) {
    console.error('Process daily attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// POST /api/attendance/process-range - Process attendance for a date range (manual trigger)
router.post('/process-range', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const { startDate, endDate } = req.body;
    
    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'startDate and endDate are required'
      });
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    const dates: Date[] = [];
    
    for (let d = start; d <= end; d.setDate(d.getDate() + 1)) {
      dates.push(new Date(d));
    }

    let totalProcessed = 0;
    const results: any[] = [];
    
    for (const date of dates) {
      try {
        await AttendanceProcessorWorker.processAttendanceForDate(date);
        totalProcessed++;
        results.push({
          date: date.toISOString().split('T')[0],
          success: true
        });
      } catch (error: any) {
        results.push({
          date: date.toISOString().split('T')[0],
          success: false,
          error: error.message
        });
      }
    }

    return res.json({
      success: true,
      message: `Processed attendance for ${totalProcessed} days`,
      data: { 
        daysProcessed: totalProcessed, 
        dateRange: { startDate, endDate },
        results
      }
    });
  } catch (error: any) {
    console.error('Process range error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to process attendance'
    });
  }
});

// Mount attendance process routes
router.use('/process', attendanceProcessRoutes);

// Mount attendance settings routes
router.use('/settings', attendanceSettingsRoutes);

// Mount attendance check-in/check-out routes
router.use(attendanceCheckRoutes);

// Mount branch time mapping routes
router.use('/time-mappings', branchTimeMappingRoutes);

// Mount attendance leaderboard routes
router.use(attendanceLeaderboardRoutes);
// Manual entry is shared by the detailed attendance view and the staff cards.
// The nested router applies attendance:manage and branch validation.
router.use(attendanceCreateRoutes);

// GET /api/attendance/:id - Get specific attendance record
// NOTE: Keep this route LAST so it doesn't shadow more specific routes like
// `/my`, `/settings`, `/check-in`, `/my-locations`, etc.
router.get('/:id', authenticateJWT, checkPermission('attendance:read'), async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;
    const attendanceId = parseInt(idStr as string);

    if (isNaN(attendanceId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attendance ID'
      });
    }

    const attendanceRecord = await AttendanceModel.findById(attendanceId);
    if (!attendanceRecord) {
      return res.status(404).json({
        success: false,
        message: 'Attendance record not found'
      });
    }

    // Check if user can access this record
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;
    if (attendanceRecord.user_id !== currentUserId && currentUserRole !== 1 && currentUserRole !== 3) {
      return res.status(403).json({
        success: false,
        message: 'Cannot access other users\' attendance records'
      });
    }

    return res.json({
      success: true,
      message: 'Attendance record retrieved successfully',
      data: { attendance: attendanceRecord }
    });
  } catch (error) {
    console.error('Get attendance by ID error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Attaches each change's staff name so the admin UI doesn't have to show bare
// user IDs. Best-effort — a missing name just falls back to "User #<id>".
async function attachStaffNames<T extends { userId: number }>(changes: T[]): Promise<(T & { userName: string })[]> {
  if (changes.length === 0) return [];
  const userIds = [...new Set(changes.map(c => c.userId))];
  const [rows]: any = await pool.execute(
    `SELECT id, full_name FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`,
    userIds
  );
  const nameById = new Map<number, string>(rows.map((r: any) => [r.id, r.full_name]));
  return changes.map(c => ({ ...c, userName: nameById.get(c.userId) || `User #${c.userId}` }));
}

// POST /api/attendance/correct-historical - One-time cleanup for staff wrongly
// marked 'absent' in the past by the shift-scheduling bugs fixed this session.
// Always run with dryRun:true first to review what would change before applying.
router.post('/correct-historical', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, dryRun } = req.body;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'startDate and endDate are required (YYYY-MM-DD) — this only ever corrects records in that range.'
      });
    }

    const result = await ShiftSchedulingService.bulkCorrectPastAbsences(startDate, endDate, dryRun !== false);
    const changes = await attachStaffNames(result.changes);

    return res.json({
      success: true,
      message: dryRun === false
        ? `Corrected ${result.corrected} of ${result.totalChecked} records with no check-in.`
        : `Dry run: ${result.corrected} of ${result.totalChecked} records with no check-in would be corrected. Re-run with dryRun:false to apply.`,
      data: { ...result, changes }
    });
  } catch (error) {
    console.error('Correct historical attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// POST /api/attendance/correct-historical-late - Companion cleanup: staff who
// actually checked in (or got auto-marked present) on a day that (under the
// old, buggy schedule logic) falsely looked like a working day. Reclassifies
// Present/Late/Early-Departure records to Weekend/Off/Holiday/Leave when the
// branch wasn't actually open that day. Always run with dryRun:true first.
router.post('/correct-historical-late', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, dryRun } = req.body;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'startDate and endDate are required (YYYY-MM-DD) — this only ever corrects records in that range.'
      });
    }

    const result = await ShiftSchedulingService.bulkCorrectLateOnNonWorkingDays(startDate, endDate, dryRun !== false);
    const changes = await attachStaffNames(result.changes);

    return res.json({
      success: true,
      message: dryRun === false
        ? `Corrected ${result.corrected} of ${result.totalChecked} Present/Late/Early-Departure records.`
        : `Dry run: ${result.corrected} of ${result.totalChecked} Present/Late/Early-Departure records would be corrected. Re-run with dryRun:false to apply.`,
      data: { ...result, changes }
    });
  } catch (error) {
    console.error('Correct historical late-attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

export default router;
