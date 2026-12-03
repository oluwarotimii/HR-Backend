import { Router, Request, Response, NextFunction } from 'express';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import { upload, handleMulterError } from '../middleware/upload.middleware';
import LeaveRequestModel from '../models/leave-request.model';
import LeaveTypeModel from '../models/leave-type.model';
import LeaveAllocationModel from '../models/leave-allocation.model';
import AttachmentService from '../services/attachment.service';
import { ShiftSchedulingService } from '../services/shift-scheduling.service';
import { pool } from '../config/database';
import PermissionService from '../services/permission.service';

const router = Router();

const getLeavePolicy = async (): Promise<{ exclude_sundays_from_leave: boolean; daily_leave_cap: number | null }> => {
  const [rows] = await pool.execute(
    `SELECT exclude_sundays_from_leave, daily_leave_cap
     FROM global_attendance_settings
     LIMIT 1`
  ) as [any[], any];

  return rows[0] || { exclude_sundays_from_leave: false, daily_leave_cap: null };
};

// Normalizes a DB date value (mysql2 may return a Date object or a string
// depending on column type/driver config) to a plain 'YYYY-MM-DD' string so
// day-by-day range checks below don't have to care which one it got.
const toDateOnlyString = (value: any): string => {
  if (value instanceof Date) return value.toISOString().split('T')[0];
  return String(value).split('T')[0];
};

// Company-wide cap on how many staff can be off on any single day. Checked
// against every date in the requested range (unless the leave type is
// marked as cap-exempt, e.g. sick leave) before the request is allowed to
// go in at all — rejected immediately rather than quietly sitting in
// pending and getting rejected by an admin later.
const checkDailyLeaveCap = async (
  startDate: string,
  endDate: string,
  dailyLeaveCap: number | null
): Promise<{ breached: boolean; breachedDates?: string[] }> => {
  if (!dailyLeaveCap || dailyLeaveCap < 1) {
    return { breached: false };
  }

  const [overlapping]: any = await pool.execute(
    `SELECT lr.start_date, lr.end_date
     FROM leave_requests lr
     JOIN leave_types lt ON lr.leave_type_id = lt.id
     WHERE lr.status IN ('submitted', 'cleared', 'approved')
     AND lt.bypasses_leave_cap = FALSE
     AND lr.start_date <= ? AND lr.end_date >= ?`,
    [endDate, startDate]
  );

  const existingRanges = overlapping.map((r: any) => ({
    start: toDateOnlyString(r.start_date),
    end: toDateOnlyString(r.end_date)
  }));

  const breachedDates: string[] = [];
  const current = new Date(startDate);
  const last = new Date(endDate);
  current.setHours(0, 0, 0, 0);
  last.setHours(0, 0, 0, 0);

  while (current <= last) {
    const dayStr = current.toISOString().split('T')[0];
    const count = existingRanges.filter((r: { start: string; end: string }) => r.start <= dayStr && r.end >= dayStr).length;
    if (count >= dailyLeaveCap) {
      breachedDates.push(dayStr);
    }
    current.setDate(current.getDate() + 1);
  }

  return breachedDates.length > 0 ? { breached: true, breachedDates } : { breached: false };
};

const calculateLeaveDays = (startDate: Date, endDate: Date, excludeSundays: boolean): number => {
  const start = new Date(startDate);
  const end = new Date(endDate);
  start.setHours(0, 0, 0, 0);
  end.setHours(0, 0, 0, 0);

  let count = 0;
  const current = new Date(start);

  while (current <= end) {
    if (!(excludeSundays && current.getDay() === 0)) {
      count += 1;
    }
    current.setDate(current.getDate() + 1);
  }

  return count;
};

// GET /api/leave/requests - Get all leave requests (with filters)
router.get('/pending-for-me', authenticateJWT, checkPermission('leave:clear'), async (req: Request, res: Response) => {
  try {
    // Super Admin and HR administrators are global approvers. Branch managers
    // remain scoped to the branch assigned to their account.
    const branchScoped = ![1, 3].includes(Number(req.currentUser?.role_id));
    const branchId = Number(req.currentUser?.branch_id);
    if (branchScoped && (!Number.isInteger(branchId) || branchId < 1)) {
      return res.status(403).json({ success: false, message: 'A branch must be assigned before you can clear leave requests.' });
    }
    const query = `
       SELECT lr.*, u.full_name AS user_name, lt.name AS leave_type_name
       FROM leave_requests lr JOIN users u ON lr.user_id = u.id
       JOIN leave_types lt ON lr.leave_type_id = lt.id
       JOIN staff s ON s.user_id = lr.user_id
       WHERE lr.status = 'submitted'
         ${branchScoped ? 'AND s.branch_id = ?' : ''}
         AND LOWER(s.status) NOT IN ('inactive', 'terminated', 'resigned', 'suspended')
         AND s.deleted_at IS NULL
       ORDER BY lr.created_at ASC`;
    const [rows]: any = await pool.execute(query, branchScoped ? [branchId] : []);
    return res.json({ success: true, data: { leaveRequests: rows } });
  } catch (error) {
    console.error('Get pending leave clearances error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.get('/cleared', authenticateJWT, checkPermission('leave:approve'), async (_req: Request, res: Response) => {
  try {
    const [rows]: any = await pool.execute(
      `SELECT lr.*, u.full_name AS user_name, lt.name AS leave_type_name,
              clr.full_name AS cleared_by_name
       FROM leave_requests lr JOIN users u ON lr.user_id = u.id
       JOIN leave_types lt ON lr.leave_type_id = lt.id
       LEFT JOIN users clr ON lr.cleared_by = clr.id
       WHERE lr.status = 'cleared' ORDER BY lr.cleared_at ASC`
    );
    return res.json({ success: true, data: { leaveRequests: rows } });
  } catch (error) {
    console.error('Get cleared leave requests error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.put('/:id/clear', authenticateJWT, checkPermission('leave:clear'), async (req: Request, res: Response) => {
  try {
    const requestId = Number(req.params.id);
    if (!Number.isInteger(requestId) || requestId < 1) return res.status(400).json({ success: false, message: 'Invalid leave request ID' });
    const branchScoped = ![1, 3].includes(Number(req.currentUser?.role_id));
    const branchId = Number(req.currentUser?.branch_id);
    if (branchScoped && (!Number.isInteger(branchId) || branchId < 1)) {
      return res.status(403).json({ success: false, message: 'A branch must be assigned before you can clear leave requests.' });
    }
    const scopeClause = branchScoped ? 'AND s.branch_id = ?' : '';
    const params = branchScoped
      ? [req.currentUser?.id, requestId, branchId]
      : [req.currentUser?.id, requestId];
    const [result]: any = await pool.execute(
      `UPDATE leave_requests SET status = 'cleared', cleared_by = ?, cleared_at = NOW()
       WHERE id = ? AND status = 'submitted'
         AND EXISTS (
           SELECT 1 FROM staff s WHERE s.user_id = leave_requests.user_id
             ${scopeClause} AND LOWER(s.status) NOT IN ('inactive', 'terminated', 'resigned', 'suspended')
             AND s.deleted_at IS NULL
         )`, params
    );
    if (!result.affectedRows) return res.status(404).json({ success: false, message: branchScoped ? 'Pending leave request not found in your branch.' : 'Pending leave request not found.' });
    const leaveRequest = await LeaveRequestModel.findById(requestId);
    try {
      const [approverRows]: any = await pool.execute(
        `SELECT DISTINCT u.id, u.full_name
         FROM users u
         LEFT JOIN roles_permissions rp ON u.role_id = rp.role_id AND rp.permission = 'leave:approve'
         LEFT JOIN user_permissions up ON u.id = up.user_id AND up.permission = 'leave:approve'
         WHERE u.status = 'active' AND u.deleted_at IS NULL
           AND (up.allow_deny = 'allow' OR (up.allow_deny IS NULL AND rp.allow_deny = 'allow'))`
      );
      if (approverRows.length) {
        const { NotificationService } = await import('../services/notification.service');
        const notificationService = new NotificationService();
        for (const approver of approverRows) {
          await notificationService.queueNotification(approver.id, 'leave_request_pending', {
            approver_name: approver.full_name,
            staff_name: leaveRequest?.user_name || 'Employee',
            leave_type: leaveRequest?.leave_type_name || 'Leave',
            start_date: leaveRequest?.start_date,
            end_date: leaveRequest?.end_date,
            days: leaveRequest?.days_requested,
            reason: leaveRequest?.reason,
            company_name: process.env.APP_NAME || 'Our Company'
          });
        }
      }
    } catch (notificationError) {
      console.error('Error notifying HR about cleared leave request:', notificationError);
    }
    return res.json({ success: true, message: 'Leave request cleared for HR review', data: { leaveRequest } });
  } catch (error) {
    console.error('Clear leave request error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.get('/', authenticateJWT, checkPermission('leave:read'), async (req: Request, res: Response) => {
  try {
    const {
      userId,
      status,
      limit = 20,
      page = 1
    } = req.query;

    const isBranchClearer = await PermissionService.hasPermissionAny(req.currentUser!.id, ['leave:clear']);
    const branchScoped = isBranchClearer.hasPermission && ![1, 3].includes(Number(req.currentUser?.role_id));
    const branchId = Number(req.currentUser?.branch_id);
    if (branchScoped && (!Number.isInteger(branchId) || branchId < 1)) {
      return res.status(403).json({ success: false, message: 'A branch must be assigned before you can view manager leave requests.' });
    }

    // Validate pagination parameters
    const pageNum = parseInt(page as string) || 1;
    const limitNum = parseInt(limit as string) || 20;

    if (pageNum < 1 || limitNum < 1 || limitNum > 100) {
      return res.status(400).json({
        success: false,
        message: 'Invalid pagination parameters'
      });
    }

    // Get leave requests with filters
    const result = await LeaveRequestModel.findAll(
      userId ? parseInt(userId as string) : undefined,
      status as string,
      pageNum,
      limitNum,
      branchScoped ? branchId : undefined
    );

    return res.json({
      success: true,
      message: 'Leave requests retrieved successfully',
      data: {
        leaveRequests: result.data,
        pagination: {
          currentPage: pageNum,
          totalPages: result.totalPages,
          totalItems: result.total,
          itemsPerPage: limitNum
        }
      }
    });
  } catch (error) {
    console.error('Get leave requests error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/leave/my-requests - Get current user's own leave requests (no special permission needed)
router.get('/my-requests', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const {
      status,
      limit = 20,
      page = 1
    } = req.query;

    // Validate pagination parameters
    const pageNum = parseInt(page as string) || 1;
    const limitNum = parseInt(limit as string) || 20;

    if (pageNum < 1 || limitNum < 1 || limitNum > 100) {
      return res.status(400).json({
        success: false,
        message: 'Invalid pagination parameters'
      });
    }

    const userId = req.currentUser?.id;

    // Get current user's leave requests
    const result = await LeaveRequestModel.findAll(
      userId,
      status as string,
      pageNum,
      limitNum
    );

    return res.json({
      success: true,
      message: 'Your leave requests retrieved successfully',
      data: {
        leaveRequests: result.data,
        pagination: {
          currentPage: pageNum,
          totalPages: result.totalPages,
          totalItems: result.total,
          itemsPerPage: limitNum
        }
      }
    });
  } catch (error) {
    console.error('Get my leave requests error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/leave/balance - Get current user's leave balances by leave type (no special permission needed)
router.get('/balance', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const userId = req.currentUser?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User ID not found'
      });
    }

    console.log(`[Leave Balance] Fetching balances for user ${userId}`);

    // Get all active leave types
    const leaveTypes = await LeaveTypeModel.findAll();
    console.log(`[Leave Balance] Found ${leaveTypes.length} leave types`);

    // Get all allocations for this user
    const allocations = await LeaveAllocationModel.findByUserId(userId);
    console.log(`[Leave Balance] Found ${allocations.length} allocations for user ${userId}`);

    // Get pending leave requests for this user
    const [pendingRequests]: any = await pool.execute(
      `SELECT leave_type_id, SUM(days_requested) as pending_days
       FROM leave_requests
       WHERE user_id = ? AND status IN ('submitted', 'cleared', 'pending')
       GROUP BY leave_type_id`,
      [userId]
    );

    const pendingMap = new Map<number, number>();
    pendingRequests.forEach((row: any) => {
      pendingMap.set(row.leave_type_id, parseFloat(row.pending_days) || 0);
    });

    console.log(`[Leave Balance] Pending requests map:`, Object.fromEntries(pendingMap));

    // Calculate balance for each leave type
    const balances = leaveTypes.map((leaveType) => {
      // Find allocations for this leave type that are still active (cycle hasn't ended)
      const typeAllocations = allocations.filter((alloc) => {
        const matchesType = Number(alloc.leave_type_id) === Number(leaveType.id);
        
        // Normalize dates to start of day for comparison
        const cycleEndDate = new Date(alloc.cycle_end_date);
        cycleEndDate.setHours(23, 59, 59, 999); // Inclusion: valid until the very end of the end date
        
        const now = new Date();
        const isActive = cycleEndDate >= now;
        
        return matchesType && isActive;
      });

      console.log(`[Leave Balance] Leave type "${leaveType.name}" (ID: ${leaveType.id}): ${typeAllocations.length} active allocations found out of ${allocations.length} total user allocations`);

      // Use the most recent allocation (first one since it's ordered by cycle_start_date DESC)
      const allocation = typeAllocations[0];
      const pendingDays = pendingMap.get(leaveType.id) || 0;

      if (allocation) {
        console.log(`[Leave Balance] Using allocation ID ${allocation.id} for "${leaveType.name}":`, {
          allocated: allocation.allocated_days,
          used: allocation.used_days,
          carried: allocation.carried_over_days,
          pending: pendingDays,
          cycleEnd: allocation.cycle_end_date
        });

        // Calculate remaining days correctly:
        // remaining = (allocated + carried_over) - used - pending
        const totalAvailable = parseFloat(String(allocation.allocated_days)) + parseFloat(String(allocation.carried_over_days));
        const usedDays = parseFloat(String(allocation.used_days));
        const remainingDays = totalAvailable - usedDays - pendingDays;

        return {
          leave_type_id: leaveType.id,
          leave_type_name: leaveType.name,
          allocated_days: parseFloat(String(allocation.allocated_days)),
          used_days: parseFloat(String(allocation.used_days)),
          carried_over_days: parseFloat(String(allocation.carried_over_days)),
          pending_days: pendingDays,
          remaining_days: Math.max(0, remainingDays), // Ensure non-negative
          cycle_start_date: allocation.cycle_start_date,
          cycle_end_date: allocation.cycle_end_date
        };
      } else {
        // If no active allocation, check if there are any allocations at all for this type (even expired)
        // to provide better debug info in logs
        const anyAlloc = allocations.find(a => Number(a.leave_type_id) === Number(leaveType.id));
        if (anyAlloc) {
          console.warn(`[Leave Balance] Found expired/inactive allocation for "${leaveType.name}": Cycle ended ${anyAlloc.cycle_end_date}`);
        } else {
          console.log(`[Leave Balance] No allocations at all found for user ${userId} and leave type "${leaveType.name}"`);
        }

        return {
          leave_type_id: leaveType.id,
          leave_type_name: leaveType.name,
          allocated_days: 0,
          used_days: 0,
          carried_over_days: 0,
          pending_days: pendingDays,
          remaining_days: 0,
          cycle_start_date: null,
          cycle_end_date: null
        };
      }
    });

    console.log(`[Leave Balance] Returning ${balances.length} balance records`);

    return res.json({
      success: true,
      message: 'Leave balances retrieved successfully',
      data: { balances }
    });
  } catch (error) {
    console.error('Get leave balance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/leave/history - Get leave history (from leave_history table)
router.get('/history', authenticateJWT, async (req: Request, res: Response) => {
  try {
    const {
      userId,
      year,
      status,
      limit = 50,
      page = 1
    } = req.query;

    const pageNum = parseInt(page as string) || 1;
    const limitNum = parseInt(limit as string) || 50;
    const offset = (pageNum - 1) * limitNum;

    // Build query
    let query = `SELECT lh.*, lt.name as leave_type_name, u.full_name as user_name
                 FROM leave_history lh
                 JOIN leave_types lt ON lh.leave_type_id = lt.id
                 JOIN users u ON lh.user_id = u.id
                 WHERE 1=1`;
    
    const params: any[] = [];

    if (userId) {
      query += ' AND lh.user_id = ?';
      params.push(parseInt(userId as string));
    }

    if (year) {
      query += ' AND YEAR(lh.start_date) = ?';
      params.push(parseInt(year as string));
    }

    if (status) {
      query += ' AND lh.status = ?';
      params.push(status as string);
    }

    query += ' ORDER BY lh.created_at DESC LIMIT ? OFFSET ?';
    params.push(limitNum, offset);

    const [rows]: any = await pool.execute(query, params);

    // Get total count
    let countQuery = `SELECT COUNT(*) as total FROM leave_history lh WHERE 1=1`;
    const countParams: any[] = [];

    if (userId) {
      countQuery += ' AND lh.user_id = ?';
      countParams.push(parseInt(userId as string));
    }

    if (year) {
      countQuery += ' AND YEAR(lh.start_date) = ?';
      countParams.push(parseInt(year as string));
    }

    if (status) {
      countQuery += ' AND lh.status = ?';
      countParams.push(status as string);
    }

    const [countRows]: any = await pool.execute(countQuery, countParams);

    return res.json({
      success: true,
      message: 'Leave history retrieved successfully',
      data: {
        leaveHistory: rows,
        pagination: {
          currentPage: pageNum,
          totalPages: Math.ceil(countRows[0].total / limitNum),
          totalItems: countRows[0].total,
          itemsPerPage: limitNum
        }
      }
    });
  } catch (error) {
    console.error('Get leave history error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/leave/:id - Get specific leave request
// Note: This route must be AFTER /, /my-requests, /balance, /history
// Only match numeric IDs to avoid conflicts with named routes
router.get('/:id', authenticateJWT, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;

    // Only process if this is a numeric ID, otherwise let Express try other routes
    if (!/^\d+$/.test(idStr)) {
      return next(); // Let Express continue to other routes
    }

    const leaveRequestId = parseInt(idStr);

    if (isNaN(leaveRequestId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid leave request ID'
      });
    }

    const leaveRequest = await LeaveRequestModel.findById(leaveRequestId);

    if (!leaveRequest) {
      return res.status(404).json({
        success: false,
        message: 'Leave request not found'
      });
    }

    // Check if user can access this leave request (owner or has admin permission)
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;

    // Allow access if: user is the owner, or user is admin (role 1 or 2)
    const isOwner = leaveRequest.user_id === currentUserId;
    const isAdmin = currentUserRole === 1 || currentUserRole === 2;

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view this leave request'
      });
    }

    return res.json({
      success: true,
      message: 'Leave request retrieved successfully',
      data: { leaveRequest }
    });
  } catch (error) {
    console.error('Get leave request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// POST /api/leave - Create new leave request (with REQUIRED file attachments)
// Uses upload.array() to handle multipart/form-data with files
// ATTACHMENTS ARE MANDATORY - at least 1 file required (PDF, JPG, PNG, DOC, DOCX)
router.post(
  '/',
  authenticateJWT,
  // Removed permission check - all authenticated users should be able to request leave
  // checkPermission('leave:request'),
  upload.array('files', 5),
  handleMulterError,
  async (req: Request, res: Response) => {
  try {
    const {
      leave_type_id,
      start_date,
      end_date,
      reason
    } = req.body;

    // Validate required fields
    if (!leave_type_id || !start_date || !end_date || !reason) {
      return res.status(400).json({
        success: false,
        message: 'Leave type ID, start date, end date, and reason are required'
      });
    }

    // VALIDATE: At least one attachment is REQUIRED
    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Attachment is required. Please upload a supporting document (PDF, JPG, PNG, DOC, or DOCX). Maximum 5 files allowed.'
      });
    }

    // Validate dates
    const startDateObj = new Date(start_date);
    const endDateObj = new Date(end_date);
    const today = new Date();

    if (startDateObj < today) {
      return res.status(400).json({
        success: false,
        message: 'Start date cannot be in the past'
      });
    }

    if (endDateObj < startDateObj) {
      return res.status(400).json({
        success: false,
        message: 'End date cannot be before start date'
      });
    }

    const userId = req.currentUser?.id;

    // Check if user has sufficient leave balance
    const leaveType = await LeaveTypeModel.findById(leave_type_id);

    if (!leaveType) {
      return res.status(404).json({
        success: false,
        message: 'Leave type not found'
      });
    }

    // Check leave allocation for this user
    const allocations = await LeaveAllocationModel.findByUserIdAndTypeId(userId!, leave_type_id);

    if (!allocations || allocations.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No leave allocation found for this user and leave type'
      });
    }

    // Use the first allocation (most recent based on ordering in the model)
    const allocation = allocations[0];

    // Get pending leave days for this leave type
    const [pendingRows]: any = await pool.execute(
      `SELECT COALESCE(SUM(days_requested), 0) as pending_days
       FROM leave_requests
       WHERE user_id = ? AND leave_type_id = ? AND status IN ('submitted', 'cleared', 'pending') AND id != ?`,
      [userId, leave_type_id, -1]
    );

    const pendingDays = parseFloat(pendingRows[0].pending_days);

    // Calculate remaining days for this allocation (subtract pending requests)
    const remainingDays = allocation.allocated_days - allocation.used_days + allocation.carried_over_days - pendingDays;

    const leavePolicy = await getLeavePolicy();

    // Calculate requested days
    const requestedDays = calculateLeaveDays(startDateObj, endDateObj, leavePolicy.exclude_sundays_from_leave);

    if (requestedDays < 1) {
      return res.status(400).json({
        success: false,
        message: leavePolicy.exclude_sundays_from_leave
          ? 'Selected leave range only contains Sundays. Please choose at least one non-Sunday leave day.'
          : 'Invalid leave date range'
      });
    }

    // Check if user has enough balance
    if (remainingDays < requestedDays) {
      return res.status(400).json({
        success: false,
        message: `Insufficient leave balance. Requested: ${requestedDays} days, Available: ${remainingDays} days (excluding ${pendingDays} days in pending requests)`
      });
    }

    // CHECK DAILY LEAVE CAP (company-wide max staff off per day)
    if (!leaveType.bypasses_leave_cap) {
      const capCheck = await checkDailyLeaveCap(start_date, end_date, leavePolicy.daily_leave_cap);
      if (capCheck.breached) {
        const formattedDates = capCheck.breachedDates!
          .map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))
          .join(', ');
        return res.status(400).json({
          success: false,
          message: `The maximum number of staff allowed on leave (${leavePolicy.daily_leave_cap}) has already been reached for: ${formattedDates}. Please choose different dates or contact HR.`
        });
      }
    }

    // CHECK FOR OVERLAPPING LEAVE REQUESTS
    const [overlappingRequests]: any = await pool.execute(
      `SELECT id, start_date, end_date, status 
       FROM leave_requests 
       WHERE user_id = ? 
       AND status IN ('submitted', 'cleared', 'approved')
       AND (
         (start_date <= ? AND end_date >= ?) 
         OR (start_date <= ? AND end_date >= ?)
         OR (? <= start_date AND ? >= end_date)
       )`,
      [userId, start_date, start_date, end_date, end_date, start_date, end_date]
    );

    if (overlappingRequests.length > 0) {
      const overlap = overlappingRequests[0];
      return res.status(400).json({
        success: false,
        message: `You already have a ${overlap.status} leave request that overlaps with these dates.`
      });
    }

    // Start a transaction to ensure atomicity of leave request + attachments
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // Create leave request first
      const leaveRequest = await LeaveRequestModel.create({
        user_id: userId!,
        leave_type_id,
        start_date,
        end_date,
        days_requested: requestedDays,
        reason,
        attachments: null, // We're now using the attachments table instead of JSON
        status: 'submitted'
      }, connection);

      // Handle file attachments (REQUIRED - already validated above)
      await AttachmentService.saveAttachments(
        files,
        { entityType: 'leave_request', entityId: leaveRequest.id },
        undefined,
        connection
      );

      await connection.commit();

      // Notify the manager-clearance audience first.
      try {
        const [approverRows]: any = await pool.execute(
          `SELECT DISTINCT u.id, u.full_name, u.email
           FROM users u
           LEFT JOIN roles_permissions rp ON u.role_id = rp.role_id AND rp.permission = 'leave:clear'
           LEFT JOIN user_permissions up ON u.id = up.user_id AND up.permission = 'leave:clear'
           JOIN staff requester ON requester.user_id = ?
           WHERE u.status = 'active' AND u.deleted_at IS NULL
             AND u.branch_id = requester.branch_id
             AND (up.allow_deny = 'allow' OR (up.allow_deny IS NULL AND rp.allow_deny = 'allow'))`,
          [userId]
        );

        if (approverRows.length > 0) {
          const { NotificationService } = await import('../services/notification.service');
          const notificationService = new NotificationService();

          for (const approver of approverRows) {
            await notificationService.queueNotification(
              approver.id,
              'leave_request_pending',
              {
                approver_name: approver.full_name,
                staff_name: req.currentUser?.full_name || 'Employee',
                leave_type: leaveType.name,
                start_date: start_date,
                end_date: end_date,
                days: requestedDays,
                reason: reason,
                company_name: process.env.APP_NAME || 'Our Company'
              }
            );
          }
        }
      } catch (notificationError) {
        console.error('Error sending leave request notifications:', notificationError);
      }

      return res.status(201).json({
        success: true,
        message: 'Leave request submitted successfully',
        data: { leaveRequest }
      });
    } catch (transactionError) {
      await connection.rollback();
      console.error('Transaction error:', transactionError);
      throw transactionError;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('Create leave request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// PUT /api/leave/:id - Update leave request
router.put('/:id', authenticateJWT, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;

    // Only process if this is a numeric ID, otherwise let Express try other routes
    if (!/^\d+$/.test(idStr)) {
      return next();
    }

    const leaveRequestId = parseInt(idStr);
    const { status, reason } = req.body;

    // Only users with leave:approve may perform the HR decision, and only after
    // a manager has cleared the request. leave:update remains for cancellation.
    if (status === 'approved' || status === 'rejected') {
      const permission = await PermissionService.hasPermissionAny(req.currentUser?.id, ['leave:approve']);
      if (!permission.hasPermission) {
        return res.status(403).json({ success: false, message: 'Insufficient permissions. Required: leave:approve', requiredPermission: 'leave:approve' });
      }
    } else {
      const permission = await PermissionService.hasPermissionAny(req.currentUser?.id, ['leave:update']);
      if (!permission.hasPermission) {
        return res.status(403).json({ success: false, message: 'Insufficient permissions. Required: leave:update', requiredPermission: 'leave:update' });
      }
    }

    if (isNaN(leaveRequestId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid leave request ID'
      });
    }

    // Get existing leave request
    const existingRequest = await LeaveRequestModel.findById(leaveRequestId);

    if (!existingRequest) {
      return res.status(404).json({
        success: false,
        message: 'Leave request not found'
      });
    }

    if ((status === 'approved' || status === 'rejected') && existingRequest.status !== 'cleared') {
      return res.status(409).json({ success: false, message: 'A manager must clear this leave request before HR can decide it' });
    }

    // Only allow status updates (not date changes after submission)
    if (status && !['approved', 'rejected', 'cancelled'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status value'
      });
    }

    // Check if status is changing to approved
    const isApproving = status === 'approved' && existingRequest.status !== 'approved';

    // Check if status is changing from approved to cancelled/rejected (refund days)
    const isRefunding = existingRequest.status === 'approved' && (status === 'cancelled' || status === 'rejected');

    // Get connection for transaction
    const connection = await pool.getConnection();
    
    try {
      await connection.beginTransaction();

      // Update the leave request
      const updatedRequest = await LeaveRequestModel.update(leaveRequestId, {
        status: status as any,
        notes: reason,
        reviewed_by: status ? req.currentUser?.id : undefined,
        reviewed_at: status ? new Date() : undefined
      }, connection);

      // If approved, update the allocation's used_days (deduct days)
      if (isApproving) {
        // Find the user's allocation for this leave type
        const allocations = await LeaveAllocationModel.findByUserIdAndTypeId(
          existingRequest.user_id,
          existingRequest.leave_type_id,
          connection
        );

        // Find active allocation (cycle_end_date is in the future)
        const activeAllocation = allocations.find(
          alloc => new Date(alloc.cycle_end_date) >= new Date()
        );

        if (activeAllocation) {
          await LeaveAllocationModel.updateUsedDays(activeAllocation.id, existingRequest.days_requested, connection);
          
          // Send approval notification
          const { NotificationService } = await import('../services/notification.service');
          const notificationService = new NotificationService();
          
          await notificationService.queueNotification(
            existingRequest.user_id,
            'leave_request_approved',
            {
              staff_name: existingRequest.user_name || 'Employee',
              leave_type: existingRequest.leave_type_name || 'Leave',
              start_date: existingRequest.start_date,
              end_date: existingRequest.end_date,
              days: existingRequest.days_requested,
              approver_name: req.currentUser?.full_name || 'Approver',
              approval_date: new Date().toISOString().split('T')[0],
              request_id: existingRequest.id,
              company_name: process.env.APP_NAME || 'Our Company'
            }
          );
        } else {
          console.warn(
            `No active allocation found for user ${existingRequest.user_id}, leave type ${existingRequest.leave_type_id}. Cannot deduct days.`
          );
        }
      }

      // If refunding (approved -> cancelled/rejected), refund the days
      if (isRefunding) {
        const allocations = await LeaveAllocationModel.findByUserIdAndTypeId(
          existingRequest.user_id,
          existingRequest.leave_type_id,
          connection
        );

        const activeAllocation = allocations.find(
          alloc => new Date(alloc.cycle_end_date) >= new Date()
        );

        if (activeAllocation) {
          await LeaveAllocationModel.updateUsedDays(activeAllocation.id, -existingRequest.days_requested, connection);
          
          // Send rejection/cancellation notification
          const { NotificationService } = await import('../services/notification.service');
          const notificationService = new NotificationService();
          
          const templateName = status === 'rejected' ? 'leave_request_rejected' : 'leave_request_cancelled';
          await notificationService.queueNotification(
            existingRequest.user_id,
            templateName,
            {
              staff_name: existingRequest.user_name || 'Employee',
              leave_type: existingRequest.leave_type_name || 'Leave',
              start_date: existingRequest.start_date,
              end_date: existingRequest.end_date,
              days: existingRequest.days_requested,
              approver_name: req.currentUser?.full_name || 'Approver',
              rejection_date: new Date().toISOString().split('T')[0],
              rejection_reason: reason || 'No reason provided',
              request_id: existingRequest.id,
              company_name: process.env.APP_NAME || 'Our Company'
            }
          );
        }
      }

      // A first-time HR rejection is from the cleared state, so no allocation
      // refund runs above; still notify the employee about the decision.
      if (status === 'rejected' && !isRefunding) {
        try {
          const { NotificationService } = await import('../services/notification.service');
          const notificationService = new NotificationService();
          await notificationService.queueNotification(existingRequest.user_id, 'leave_request_rejected', {
            staff_name: existingRequest.user_name || 'Employee',
            leave_type: existingRequest.leave_type_name || 'Leave',
            start_date: existingRequest.start_date,
            end_date: existingRequest.end_date,
            days: existingRequest.days_requested,
            approver_name: req.currentUser?.full_name || 'Approver',
            rejection_date: new Date().toISOString().split('T')[0],
            rejection_reason: reason || 'No reason provided',
            request_id: existingRequest.id,
            company_name: process.env.APP_NAME || 'Our Company'
          });
        } catch (notificationError) {
          console.error('Error notifying employee about leave rejection:', notificationError);
        }
      }

      await connection.commit();

      // Correct any attendance already auto-marked 'absent' for the days this
      // leave now covers — approvals routinely happen after the branch's
      // auto-mark has already run for that date, so without this the staff
      // member stays shown as absent despite the leave being approved.
      if (isApproving) {
        try {
          const start = new Date(existingRequest.start_date);
          const end = new Date(existingRequest.end_date);
          for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            await ShiftSchedulingService.processAttendanceForDate(existingRequest.user_id, new Date(d));
          }
        } catch (correctionError) {
          console.error('Error correcting attendance for approved leave:', correctionError);
        }
      }

      return res.json({
        success: true,
        message: 'Leave request updated successfully',
        data: { leaveRequest: updatedRequest }
      });
    } catch (transactionError) {
      await connection.rollback();
      throw transactionError;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('Update leave request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// GET /api/leave/:id/cancellation-eligibility - Check if leave can be cancelled and what will happen
router.get('/:id/cancellation-eligibility', authenticateJWT, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;

    // Only process if this is a numeric ID
    if (!/^\d+$/.test(idStr)) {
      return next();
    }

    const leaveRequestId = parseInt(idStr);

    if (isNaN(leaveRequestId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid leave request ID'
      });
    }

    // Check if leave request exists
    const existingRequest = await LeaveRequestModel.findById(leaveRequestId);

    if (!existingRequest) {
      return res.status(404).json({
        success: false,
        message: 'Leave request not found'
      });
    }

    // Check if user has permission to view this request
    const currentUserId = req.currentUser?.id;
    const currentUserRole = req.currentUser?.role_id;
    const isOwner = existingRequest.user_id === currentUserId;
    const isAdmin = currentUserRole === 1 || currentUserRole === 2;

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view this leave request'
      });
    }

    // Check cancellation eligibility
    const canCancel = ['submitted', 'approved'].includes(existingRequest.status);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startDate = new Date(existingRequest.start_date);
    startDate.setHours(0, 0, 0, 0);
    const isPastDate = startDate < today;

    // Build eligibility response
    const eligibility = {
      can_cancel: canCancel && !isPastDate,
      reasons: [] as string[],
      impact: {
        days_will_be_refunded: 0,
        attendance_will_be_updated: false,
        attendance_records_affected: 0,
        notification_will_be_sent: false
      }
    };

    // Check reasons why it cannot be cancelled
    if (!canCancel) {
      eligibility.reasons.push(`Cannot cancel leave request with status "${existingRequest.status}"`);
    }

    if (isPastDate) {
      eligibility.reasons.push('Cannot cancel leave request for dates that have already passed');
    }

    // Calculate impact if can cancel
    if (eligibility.can_cancel) {
      // Check if days will be refunded
      if (existingRequest.status === 'approved') {
        const allocations = await LeaveAllocationModel.findByUserIdAndTypeId(
          existingRequest.user_id,
          existingRequest.leave_type_id
        );

        const activeAllocation = allocations.find(
          alloc => new Date(alloc.cycle_end_date) >= new Date()
        );

        if (activeAllocation) {
          eligibility.impact.days_will_be_refunded = existingRequest.days_requested;
        }

        // Count attendance records that will be updated
        const [attendanceRecords]: any = await pool.execute(
          `SELECT COUNT(*) as count FROM attendance
           WHERE user_id = ?
             AND date BETWEEN ? AND ?
             AND status = 'leave'`,
          [existingRequest.user_id, existingRequest.start_date, existingRequest.end_date]
        );

        eligibility.impact.attendance_will_be_updated = attendanceRecords[0].count > 0;
        eligibility.impact.attendance_records_affected = attendanceRecords[0].count;
        eligibility.impact.notification_will_be_sent = true;

        eligibility.reasons.push('Cancelling approved leave will update attendance records and send notifications');
      } else {
        eligibility.impact.notification_will_be_sent = false;
        eligibility.reasons.push('Leave request is still pending approval');
      }
    }

    return res.json({
      success: true,
      message: 'Cancellation eligibility retrieved successfully',
      data: {
        leave_request: {
          id: existingRequest.id,
          leave_type: existingRequest.leave_type_name,
          start_date: existingRequest.start_date,
          end_date: existingRequest.end_date,
          days_requested: existingRequest.days_requested,
          current_status: existingRequest.status
        },
        eligibility
      }
    });
  } catch (error) {
    console.error('Get cancellation eligibility error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// DELETE /api/leave/:id - Delete/cancel leave request
router.delete('/:id', authenticateJWT, checkPermission('leave:delete'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idParam = req.params.id;
    const idStr = Array.isArray(idParam) ? idParam[0] : idParam;

    // Only process if this is a numeric ID, otherwise let Express try other routes
    if (!/^\d+$/.test(idStr)) {
      return next();
    }

    const leaveRequestId = parseInt(idStr);

    if (isNaN(leaveRequestId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid leave request ID'
      });
    }

    // Check if leave request exists
    const existingRequest = await LeaveRequestModel.findById(leaveRequestId);

    if (!existingRequest) {
      return res.status(404).json({
        success: false,
        message: 'Leave request not found'
      });
    }

    // Only allow cancellation if status is submitted or approved
    if (!['submitted', 'approved'].includes(existingRequest.status)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot cancel leave request that is already rejected'
      });
    }

    // Check if leave start date has already passed
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startDate = new Date(existingRequest.start_date);
    startDate.setHours(0, 0, 0, 0);

    if (startDate < today) {
      return res.status(400).json({
        success: false,
        message: 'Cannot cancel leave request for dates that have already passed'
      });
    }

    // Get the cancellation reason from request body
    const { cancellation_reason } = req.body;

    // Start a transaction for atomic cancellation
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      // Update status to cancelled with audit trail
      await LeaveRequestModel.update(
        leaveRequestId,
        {
          status: 'cancelled',
          notes: cancellation_reason || 'Cancelled by user',
          cancelled_by: req.currentUser?.id,
          cancelled_at: new Date(),
          cancellation_reason: cancellation_reason || null
        },
        connection
      );

      // If the leave was approved, refund the days
      if (existingRequest.status === 'approved') {
        const allocations = await LeaveAllocationModel.findByUserIdAndTypeId(
          existingRequest.user_id,
          existingRequest.leave_type_id,
          connection
        );

        const activeAllocation = allocations.find(
          alloc => new Date(alloc.cycle_end_date) >= new Date()
        );

        if (activeAllocation) {
          // Subtract the days (negative value to refund)
          await LeaveAllocationModel.updateUsedDays(activeAllocation.id, -existingRequest.days_requested, connection);
          console.log(
            `Refunded ${existingRequest.days_requested} days for user ${existingRequest.user_id}, leave type ${existingRequest.leave_type_id} (approved leave cancelled)`
          );
        } else {
          console.warn(
            `No active allocation found for user ${existingRequest.user_id}, leave type ${existingRequest.leave_type_id}. Cannot refund days.`
          );
        }
      }

      // Update attendance records if leave was approved
      if (existingRequest.status === 'approved') {
        // Get all attendance records in the leave period that were marked as 'leave'
        const [attendanceRecords]: any = await connection.execute(
          `SELECT id, date FROM attendance
           WHERE user_id = ?
             AND date BETWEEN ? AND ?
             AND status = 'leave'`,
          [existingRequest.user_id, existingRequest.start_date, existingRequest.end_date]
        );

        // Update each attendance record based on the day type — delegate to
        // the shared scheduling logic (branch working days, holidays, etc.)
        // instead of re-deriving it here. This used to query
        // employee_shift_assignments directly and mislabel a plain weekend as
        // 'holiday' when no assignment existed — exactly the kind of
        // duplicated, drifted logic that caused the wrong-absent bugs.
        for (const record of attendanceRecords) {
          const attendanceDate = new Date(record.date);
          const effectiveSchedule = await ShiftSchedulingService.getEffectiveScheduleForDate(existingRequest.user_id, attendanceDate);

          let newStatus: string;
          if (effectiveSchedule?.schedule_type === 'holiday') {
            newStatus = 'holiday';
          } else if (!effectiveSchedule || !effectiveSchedule.start_time || !effectiveSchedule.end_time) {
            const dayOfWeek = attendanceDate.getDay();
            newStatus = (dayOfWeek === 0 || dayOfWeek === 6) ? 'weekend' : 'off';
          } else {
            // A genuine working day - should be marked as absent since leave is cancelled
            newStatus = 'absent';
          }

          await connection.execute(
            `UPDATE attendance SET status = ?, notes = CONCAT(COALESCE(notes, ''), ' - Leave cancelled on ', NOW())
             WHERE id = ?`,
            [newStatus, record.id]
          );
        }

        console.log(`Updated ${attendanceRecords.length} attendance record(s) for cancelled leave`);
      }

      await connection.commit();

      // Send cancellation notification to employee
      if (existingRequest.status === 'approved') {
        try {
          const { NotificationService } = await import('../services/notification.service');
          const notificationService = new NotificationService();

          await notificationService.queueNotification(
            existingRequest.user_id,
            'leave_request_cancelled',
            {
              staff_name: existingRequest.user_name || 'Employee',
              leave_type: existingRequest.leave_type_name || 'Leave',
              start_date: existingRequest.start_date,
              end_date: existingRequest.end_date,
              days: existingRequest.days_requested,
              rejection_reason: cancellation_reason || 'Cancelled by user',
              company_name: process.env.APP_NAME || 'Our Company'
            }
          );

          console.log(`Cancellation notification sent to user ${existingRequest.user_id}`);
        } catch (notificationError) {
          console.error('Error sending cancellation notification:', notificationError);
          // Don't fail the request if notification fails
        }
      }

      return res.json({
        success: true,
        message: 'Leave request cancelled successfully',
        data: {
          leave_request_id: leaveRequestId,
          status: 'cancelled',
          days_refunded: existingRequest.status === 'approved' ? existingRequest.days_requested : 0,
          attendance_updated: existingRequest.status === 'approved'
        }
      });
    } catch (transactionError) {
      await connection.rollback();
      console.error('Transaction error during leave cancellation:', transactionError);
      throw transactionError;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('Cancel leave request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

export default router;
