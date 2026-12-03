"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const database_1 = require("../config/database");
const attendance_model_1 = __importDefault(require("../models/attendance.model"));
const leave_history_model_1 = __importDefault(require("../models/leave-history.model"));
const shift_scheduling_service_1 = require("../services/shift-scheduling.service");
const branch_timezone_util_1 = require("../utils/branch-timezone.util");
class AttendanceProcessorWorker {
    static isRunning = false;
    static lastCheckTime = null;
    static processedBranchDates = new Set();
    static async processAttendanceForDate(date, branchId) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        const logPrefix = branchId ? `[Branch ${branchId}]` : '[All Branches]';
        console.log(`${logPrefix} Starting attendance processing for date: ${dateStr}`);
        try {
            let query = `
        SELECT s.user_id, s.branch_id 
        FROM staff s
        JOIN users u ON s.user_id = u.id
        WHERE s.status IN ('active', 'on_leave') AND u.status = 'active'
      `;
            const params = [];
            if (branchId) {
                query += ' AND s.branch_id = ?';
                params.push(branchId);
            }
            const [staffResults] = await database_1.pool.execute(query, params);
            const userIds = staffResults.map((staff) => staff.user_id);
            console.log(`${logPrefix} Processing attendance for ${userIds.length} active staff members`);
            let absentProcessedCount = 0;
            let leaveProcessedCount = 0;
            let holidayProcessedCount = 0;
            let excusedProcessedCount = 0;
            let skippedCount = 0;
            for (const userId of userIds) {
                const outcome = await this.processAttendanceForUser(userId, date);
                switch (outcome) {
                    case 'skipped':
                        skippedCount++;
                        break;
                    case 'holiday':
                        holidayProcessedCount++;
                        break;
                    case 'excused':
                        excusedProcessedCount++;
                        break;
                    case 'leave':
                        leaveProcessedCount++;
                        break;
                    case 'weekend':
                    case 'off':
                        skippedCount++;
                        break;
                    case 'absent':
                        absentProcessedCount++;
                        break;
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
        }
        catch (error) {
            console.error(`${logPrefix} Error processing attendance:`, error);
            throw error;
        }
    }
    static async processAttendanceForUser(userId, date) {
        const existingAttendance = await attendance_model_1.default.findByUserIdAndDate(userId, date);
        if (existingAttendance) {
            return 'skipped';
        }
        const effectiveSchedule = await shift_scheduling_service_1.ShiftSchedulingService.getEffectiveScheduleForDate(userId, date);
        if (effectiveSchedule && effectiveSchedule.schedule_type === 'holiday') {
            await attendance_model_1.default.create({
                user_id: userId,
                date: date,
                status: 'holiday',
                check_in_time: null,
                check_out_time: null,
                location_coordinates: null,
                location_verified: false,
                location_address: null,
                notes: effectiveSchedule.schedule_note
            });
            return 'holiday';
        }
        if (effectiveSchedule?.schedule_type === 'excused_travel') {
            await attendance_model_1.default.create({
                user_id: userId,
                date,
                status: 'excused',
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
        const leaveHistory = await leave_history_model_1.default.findByUserIdAndDateRange(userId, date, date);
        const activeApprovedLeave = leaveHistory.filter(leave => leave.status === 'approved');
        if (activeApprovedLeave.length > 0) {
            await attendance_model_1.default.create({
                user_id: userId,
                date: date,
                status: 'leave',
                check_in_time: null,
                check_out_time: null,
                location_coordinates: null,
                location_verified: false,
                location_address: null,
                notes: 'On approved leave'
            });
            return 'leave';
        }
        const [leaveRequests] = await database_1.pool.execute(`SELECT * FROM leave_requests WHERE user_id = ? AND ? BETWEEN start_date AND end_date AND status = 'approved' AND (cancelled_by IS NULL OR cancelled_at IS NULL)`, [userId, date]);
        if (leaveRequests.length > 0) {
            await attendance_model_1.default.create({
                user_id: userId,
                date: date,
                status: 'leave',
                check_in_time: null,
                check_out_time: null,
                location_coordinates: null,
                location_verified: false,
                location_address: null,
                notes: 'On approved leave'
            });
            return 'leave';
        }
        if (!effectiveSchedule || !effectiveSchedule.start_time || !effectiveSchedule.end_time) {
            const isWeekend = date.getDay() === 0 || date.getDay() === 6;
            const status = isWeekend ? 'weekend' : 'off';
            const notes = effectiveSchedule?.schedule_note || (isWeekend ? 'Weekend' : 'Off day');
            await attendance_model_1.default.create({
                user_id: userId,
                date: date,
                status: status,
                check_in_time: null,
                check_out_time: null,
                location_coordinates: null,
                location_verified: false,
                location_address: null,
                notes: notes
            });
            return status;
        }
        await attendance_model_1.default.create({
            user_id: userId,
            date: date,
            status: 'absent',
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
    static async processYesterdayAttendance() {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        yesterday.setHours(0, 0, 0, 0);
        return await this.processAttendanceForDate(yesterday);
    }
    static async processTodayAttendance() {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return await this.processAttendanceForDate(today);
    }
    static async checkAndRunAutoMark() {
        if (this.isRunning) {
            console.log('[Auto-Mark] Already running, skipping this check');
            return;
        }
        try {
            this.isRunning = true;
            const now = new Date();
            const [branches] = await database_1.pool.execute(`
        SELECT id, name, code, auto_mark_absent_time, auto_mark_absent_timezone
        FROM branches
        WHERE auto_mark_absent_enabled = TRUE
      `);
            const dueBranches = branches.flatMap((branch) => {
                const timezone = branch.auto_mark_absent_timezone || 'Africa/Lagos';
                try {
                    const localClock = (0, branch_timezone_util_1.getBranchLocalClock)(now, timezone);
                    const scheduledTime = String(branch.auto_mark_absent_time || '').slice(0, 5);
                    return localClock.time === scheduledTime ? [{ branch, ...localClock }] : [];
                }
                catch (error) {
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
                if (this.processedBranchDates.has(branchKey)) {
                    console.log(`[Auto-Mark] Branch ${branch.name} already processed for ${todayStr}, skipping`);
                    continue;
                }
                try {
                    console.log(`[Auto-Mark] Processing branch: ${branch.name} (${branch.code})`);
                    const [year, month, day] = todayStr.split('-').map(Number);
                    const today = new Date(year, month - 1, day, 12, 0, 0, 0);
                    const result = await this.processAttendanceForDate(today, branch.id);
                    await this.lockAttendanceForDate(branch.id, today, 1, 'Auto-mark absent');
                    this.processedBranchDates.add(branchKey);
                    console.log(`[Auto-Mark] Completed for ${branch.name}: ${result.absent} marked absent`);
                }
                catch (error) {
                    console.error(`[Auto-Mark] Error processing branch ${branch.name}:`, error);
                }
            }
            this.lastCheckTime = now;
            if (this.processedBranchDates.size > 1000) {
                this.processedBranchDates.clear();
            }
        }
        catch (error) {
            console.error('[Auto-Mark] Error:', error);
        }
        finally {
            this.isRunning = false;
        }
    }
    static async lockAttendanceForDate(branchId, date, lockedBy, reason) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        try {
            const [result] = await database_1.pool.execute(`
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
            await database_1.pool.execute(`
        UPDATE branches
        SET attendance_lock_date = LEAST(IFNULL(attendance_lock_date, ?), ?)
        WHERE id = ?
      `, [dateStr, dateStr, branchId]);
            await database_1.pool.execute(`
        INSERT INTO attendance_lock_log
          (branch_id, lock_date, locked_by, reason, attendance_count)
        VALUES (?, ?, ?, ?, ?)
      `, [branchId, dateStr, lockedBy, reason || 'Auto-lock', result.affectedRows]);
            console.log(`[Lock] Locked ${result.affectedRows} attendance records for branch ${branchId} on ${dateStr}`);
            return { lockedCount: result.affectedRows };
        }
        catch (error) {
            console.error(`[Lock] Error locking attendance for branch ${branchId}:`, error);
            throw error;
        }
    }
    static async start() {
        console.log('Starting Attendance Processor Worker...');
        try {
            await this.processYesterdayAttendance();
            console.log('Initial yesterday attendance processing completed');
        }
        catch (error) {
            console.error('Error in initial yesterday attendance processing:', error);
        }
        console.log('[Auto-Mark] Starting minute-by-minute check...');
        setInterval(async () => {
            try {
                await this.checkAndRunAutoMark();
            }
            catch (error) {
                console.error('[Auto-Mark] Error in check:', error);
            }
        }, 60 * 1000);
        console.log('[Auto-Mark] Scheduler started (checks every minute)');
        console.log('[Auto-Mark] Worker is now running. Configure branch auto-mark times in settings.');
    }
    static getStatus() {
        return {
            isRunning: this.isRunning,
            lastCheckTime: this.lastCheckTime,
            processedBranchDates: Array.from(this.processedBranchDates)
        };
    }
}
exports.default = AttendanceProcessorWorker;
//# sourceMappingURL=attendance-processor.worker.js.map