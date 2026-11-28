"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteShiftException = exports.updateShiftException = exports.getShiftExceptionById = exports.getMyShiftExceptions = exports.getAllShiftExceptions = exports.createShiftException = void 0;
const shift_exception_model_1 = __importDefault(require("../models/shift-exception.model"));
const staff_model_1 = __importDefault(require("../models/staff.model"));
const branch_model_1 = __importDefault(require("../models/branch.model"));
const database_1 = require("../config/database");
const shift_scheduling_service_1 = require("../services/shift-scheduling.service");
class ShiftExceptionController {
    static async create(req, res) {
        try {
            const { user_id, exception_date, exception_type, new_start_time, new_end_time, new_break_duration_minutes, destination_branch_id, reason, is_recurring, day_of_week, end_date } = req.body;
            if (!user_id || !exception_date || !exception_type) {
                return res.status(400).json({
                    success: false,
                    message: 'user_id, exception_date, and exception_type are required'
                });
            }
            if (exception_type === 'branch_posting' && (!destination_branch_id || !new_start_time || !new_end_time)) {
                return res.status(400).json({
                    success: false,
                    message: 'Branch posting requires destination_branch_id, new_start_time, and new_end_time'
                });
            }
            if (exception_type === 'branch_posting' && !(await branch_model_1.default.findById(Number(destination_branch_id)))) {
                return res.status(400).json({ success: false, message: 'Destination branch was not found' });
            }
            if (exception_type === 'travel_excused' && (new_start_time || new_end_time)) {
                return res.status(400).json({
                    success: false,
                    message: 'Business travel is excused duty and does not use shift times or attendance punches'
                });
            }
            if (exception_type === 'site_work' && !String(reason || '').trim()) {
                return res.status(400).json({ success: false, message: 'Site work requires the approved site name or address for HR cross-checking' });
            }
            const staff = await staff_model_1.default.findByUserId(user_id);
            if (!staff) {
                return res.status(404).json({
                    success: false,
                    message: 'User not found or does not have a staff record'
                });
            }
            const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
            const exceptionDateString = String(exception_date).split('T')[0];
            const dayName = dayNames[new Date(`${exceptionDateString}T00:00:00Z`).getUTCDay()];
            const [calendarRows] = await database_1.pool.execute(`SELECT bwd.is_working_day, COALESCE(setype.allows_closed_day, 0) AS allows_closed_day
         FROM staff s
         LEFT JOIN branch_working_days bwd ON bwd.branch_id = s.branch_id AND bwd.day_of_week = ?
         LEFT JOIN shift_exception_types setype ON setype.code = ?
         WHERE s.user_id = ? LIMIT 1`, [dayName, exception_type, user_id]);
            if (calendarRows.length && !calendarRows[0].is_working_day && !calendarRows[0].allows_closed_day && exception_type !== 'day_off') {
                return res.status(409).json({
                    success: false,
                    message: `The staff member's home branch is closed on ${dayName}. This exception cannot create duty on that day. Use an approved branch posting for temporary work.`
                });
            }
            const currentUserId = req.currentUser?.id;
            if (currentUserId) {
                const adminStaff = await staff_model_1.default.findByUserId(currentUserId);
                if (adminStaff?.branch_id) {
                    const staffBranchId = staff.branch_id;
                    if (!staffBranchId || staffBranchId !== adminStaff.branch_id) {
                        return res.status(403).json({
                            success: false,
                            message: 'You can only create exceptions for staff in your branch'
                        });
                    }
                }
            }
            const exceptionData = {
                user_id,
                exception_date: new Date(exception_date),
                exception_type,
                destination_branch_id: destination_branch_id || null,
                new_start_time: new_start_time || null,
                new_end_time: new_end_time || null,
                new_break_duration_minutes: new_break_duration_minutes || 0,
                reason: reason || null,
                approved_by: req.currentUser?.id || null,
                approved_at: new Date(),
                created_by: req.currentUser?.id || user_id,
                status: 'active'
            };
            const newException = await shift_exception_model_1.default.create(exceptionData);
            try {
                await shift_scheduling_service_1.ShiftSchedulingService.processAttendanceForDate(newException.user_id, new Date(newException.exception_date));
            }
            catch (err) {
                console.error('Failed to re-process attendance after exception creation:', err);
            }
            return res.status(201).json({
                success: true,
                message: 'Shift exception created successfully',
                data: { exception: newException }
            });
        }
        catch (error) {
            console.error('Create shift exception error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
    static async getAll(req, res) {
        try {
            const { startDate, endDate, userId } = req.query;
            const currentUserId = req.currentUser?.id;
            let branchId = null;
            if (currentUserId) {
                const adminStaff = await staff_model_1.default.findByUserId(currentUserId);
                branchId = adminStaff?.branch_id || null;
            }
            let exceptions;
            const userIdNum = userId ? parseInt(userId) : undefined;
            if (branchId) {
                if (startDate && endDate) {
                    exceptions = await shift_exception_model_1.default.findByDateRangeByBranch(branchId, new Date(startDate), new Date(endDate), userIdNum);
                }
                else {
                    exceptions = await shift_exception_model_1.default.findAllByBranch(branchId, userIdNum);
                }
            }
            else if (userId) {
                const userIdNum = parseInt(userId);
                if (startDate && endDate) {
                    exceptions = await shift_exception_model_1.default.findByDateRange(userIdNum, new Date(startDate), new Date(endDate));
                }
                else {
                    exceptions = await shift_exception_model_1.default.findByUserId(userIdNum);
                }
            }
            else {
                exceptions = await shift_exception_model_1.default.findAll();
            }
            return res.status(200).json({
                success: true,
                data: { exceptions }
            });
        }
        catch (error) {
            console.error('Get all shift exceptions error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
    static async getMyShiftExceptions(req, res) {
        try {
            const userId = req.currentUser?.id;
            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: 'Unauthorized - User ID not found'
                });
            }
            const { pool } = await Promise.resolve().then(() => __importStar(require('../config/database')));
            const { startDate, endDate } = req.query;
            let exceptions;
            if (startDate && endDate) {
                const [rows] = await pool.execute(`SELECT * FROM shift_exceptions 
           WHERE user_id = ? 
           AND exception_date BETWEEN ? AND ? 
           AND status IN ('active', 'approved')
           ORDER BY exception_date DESC`, [userId, startDate, endDate]);
                exceptions = rows;
            }
            else {
                const [rows] = await pool.execute(`SELECT * FROM shift_exceptions 
           WHERE user_id = ? AND status IN ('active', 'approved')
           ORDER BY exception_date DESC`, [userId]);
                exceptions = rows;
            }
            return res.status(200).json({
                success: true,
                data: { exceptions }
            });
        }
        catch (error) {
            console.error('Get my shift exceptions error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
    static async getById(req, res) {
        try {
            const id = parseInt(req.params.id);
            const exception = await shift_exception_model_1.default.findById(id);
            if (!exception) {
                return res.status(404).json({
                    success: false,
                    message: 'Shift exception not found'
                });
            }
            return res.status(200).json({
                success: true,
                data: { exception }
            });
        }
        catch (error) {
            console.error('Get shift exception error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
    static async update(req, res) {
        try {
            const id = parseInt(req.params.id);
            const updateData = req.body;
            const existingException = await shift_exception_model_1.default.findById(id);
            if (!existingException) {
                return res.status(404).json({
                    success: false,
                    message: 'Shift exception not found'
                });
            }
            const currentUserId = req.currentUser?.id;
            if (currentUserId) {
                const adminStaff = await staff_model_1.default.findByUserId(currentUserId);
                if (adminStaff?.branch_id) {
                    const targetStaff = await staff_model_1.default.findByUserId(existingException.user_id);
                    if (!targetStaff || targetStaff.branch_id !== adminStaff.branch_id) {
                        return res.status(403).json({
                            success: false,
                            message: 'You can only update exceptions for staff in your branch'
                        });
                    }
                }
            }
            const updatedException = await shift_exception_model_1.default.update(id, updateData);
            const oldDateStr = existingException.exception_date instanceof Date
                ? existingException.exception_date.toISOString().split('T')[0]
                : String(existingException.exception_date).split('T')[0];
            const datesToProcess = new Set([oldDateStr]);
            if (updateData.exception_date) {
                const newDateStr = typeof updateData.exception_date === 'string'
                    ? updateData.exception_date.split('T')[0]
                    : updateData.exception_date.toISOString().split('T')[0];
                if (newDateStr !== oldDateStr) {
                    datesToProcess.add(newDateStr);
                }
            }
            for (const dateStr of datesToProcess) {
                try {
                    await shift_scheduling_service_1.ShiftSchedulingService.processAttendanceForDate(existingException.user_id, new Date(dateStr + 'T00:00:00Z'));
                }
                catch (err) {
                    console.error(`Failed to re-process attendance for user ${existingException.user_id} on ${dateStr}:`, err);
                }
            }
            return res.status(200).json({
                success: true,
                message: 'Shift exception updated successfully',
                data: { exception: updatedException }
            });
        }
        catch (error) {
            console.error('Update shift exception error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
    static async delete(req, res) {
        try {
            const id = parseInt(req.params.id);
            const existingException = await shift_exception_model_1.default.findById(id);
            if (!existingException) {
                return res.status(404).json({
                    success: false,
                    message: 'Shift exception not found'
                });
            }
            const currentUserId = req.currentUser?.id;
            if (currentUserId) {
                const adminStaff = await staff_model_1.default.findByUserId(currentUserId);
                if (adminStaff?.branch_id) {
                    const targetStaff = await staff_model_1.default.findByUserId(existingException.user_id);
                    if (!targetStaff || targetStaff.branch_id !== adminStaff.branch_id) {
                        return res.status(403).json({
                            success: false,
                            message: 'You can only delete exceptions for staff in your branch'
                        });
                    }
                }
            }
            await shift_exception_model_1.default.delete(id);
            try {
                await shift_scheduling_service_1.ShiftSchedulingService.processAttendanceForDate(existingException.user_id, new Date(existingException.exception_date));
            }
            catch (err) {
                console.error('Failed to re-process attendance after exception deletion:', err);
            }
            return res.status(200).json({
                success: true,
                message: 'Shift exception deleted successfully',
            });
        }
        catch (error) {
            console.error('Delete shift exception error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
}
exports.createShiftException = ShiftExceptionController.create, exports.getAllShiftExceptions = ShiftExceptionController.getAll, exports.getMyShiftExceptions = ShiftExceptionController.getMyShiftExceptions, exports.getShiftExceptionById = ShiftExceptionController.getById, exports.updateShiftException = ShiftExceptionController.update, exports.deleteShiftException = ShiftExceptionController.delete;
exports.default = ShiftExceptionController;
//# sourceMappingURL=shift-exception.controller.js.map