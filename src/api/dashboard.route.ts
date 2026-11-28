// Dashboard API - Aggregated stats for dashboard
import { Router, Request, Response } from 'express';
import { authenticateJWT } from '../middleware/auth.middleware';
import { pool } from '../config/database';

const router = Router();

// GET /api/dashboard/stats - Get all dashboard statistics
router.get('/stats', authenticateJWT, async (req: Request, res: Response) => {
  try {
    // Dashboard headcounts use the live staff directory and exclude soft-deleted rows.
    const [staffCount]: any = await pool.execute(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active
       FROM staff
       WHERE deleted_at IS NULL`
    );

    // Get TODAY's attendance rate
    const today = new Date().toISOString().split('T')[0];
    const [todayAttendance]: any = await pool.execute(`
      SELECT 
        COUNT(*) as total_records,
        SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END) as present_count,
        ROUND((SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END) / COUNT(*)) * 100, 1) as attendance_rate
      FROM attendance 
      WHERE DATE(date) = ?
    `, [today]);

    // Get pending leave requests
    const [pendingLeaves]: any = await pool.execute(`
      SELECT COUNT(*) as pending_count 
      FROM leave_requests 
      WHERE status IN ('pending', 'submitted', 'cleared')
    `);

    // Get department statistics
    const [departments]: any = await pool.execute(`
      SELECT COALESCE(NULLIF(TRIM(department), ''), 'Unassigned') AS department, COUNT(*) as count
      FROM staff
      WHERE status = 'active' AND deleted_at IS NULL
      GROUP BY COALESCE(NULLIF(TRIM(department), ''), 'Unassigned')
      ORDER BY count DESC
    `);

    // Get recent leave requests
    const [recentLeaves]: any = await pool.execute(`
      SELECT lr.*, u.full_name, lt.name as leave_type_name
      FROM leave_requests lr
      LEFT JOIN users u ON lr.user_id = u.id
      LEFT JOIN leave_types lt ON lr.leave_type_id = lt.id
      ORDER BY lr.created_at DESC 
      LIMIT 5
    `);

    return res.json({
      success: true,
      message: 'Dashboard statistics retrieved successfully',
      data: {
        totalEmployees: staffCount[0]?.total || 0,
        activeEmployees: staffCount[0]?.active || 0,
        attendanceRate: todayAttendance[0]?.attendance_rate || 0,
        pendingLeaves: pendingLeaves[0]?.pending_count || 0,
        departments: departments || [],
        recentLeaves: recentLeaves || []
      }
    });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

export default router;
