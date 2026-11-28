"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_middleware_1 = require("../middleware/auth.middleware");
const shift_exception_model_1 = __importDefault(require("../models/shift-exception.model"));
const shift_scheduling_service_1 = require("../services/shift-scheduling.service");
const database_1 = require("../config/database");
const router = (0, express_1.Router)();
router.post('/bulk', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('shift:create'), async (req, res) => {
    try {
        const { exceptions } = req.body;
        if (!exceptions || !Array.isArray(exceptions) || exceptions.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Exceptions array is required and must not be empty'
            });
        }
        console.log(`[Shift Exceptions] Creating ${exceptions.length} bulk exceptions`);
        const createdExceptions = [];
        const errors = [];
        for (const exc of exceptions) {
            try {
                if (!exc.user_id || !exc.exception_date || !exc.exception_type) {
                    errors.push({
                        exception: exc,
                        error: 'Missing required fields: user_id, exception_date, exception_type'
                    });
                    continue;
                }
                const validTypes = ['early_release', 'late_start', 'day_off', 'special_schedule', 'holiday_work', 'site_work', 'travel_excused', 'branch_posting'];
                if (!validTypes.includes(exc.exception_type)) {
                    errors.push({
                        exception: exc,
                        error: `Invalid exception type. Must be one of: ${validTypes.join(', ')}`
                    });
                    continue;
                }
                const dateKey = String(exc.exception_date).split('T')[0];
                const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
                const dayName = dayNames[new Date(`${dateKey}T00:00:00Z`).getUTCDay()];
                const [calendarRows] = await database_1.pool.execute(`SELECT bwd.is_working_day, COALESCE(st.allows_closed_day, 0) AS allows_closed_day
           FROM staff s
           LEFT JOIN branch_working_days bwd ON bwd.branch_id = s.branch_id AND bwd.day_of_week = ?
           LEFT JOIN shift_exception_types st ON st.code = ?
           WHERE s.user_id = ? LIMIT 1`, [dayName, exc.exception_type, exc.user_id]);
                if (calendarRows.length && !calendarRows[0].is_working_day && !calendarRows[0].allows_closed_day && exc.exception_type !== 'day_off') {
                    errors.push({ exception: exc, error: `Branch is closed on ${dayName}. Only an approved closed-day posting can schedule work.` });
                    continue;
                }
                if (['holiday_work', 'special_schedule', 'branch_posting'].includes(exc.exception_type)) {
                    if (!exc.new_start_time || !exc.new_end_time) {
                        errors.push({
                            exception: exc,
                            error: 'new_start_time and new_end_time are required for holiday_work and special_schedule'
                        });
                        continue;
                    }
                }
                const existing = await shift_exception_model_1.default.findByDate(exc.user_id, new Date(exc.exception_date));
                if (existing) {
                    errors.push({
                        exception: exc,
                        error: `Exception already exists for user ${exc.user_id} on ${exc.exception_date}`
                    });
                    continue;
                }
                const exceptionData = {
                    user_id: exc.user_id,
                    shift_assignment_id: exc.shift_assignment_id || null,
                    exception_date: new Date(exc.exception_date),
                    exception_type: exc.exception_type,
                    destination_branch_id: exc.destination_branch_id || null,
                    original_start_time: exc.original_start_time || null,
                    original_end_time: exc.original_end_time || null,
                    new_start_time: exc.new_start_time || null,
                    new_end_time: exc.new_end_time || null,
                    new_break_duration_minutes: exc.new_break_duration_minutes || 30,
                    reason: exc.reason || exc.notes || null,
                    approved_by: exc.approved_by || req.currentUser?.id,
                    approved_at: ['active', 'approved'].includes(exc.status || 'active') ? new Date() : null,
                    status: exc.status || 'active',
                    created_by: req.currentUser?.id || 1
                };
                if (exc.exception_type === 'branch_posting' && !exc.destination_branch_id) {
                    errors.push({ exception: exc, error: 'destination_branch_id is required for branch posting' });
                    continue;
                }
                if (exc.exception_type === 'site_work' && !String(exc.reason || exc.notes || '').trim()) {
                    errors.push({ exception: exc, error: 'Site work requires the approved site name or address for HR cross-checking' });
                    continue;
                }
                if (exc.exception_type === 'travel_excused' && (exc.new_start_time || exc.new_end_time)) {
                    errors.push({ exception: exc, error: 'Business travel is excused duty and does not use shift times or punches' });
                    continue;
                }
                const created = await shift_exception_model_1.default.create(exceptionData);
                createdExceptions.push(created);
                try {
                    await shift_scheduling_service_1.ShiftSchedulingService.processAttendanceForDate(exc.user_id, new Date(exc.exception_date));
                }
                catch (err) {
                    console.error(`Failed to re-process attendance for user ${exc.user_id} on ${exc.exception_date}:`, err);
                }
            }
            catch (error) {
                console.error('[Shift Exceptions] Error creating exception:', error);
                errors.push({
                    exception: exc,
                    error: error.message || 'Failed to create exception'
                });
            }
        }
        if (createdExceptions.length === 0 && errors.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'Failed to create any exceptions',
                data: { errors }
            });
        }
        return res.status(201).json({
            success: true,
            message: `Created ${createdExceptions.length} exception(s) successfully`,
            data: {
                created: createdExceptions.length,
                failed: errors.length,
                exceptions: createdExceptions,
                errors: errors.length > 0 ? errors : undefined
            }
        });
    }
    catch (error) {
        console.error('[Shift Exceptions] Bulk create error:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
});
router.post('/bulk/holiday', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('shift:create'), async (req, res) => {
    try {
        const { holiday_id, date, staff_ids, work_start_time, work_end_time, reason } = req.body;
        if (!date || !staff_ids || !Array.isArray(staff_ids) || staff_ids.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'date, staff_ids array, work_start_time, and work_end_time are required'
            });
        }
        if (!work_start_time || !work_end_time) {
            return res.status(400).json({
                success: false,
                message: 'work_start_time and work_end_time are required for holiday work'
            });
        }
        console.log(`[Shift Exceptions] Creating holiday exceptions for ${staff_ids.length} staff on ${date}`);
        const exceptions = staff_ids.map((userId) => ({
            user_id: userId,
            exception_date: date,
            exception_type: 'holiday_work',
            new_start_time: work_start_time,
            new_end_time: work_end_time,
            new_break_duration_minutes: 30,
            reason: reason || (holiday_id ? `Holiday duty (Holiday ID: ${holiday_id})` : 'Holiday work'),
            status: 'active'
        }));
        const bulkResponse = await createBulkExceptions(exceptions, req.currentUser?.id);
        return res.status(201).json({
            success: true,
            message: `Created ${bulkResponse.created} holiday exception(s) successfully`,
            data: bulkResponse
        });
    }
    catch (error) {
        console.error('[Shift Exceptions] Holiday bulk create error:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
});
async function createBulkExceptions(exceptions, createdBy) {
    const createdExceptions = [];
    const errors = [];
    for (const exc of exceptions) {
        try {
            const exceptionData = {
                user_id: exc.user_id,
                shift_assignment_id: exc.shift_assignment_id || null,
                exception_date: new Date(exc.exception_date),
                exception_type: exc.exception_type,
                original_start_time: exc.original_start_time || null,
                original_end_time: exc.original_end_time || null,
                new_start_time: exc.new_start_time || null,
                new_end_time: exc.new_end_time || null,
                new_break_duration_minutes: exc.new_break_duration_minutes || 30,
                reason: exc.reason || null,
                approved_by: createdBy,
                approved_at: ['active', 'approved'].includes(exc.status || 'active') ? new Date() : null,
                status: exc.status || 'active',
                created_by: createdBy || 1
            };
            const created = await shift_exception_model_1.default.create(exceptionData);
            createdExceptions.push(created);
            try {
                await shift_scheduling_service_1.ShiftSchedulingService.processAttendanceForDate(exc.user_id, new Date(exc.exception_date));
            }
            catch (err) {
                console.error(`Failed to re-process attendance for user ${exc.user_id} on ${exc.exception_date}:`, err);
            }
        }
        catch (error) {
            errors.push({
                exception: exc,
                error: error.message || 'Failed to create exception'
            });
        }
    }
    return {
        created: createdExceptions.length,
        failed: errors.length,
        exceptions: createdExceptions,
        errors: errors.length > 0 ? errors : undefined
    };
}
exports.default = router;
//# sourceMappingURL=shift-exception-bulk.route.js.map