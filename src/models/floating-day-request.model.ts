import { pool } from '../config/database';

export interface FloatingDayRequest {
  id: number;
  user_id: number;
  time_off_bank_id: number;
  date: Date;
  reason: string | null;
  status: 'pending' | 'cleared' | 'approved' | 'rejected' | 'cancelled';
  cleared_by: number | null;
  cleared_at: Date | null;
  approved_by: number | null;
  approved_at: Date | null;
  rejected_by: number | null;
  rejected_at: Date | null;
  rejection_reason: string | null;
  created_by: number;
  created_at: Date;
  updated_at: Date;
}

export interface FloatingDayRequestInput {
  user_id: number;
  time_off_bank_id: number;
  date: Date;
  reason?: string | null;
  created_by?: number;
}

class FloatingDayRequestModel {
  static tableName = 'floating_day_requests';

  static async findById(id: number): Promise<FloatingDayRequest | null> {
    const [rows] = await pool.execute(
      `SELECT * FROM ${this.tableName} WHERE id = ?`,
      [id]
    );
    return (rows as FloatingDayRequest[])[0] || null;
  }

  static async findByUserId(userId: number): Promise<any[]> {
    const [rows] = await pool.execute(
      `SELECT fdr.*, tob.program_name, clr.full_name as cleared_by_name, apr.full_name as approved_by_name
       FROM ${this.tableName} fdr
       LEFT JOIN time_off_banks tob ON fdr.time_off_bank_id = tob.id
       LEFT JOIN users clr ON fdr.cleared_by = clr.id
       LEFT JOIN users apr ON fdr.approved_by = apr.id
       WHERE fdr.user_id = ?
       ORDER BY fdr.created_at DESC`,
      [userId]
    );
    return rows as any[];
  }

  static async findAll(status?: string, branchId?: number): Promise<any[]> {
    let query = `SELECT fdr.*, tob.program_name, u.full_name as user_name,
                        clr.full_name as cleared_by_name, apr.full_name as approved_by_name
                 FROM ${this.tableName} fdr
                 JOIN users u ON fdr.user_id = u.id
                 LEFT JOIN time_off_banks tob ON fdr.time_off_bank_id = tob.id
                 LEFT JOIN users clr ON fdr.cleared_by = clr.id
                 LEFT JOIN users apr ON fdr.approved_by = apr.id${branchId === undefined ? '' : '\n                 JOIN staff s ON s.user_id = fdr.user_id'}`;
    const params: any[] = [];

    if (status) {
      query += ' WHERE fdr.status = ?';
      params.push(status);
    }
    if (branchId !== undefined) {
      query += status ? ' AND' : ' WHERE';
      query += " s.branch_id = ? AND LOWER(s.status) NOT IN ('inactive', 'terminated', 'resigned', 'suspended') AND s.deleted_at IS NULL";
      params.push(branchId);
    }

    query += ' ORDER BY fdr.created_at DESC';
    const [rows] = await pool.execute(query, params);
    return rows as any[];
  }

  static async findPendingForManager(branchId: number): Promise<any[]> {
    const [rows] = await pool.execute(
      `SELECT fdr.*, tob.program_name, u.full_name as user_name
       FROM ${this.tableName} fdr
       JOIN users u ON fdr.user_id = u.id
       JOIN staff s ON s.user_id = fdr.user_id
       LEFT JOIN time_off_banks tob ON fdr.time_off_bank_id = tob.id
       WHERE fdr.status = 'pending' AND s.branch_id = ?
         AND LOWER(s.status) NOT IN ('inactive', 'terminated', 'resigned', 'suspended')
         AND s.deleted_at IS NULL
       ORDER BY fdr.created_at DESC`, [branchId]
    );
    return rows as any[];
  }

  static async create(data: FloatingDayRequestInput): Promise<FloatingDayRequest> {
    const [result]: any = await pool.execute(
      `INSERT INTO ${this.tableName} (user_id, time_off_bank_id, date, reason, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [data.user_id, data.time_off_bank_id, data.date, data.reason || null, data.created_by || data.user_id]
    );

    const created = await this.findById(result.insertId);
    if (!created) throw new Error('Failed to create floating day request');
    return created;
  }

  static async updateStatus(
    id: number,
    status: string,
    extra: Record<string, any> = {},
    branchId?: number
  ): Promise<boolean> {
    const setClauses: string[] = ['status = ?'];
    const values: any[] = [status];

    if (extra.cleared_by !== undefined) {
      setClauses.push('cleared_by = ?');
      values.push(extra.cleared_by);
      setClauses.push('cleared_at = NOW()');
    }
    if (extra.approved_by !== undefined) {
      setClauses.push('approved_by = ?');
      values.push(extra.approved_by);
      setClauses.push('approved_at = NOW()');
    }
    if (extra.rejected_by !== undefined) {
      setClauses.push('rejected_by = ?');
      values.push(extra.rejected_by);
      setClauses.push('rejected_at = NOW()');
    }
    if (extra.rejection_reason !== undefined) {
      setClauses.push('rejection_reason = ?');
      values.push(extra.rejection_reason);
    }

    values.push(id);
    const branchScope = branchId === undefined ? '' : ` AND EXISTS (
      SELECT 1 FROM staff s WHERE s.user_id = ${this.tableName}.user_id
        AND s.branch_id = ? AND LOWER(s.status) NOT IN ('inactive', 'terminated', 'resigned', 'suspended')
        AND s.deleted_at IS NULL
    )`;
    if (branchId !== undefined) values.push(branchId);
    const result: any = await pool.execute(
      `UPDATE ${this.tableName} SET ${setClauses.join(', ')} WHERE id = ?${branchScope}`,
      values
    );
    return result.affectedRows > 0;
  }
}

export default FloatingDayRequestModel;
