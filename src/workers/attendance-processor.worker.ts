import { pool } from '../config/database';
import AttendanceModel from '../models/attendance.model';
import LeaveHistoryModel from '../models/leave-history.model';
import { ShiftSchedulingService } from '../services/shift-scheduling.service';
import { getBranchLocalClock } from '../utils/branch-timezone.util';

/**
 * Attendance Processor Worker
 * This worker processes attendance for all staff members for the previous day
 * It runs continuously, checking every minute for branch-specific auto-mark times
 */

class AttendanceProcessorWorker {
  private static isRunning = false;
  private static lastCheckTime: Date | null = null;
  private static processedBranchDates = new Set<string>();

  /**
   * Process attendance for all staff members for a specific date
   */
  static async processAttendanceForDate(date: Date, branchId?: number) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const dateStr = `${year}-${month}-${day}`;
    const logPrefix = branchId ? `[Branch ${branchId}]` : '[All Branches]';
    
    console.log(`${logPrefix} Starting attendance processing for date: ${dateStr}`);

    try {
      // Build query based on whether we're processing for a specific branch or all
      let query = `
        SELECT s.user_id, s.branch_id 
        FROM staff s
        JOIN users u ON s.user_id = u.id
        WHERE s.status IN ('active', 'on_leave') AND u.status = 'active'
      `;
      const params: any[] = [];

      if (branchId) {
        query += ' AND s.branch_id = ?';
        params.push(branchId);
      }

      const [staffResults] = await pool.execute(query, params) as [any[], any];

      const userIds = staffResults.map((staff: any) => staff.user_id);
      console.log(`${logPrefix} Processing attendance for ${userIds.length} active staff members`);

      // Process attendance for each user individually
      let absentProcessedCount = 0;
      let leaveProcessedCount = 0;
      let holidayProcessedCount = 0;
      let excusedProcessedCount = 0;
      let skippedCount = 0;

      for (const userId of userIds) {
        const outcome = await this.processAttendanceForUser(userId, date);
        switch (outcome) {
          case 'skipped': skippedCount++; break;
          case 'holiday': holidayProcessedCount++; break;
          case 'excused': excusedProcessedCount++; break;
          case 'leave': leaveProcessedCount++; break;
          case 'weekend': case 'off': skippedCount++; break; // count off-days as skipped for summary
          case 'absent': absentProcessedCount++; break;
        }
      }

      const result = {
        processed: absentProcessedCount + leaveProcessedCount + holidayProcessedCount + excusedProcessedCount + skippedCount,
        absent: absentProcessedCount,
        leave: leaveProcessedCount,
        excused: excusedProcessedCount,
        skipped: skippedCount
      };

      console.log(`${logPrefix} Attendance processing completed for ${dateStr}`);
      console.log(`${logPrefix} - Absent marked: ${absentProcessedCount}`);
      console.log(`${logPrefix} - Leave marked: ${leaveProcessedCount}`);
      console.log(`${logPrefix} - Excused duty marked: ${excusedProcessedCount}`);
      console.log(`${logPrefix} - Skipped (already processed or no shift): ${skippedCount}`);

      return result;

    } catch (error) {
      console.error(`${logPrefix} Error processing attendance:`, error);
      throw error;
    }
  }

  /**
   * Decide and record what a single user's attendance status should be for a
   * date with no existing record and no check-in — holiday, leave, weekend/off,
   * or absent. This is the ONE place that decision gets made; every endpoint
   * that processes attendance (the auto-mark cron here, and the manual
   * "Process Attendance" admin action in attendance-process.route.ts) must call
   * this instead of re-implementing the same logic separately. That duplication
   * is exactly how the manual endpoint drifted out of sync and kept marking
   * people 'absent' on weekends/off days after the scheduling logic was fixed
   * here but not there.
   */
  static async processAttendanceForUser(
    userId: number,
    date: Date
  ): Promise<'skipped' | 'holiday' | 'leave' | 'weekend' | 'off' | 'absent' | 'excused'> {
    const existingAttendance = await AttendanceModel.findByUserIdAndDate(userId, date);
    if (existingAttendance) {
      return 'skipped';
    }

    // Get user's effective schedule for this date using the shift scheduling
    // system. This handles exceptions, holidays, and branch defaults.
    const effectiveSchedule = await ShiftSchedulingService.getEffectiveScheduleForDate(userId, date);

    if (effectiveSchedule && effectiveSchedule.schedule_type === 'holiday') {
      await AttendanceModel.create({
        user_id: userId,
        date: date,
        status: 'holiday' as const,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: effectiveSchedule.schedule_note
      });
      return 'holiday';
    }

    // Approved travel is excused duty: record the approval for audit, but do
    // not fabricate check-in/out punches or mark the employee absent.
    if (effectiveSchedule?.schedule_type === 'excused_travel') {
      await AttendanceModel.create({
        user_id: userId,
        date,
        status: 'excused' as any,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: effectiveSchedule.schedule_note,
        shift_exception_id: effectiveSchedule.exception_id || null
      });
      return 'excused';
    }

    // Check if user has approved leave on this date
    const leaveHistory = await LeaveHistoryModel.findByUserIdAndDateRange(userId, date, date);
    const activeApprovedLeave = leaveHistory.filter(leave => leave.status === 'approved');
    if (activeApprovedLeave.length > 0) {
      await AttendanceModel.create({
        user_id: userId,
        date: date,
        status: 'leave' as any,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: 'On approved leave'
      });
      return 'leave';
    }

    const [leaveRequests]: any = await pool.execute(
      `SELECT * FROM leave_requests WHERE user_id = ? AND ? BETWEEN start_date AND end_date AND status = 'approved' AND (cancelled_by IS NULL OR cancelled_at IS NULL)`,
      [userId, date]
    );
    if (leaveRequests.length > 0) {
      await AttendanceModel.create({
        user_id: userId,
        date: date,
        status: 'leave' as any,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: 'On approved leave'
      });
      return 'leave';
    }

    // If no schedule is defined for this user on this date, it's a weekend or off day
    if (!effectiveSchedule || !effectiveSchedule.start_time || !effectiveSchedule.end_time) {
      const isWeekend = date.getDay() === 0 || date.getDay() === 6;
      const status = isWeekend ? 'weekend' : 'off';
      const notes = effectiveSchedule?.schedule_note || (isWeekend ? 'Weekend' : 'Off day');

      await AttendanceModel.create({
        user_id: userId,
        date: date,
        status: status as any,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: notes
      });
      return status;
    }

    // A valid working schedule exists but no check-in time was recorded
    await AttendanceModel.create({
      user_id: userId,
      date: date,
      status: 'absent' as any,
      check_in_time: null,
      check_out_time: null,
      location_coordinates: null,
      location_verified: false,
      location_address: null,
        notes: 'Scheduled shift but no check-in recorded',
        shift_exception_id: effectiveSchedule.exception_id || null,
        worked_branch_id: effectiveSchedule.destination_branch_id || undefined
    });
    return 'absent';
  }

  /**
   * Process attendance for yesterday
   */
  static async processYesterdayAttendance() {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1); // Set to yesterday

    // Set time to 00:00:00 to get the start of the day
    yesterday.setHours(0, 0, 0, 0);

    return await this.processAttendanceForDate(yesterday);
  }

  /**
   * Process attendance for today
   */
  static async processTodayAttendance() {
    const today = new Date();
    // Set time to 00:00:00 to get the start of the day
    today.setHours(0, 0, 0, 0);

    return await this.processAttendanceForDate(today);
  }

  /**
   * Check and run auto-mark for branches whose scheduled time has arrived
   * Called every minute by the main loop
   */
  static async checkAndRunAutoMark() {
    if (this.isRunning) {
      console.log('[Auto-Mark] Already running, skipping this check');
      return;
    }

    try {
      this.isRunning = true;
      const now = new Date();
      
      // Evaluate the schedule in each branch's own timezone. Comparing every
      // branch to the server clock can mark attendance against yesterday/today
      // incorrectly when a deployment or branch uses a different timezone.
      const [branches]: any = await pool.execute(`
        SELECT id, name, code, auto_mark_absent_time, auto_mark_absent_timezone
        FROM branches
        WHERE auto_mark_absent_enabled = TRUE
      `);

      const dueBranches = branches.flatMap((branch: any) => {
        const timezone = branch.auto_mark_absent_timezone || 'Africa/Lagos';
        try {
          const localClock = getBranchLocalClock(now, timezone);
          const scheduledTime = String(branch.auto_mark_absent_time || '').slice(0, 5);
          return localClock.time === scheduledTime ? [{ branch, ...localClock }] : [];
        } catch (error) {
          console.error(`[Auto-Mark] Invalid timezone for branch ${branch.name}: ${timezone}`, error);
          return [];
        }
      });

      if (dueBranches.length === 0) {
        this.isRunning = false;
        return;
      }

      console.log(`[Auto-Mark] Found ${dueBranches.length} branch(es) scheduled for auto-mark`);

      for (const due of dueBranches) {
        const { branch, date: todayStr } = due;
        const branchKey = `${branch.id}-${todayStr}`;
        
        // Skip if this branch was already processed for today
        if (this.processedBranchDates.has(branchKey)) {
          console.log(`[Auto-Mark] Branch ${branch.name} already processed for ${todayStr}, skipping`);
          continue;
        }

        try {
          console.log(`[Auto-Mark] Processing branch: ${branch.name} (${branch.code})`);

          // Process today's attendance for this branch
          const [year, month, day] = todayStr.split('-').map(Number);
          // A local-noon Date preserves the branch calendar date when the
          // worker's server timezone differs from the branch timezone.
          const today = new Date(year, month - 1, day, 12, 0, 0, 0);

          const result = await this.processAttendanceForDate(today, branch.id);

          // Lock the attendance immediately after processing
          await this.lockAttendanceForDate(branch.id, today, 1, 'Auto-mark absent');

          // Mark this branch as processed for today
          this.processedBranchDates.add(branchKey);

          console.log(`[Auto-Mark] Completed for ${branch.name}: ${result.absent} marked absent`);
        } catch (error) {
          console.error(`[Auto-Mark] Error processing branch ${branch.name}:`, error);
        }
      }

      this.lastCheckTime = now;

      // Clean up old keys from the set periodically (e.g., keys not from today)
      if (this.processedBranchDates.size > 1000) {
        // This is only a short-lived in-memory guard; attendance record
        // existence is the durable idempotency check. Clear the cache once
        // it grows rather than assuming every branch shares a calendar date.
        this.processedBranchDates.clear();
      }

    } catch (error) {
      console.error('[Auto-Mark] Error:', error);
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Lock attendance for a specific branch and date
   */
  static async lockAttendanceForDate(branchId: number, date: Date, lockedBy: number, reason?: string) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const dateStr = `${year}-${month}-${day}`;

    try {
      // Lock all attendance records for that branch/date
      const [result]: any = await pool.execute(`
        UPDATE attendance a
        JOIN staff s ON a.user_id = s.user_id
        SET
          a.is_locked = TRUE,
          a.locked_at = NOW(),
          a.locked_by = ?,
          a.lock_reason = ?
        WHERE s.branch_id = ?
          AND a.date = ?
          AND a.is_locked = FALSE
      `, [lockedBy, reason || 'Auto-lock', branchId, dateStr]);

      // Update branch lock date
      await pool.execute(`
        UPDATE branches
        SET attendance_lock_date = LEAST(IFNULL(attendance_lock_date, ?), ?)
        WHERE id = ?
      `, [dateStr, dateStr, branchId]);

      // Log the action
      await pool.execute(`
        INSERT INTO attendance_lock_log
          (branch_id, lock_date, locked_by, reason, attendance_count)
        VALUES (?, ?, ?, ?, ?)
      `, [branchId, dateStr, lockedBy, reason || 'Auto-lock', result.affectedRows]);

      console.log(`[Lock] Locked ${result.affectedRows} attendance records for branch ${branchId} on ${dateStr}`);
      
      return { lockedCount: result.affectedRows };
    } catch (error) {
      console.error(`[Lock] Error locking attendance for branch ${branchId}:`, error);
      throw error;
    }
  }

  /**
   * Start the attendance processor worker
   * This runs continuously, checking every minute for branch-specific auto-mark times
   */
  static async start() {
    console.log('Starting Attendance Processor Worker...');

    // Process yesterday's attendance immediately on startup
    try {
      await this.processYesterdayAttendance();
      console.log('Initial yesterday attendance processing completed');
    } catch (error) {
      console.error('Error in initial yesterday attendance processing:', error);
    }

    // Start the minute-by-minute check for auto-mark times
    console.log('[Auto-Mark] Starting minute-by-minute check...');
    setInterval(async () => {
      try {
        await this.checkAndRunAutoMark();
      } catch (error) {
        console.error('[Auto-Mark] Error in check:', error);
      }
    }, 60 * 1000); // Every minute

    console.log('[Auto-Mark] Scheduler started (checks every minute)');
    console.log('[Auto-Mark] Worker is now running. Configure branch auto-mark times in settings.');
  }

  /**
   * Get worker status
   */
  static getStatus() {
    return {
      isRunning: this.isRunning,
      lastCheckTime: this.lastCheckTime,
      processedBranchDates: Array.from(this.processedBranchDates)
    };
  }
}

export default AttendanceProcessorWorker;
