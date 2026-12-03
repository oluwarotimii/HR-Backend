import { Router, Request, Response } from 'express';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import AttendanceModel from '../models/attendance.model';
import { ShiftSchedulingService } from '../services/shift-scheduling.service';
import HolidayModel from '../models/holiday.model';
import AttendanceLocationModel from '../models/attendance-location.model';
import BranchModel from '../models/branch.model';
import StaffModel from '../models/staff.model';
import { pool } from '../config/database';

const router = Router();

// POST /api/attendance/manual - Manually create attendance record (for admin use)
router.post('/manual', authenticateJWT, checkPermission('attendance:manage'), async (req: Request, res: Response) => {
  try {
    const { date, check_in_time, check_out_time, status, location_coordinates, location_address, notes,
      override_non_working_day, override_reason } = req.body;
    const userId = req.currentUser?.id;
    const requestingUserId = req.body.user_id || userId; // Allow admin to create for other users

    if (!userId || !Number.isInteger(Number(requestingUserId)) || Number(requestingUserId) < 1) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized: No user information'
      });
    }

    // Validate required fields
    if (!date) {
      return res.status(400).json({
        success: false,
        message: 'Date is required'
      });
    }

    const dateMatch = String(date).match(/^\d{4}-\d{2}-\d{2}$/);
    const [inputYear, inputMonth, inputDay] = dateMatch ? String(date).split('-').map(Number) : [];
    const parsedDate = dateMatch ? new Date(inputYear, inputMonth - 1, inputDay, 12, 0, 0, 0) : new Date(NaN);
    if (!dateMatch || Number.isNaN(parsedDate.getTime()) || parsedDate.getFullYear() !== inputYear || parsedDate.getMonth() !== inputMonth - 1 || parsedDate.getDate() !== inputDay) {
      return res.status(400).json({ success: false, message: 'Date must use YYYY-MM-DD format.' });
    }

    const staffRecord = await StaffModel.findByUserId(Number(requestingUserId));
    if (!staffRecord) {
      return res.status(404).json({ success: false, message: 'Staff record not found for user' });
    }
    const branchId = Number(staffRecord.branch_id);
    if (!branchId) {
      return res.status(400).json({ success: false, message: 'Staff record does not have a branch assigned' });
    }
    const managerBranchId = Number(req.currentUser?.branch_id);
    const isCentralAttendanceAdmin = [1, 3].includes(Number(req.currentUser?.role_id));
    if (!isCentralAttendanceAdmin && (!managerBranchId || branchId !== managerBranchId)) {
      return res.status(403).json({ success: false, message: 'You can only add attendance records for staff in your assigned branch.' });
    }

    const workingStatuses = ['present', 'late', 'half_day', 'early_departure'];
    const workingStatusRequested = workingStatuses.includes(String(status));
    const effectiveSchedule = await ShiftSchedulingService.getEffectiveScheduleForDate(Number(requestingUserId), parsedDate);
    const holidayExists = await HolidayModel.isHoliday(parsedDate);
    const isHoliday = effectiveSchedule?.schedule_type === 'holiday'
      || (holidayExists && !effectiveSchedule?.start_time);
    const isApprovedLeave = effectiveSchedule?.schedule_type === 'leave';
    const isClosedDay = !effectiveSchedule || !effectiveSchedule.start_time || !effectiveSchedule.end_time;
    const needsOverride = workingStatusRequested && (isHoliday || isApprovedLeave || isClosedDay);
    if (needsOverride && !override_non_working_day) {
      const scheduleType = isHoliday ? 'holiday' : isApprovedLeave ? 'leave' : 'non_working_day';
      return res.status(409).json({
        success: false,
        requires_override: true,
        schedule_type: scheduleType,
        message: `This date is ${scheduleType === 'non_working_day' ? (effectiveSchedule?.schedule_note || 'a non-working day') : scheduleType}. Add a reason to confirm the attendance override.`
      });
    }
    if (needsOverride && !String(override_reason || '').trim()) {
      return res.status(400).json({ success: false, message: 'A reason is required to override a non-working day, holiday, or approved leave.' });
    }

    // Check if user has already marked attendance for this date
    const existingAttendance = await AttendanceModel.findByUserIdAndDate(Number(requestingUserId), parsedDate);
    if (existingAttendance) {
      return res.status(409).json({
        success: false,
        message: 'Attendance already marked for this date'
      });
    }

    // Check if it's a holiday
    if (isHoliday && !(workingStatusRequested && override_non_working_day)) {
      // For holidays, mark attendance as holiday regardless
      const attendanceData = {
        user_id: requestingUserId,
        date: parsedDate,
        status: 'holiday' as const,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: 'Holiday - no attendance required'
      };

      const newAttendance = await AttendanceModel.create(attendanceData);

      return res.status(201).json({
        success: true,
        message: 'Holiday attendance recorded successfully',
        data: { attendance: newAttendance }
      });
    }

    // Check if user has approved leave on this date
    const [leaveHistoryRows] = await pool.execute(
      `SELECT id, start_date, end_date FROM leave_history WHERE user_id = ? AND ? BETWEEN start_date AND end_date`,
      [requestingUserId, date]
    ) as [any[], any];

    if ((leaveHistoryRows as any[]).length > 0 && !(workingStatusRequested && override_non_working_day)) {
      // For approved leave, mark attendance as leave regardless
      const attendanceData = {
        user_id: requestingUserId,
        date: parsedDate,
        status: 'leave' as const,
        check_in_time: null,
        check_out_time: null,
        location_coordinates: null,
        location_verified: false,
        location_address: null,
        notes: 'On approved leave'
      };

      const newAttendance = await AttendanceModel.create(attendanceData);

      return res.status(201).json({
        success: true,
        message: 'Leave attendance recorded successfully',
        data: { attendance: newAttendance }
      });
    }

    const branch = await BranchModel.findById(branchId);
    if (!branch) {
      return res.status(404).json({
        success: false,
        message: 'Branch not found for staff'
      });
    }

    // Get attendance settings for this branch
    let gracePeriodMinutes = 0;
    try {
      const [branchSettings] = await pool.execute(
        `SELECT * FROM attendance_settings WHERE branch_id = ?`,
        [branchId]
      ) as [any[], any];

      if (branchSettings && branchSettings.length > 0) {
        gracePeriodMinutes = branchSettings[0].grace_period_minutes || 0;
      }
    } catch {
      // Table may not exist yet, use defaults
      console.log('Using default attendance settings (table may not exist)');
    }

    let locationVerified = false;
    let attendanceStatus: 'present' | 'absent' | 'late' | 'half_day' | 'leave' | 'holiday' = status || 'absent';

    // Handle location verification based on attendance mode
    if (branch.attendance_mode === 'branch_based' && location_coordinates) {
      // Verify user is at their assigned branch
      if (branch.location_coordinates) {
        const branchCoords = branch.location_coordinates.match(/POINT\(([-+]?\d*\.\d+) ([-+]?\d*\.\d+)\)/);
        if (branchCoords) {
          const branchLng = parseFloat(branchCoords[1]);
          const branchLat = parseFloat(branchCoords[2]);

          const locationPoint = typeof location_coordinates === 'string'
            ? location_coordinates
            : location_coordinates && typeof location_coordinates === 'object'
              ? `POINT(${location_coordinates.longitude} ${location_coordinates.latitude})`
              : '';
          const userCoords = locationPoint.match(/POINT\(([-+]?\d*\.?\d+) ([-+]?\d*\.?\d+)\)/);
          if (userCoords) {
            const userLng = parseFloat(userCoords[1]);
            const userLat = parseFloat(userCoords[2]);

            // Calculate distance between user and branch (simplified)
            const distance = Math.sqrt(Math.pow(userLng - branchLng, 2) + Math.pow(userLat - branchLat, 2)) * 111000; // Approximate km to meters
            const radius = branch.location_radius_meters || 100;

            if (distance <= radius) {
              locationVerified = true;
            }
          }
        }
      }
    } else if (branch.attendance_mode === 'multiple_locations' && location_coordinates) {
      // Verify user is at one of the approved locations
      const nearbyLocations = await AttendanceLocationModel.getLocationsNearby(
        parseFloat(location_coordinates.latitude),
        parseFloat(location_coordinates.longitude),
        branch.location_radius_meters || 100
      );

      if (nearbyLocations.length > 0) {
        locationVerified = true;
      }
    }

    // Determine status based on check-in time vs shift time if not provided
    // This is a redundant pre-check; updateAttendanceWithScheduleInfo below
    // does the authoritative late determination. Keep as fallback for the initial status.
    if (!status) {
      if (check_in_time) {
        attendanceStatus = 'present';
      }
    }

    // Create attendance record
    const attendanceData = {
      user_id: requestingUserId,
      date: parsedDate,
      status: attendanceStatus,
      check_in_time: check_in_time || null,
      check_out_time: check_out_time || null,
      location_coordinates: location_coordinates ? (typeof location_coordinates === 'string'
        ? location_coordinates
        : `POINT(${location_coordinates.longitude} ${location_coordinates.latitude})`) : null,
      location_verified: locationVerified,
      location_address: location_address || null,
      notes: [notes, needsOverride ? `Attendance override: ${String(override_reason).trim()}` : ''].filter(Boolean).join('\n') || null
    };

    const newAttendance = await AttendanceModel.create(attendanceData);

    // Update attendance with shift schedule information
    try {
      await ShiftSchedulingService.updateAttendanceWithScheduleInfo(
        newAttendance.id,
        requestingUserId,
        parsedDate,
        gracePeriodMinutes
      );
    } catch (shiftError) {
      console.error('Failed to update attendance with shift info:', shiftError);
      // Don't fail the attendance creation if shift update fails
    }

    return res.status(201).json({
      success: true,
      message: 'Attendance marked successfully',
      data: { attendance: newAttendance }
    });
  } catch (error) {
    console.error('Mark attendance error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

export default router;
