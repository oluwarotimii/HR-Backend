export declare class ShiftSchedulingService {
    static isLastSaturdayOfMonth(date: Date): boolean;
    static getLastSaturdayResumptionTime(): Promise<string | null>;
    static getEffectiveScheduleForDate(userId: number, date: Date): Promise<{
        start_time: string | null;
        end_time: string | null;
        break_duration_minutes: number;
        schedule_type: string;
        schedule_note: string;
        exception_id?: number;
        destination_branch_id?: number | null;
    } | null>;
    static calculateAttendanceMetrics(userId: number, date: Date, checkInTime: string | null, checkOutTime: string | null, gracePeriodMinutes?: number, existingSchedule?: any): Promise<{
        is_late: boolean | null;
        is_early_departure: boolean | null;
        actual_working_hours: number | null;
        scheduled_start_time: string | null;
        scheduled_end_time: string | null;
        scheduled_break_duration_minutes: number;
        status: 'present' | 'late' | 'early_departure' | null;
    }>;
    static updateAttendanceWithScheduleInfo(attendanceId: number, userId: number, date: Date, gracePeriodMinutes?: number, existingSchedule?: any): Promise<boolean>;
    static processAttendanceForDate(userId: number, date: Date): Promise<void>;
    static correctAttendanceStatusForDate(userId: number, date: Date): Promise<boolean>;
    private static deriveAttendanceCorrection;
    static bulkCorrectPastAbsences(startDate: string, endDate: string, dryRun: boolean): Promise<{
        totalChecked: number;
        corrected: number;
        changes: {
            userId: number;
            date: string;
            from: string;
            to: string;
        }[];
    }>;
    static bulkCorrectLateOnNonWorkingDays(startDate: string, endDate: string, dryRun: boolean): Promise<{
        totalChecked: number;
        corrected: number;
        changes: {
            userId: number;
            date: string;
            from: string;
            to: string;
        }[];
    }>;
    static reprocessLastSaturdayAttendance(specificDate?: string): Promise<{
        reprocessed: number;
        dates: string[];
    }>;
}
//# sourceMappingURL=shift-scheduling.service.d.ts.map