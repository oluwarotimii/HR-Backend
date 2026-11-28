"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.updateJobOpening = exports.createJobOpening = exports.getJobOpeningById = exports.getJobOpenings = void 0;
const database_1 = require("../config/database");
const openingStatuses = ['draft', 'pending_approval', 'open', 'on_hold', 'filled', 'cancelled', 'archived'];
const employmentTypes = ['full_time', 'part_time', 'contract', 'internship', 'temporary'];
const experienceLevels = ['entry', 'mid', 'senior', 'executive'];
const openingSelect = `
  SELECT jo.*, d.name AS department_name, b.name AS branch_name,
         hm.full_name AS hiring_manager_name, creator.full_name AS created_by_name,
         (SELECT COUNT(*) FROM job_postings jp
          WHERE jp.job_opening_id = jo.id AND jp.is_active = TRUE
            AND jp.status = 'open' AND jp.closing_date >= CURDATE()) AS active_postings_count,
         (SELECT MAX(jp.id) FROM job_postings jp
          WHERE jp.job_opening_id = jo.id AND jp.is_active = TRUE
            AND jp.status = 'open' AND jp.closing_date >= CURDATE()) AS latest_active_posting_id
  FROM job_openings jo
  LEFT JOIN departments d ON d.id = jo.department_id
  LEFT JOIN branches b ON b.id = jo.branch_id
  LEFT JOIN users hm ON hm.id = jo.hiring_manager_id
  LEFT JOIN users creator ON creator.id = jo.created_by`;
const getJobOpenings = async (req, res) => {
    try {
        const { status, departmentId, search, page = 1, limit = 20 } = req.query;
        const pageNum = Number.parseInt(String(page), 10);
        const limitNum = Number.parseInt(String(limit), 10);
        if (!Number.isInteger(pageNum) || pageNum < 1 || !Number.isInteger(limitNum) || limitNum < 1 || limitNum > 100) {
            return res.status(400).json({ success: false, message: 'Invalid pagination parameters' });
        }
        const conditions = [];
        const params = [];
        if (status) {
            if (!openingStatuses.includes(String(status))) {
                return res.status(400).json({ success: false, message: 'Invalid opening status' });
            }
            conditions.push('jo.status = ?');
            params.push(String(status));
        }
        if (departmentId) {
            const id = Number.parseInt(String(departmentId), 10);
            if (!Number.isInteger(id) || id < 1)
                return res.status(400).json({ success: false, message: 'Invalid department ID' });
            conditions.push('jo.department_id = ?');
            params.push(id);
        }
        if (search && String(search).trim()) {
            const term = `%${String(search).trim()}%`;
            conditions.push('(jo.title LIKE ? OR jo.description LIKE ? OR d.name LIKE ? OR hm.full_name LIKE ?)');
            params.push(term, term, term, term);
        }
        const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
        const offset = (pageNum - 1) * limitNum;
        const [rows] = await database_1.pool.execute(`${openingSelect}${where} ORDER BY jo.updated_at DESC, jo.id DESC LIMIT ? OFFSET ?`, [...params, limitNum, offset]);
        const [countRows] = await database_1.pool.execute(`SELECT COUNT(*) AS total FROM job_openings jo
       LEFT JOIN departments d ON d.id = jo.department_id
       LEFT JOIN users hm ON hm.id = jo.hiring_manager_id${where}`, params);
        const totalItems = Number(countRows[0]?.total) || 0;
        return res.json({
            success: true,
            data: {
                openings: rows,
                pagination: {
                    currentPage: pageNum,
                    totalPages: Math.ceil(totalItems / limitNum),
                    totalItems,
                    itemsPerPage: limitNum,
                },
            },
        });
    }
    catch (error) {
        console.error('Get job openings error:', error);
        return res.status(500).json({ success: false, message: 'Failed to retrieve job openings' });
    }
};
exports.getJobOpenings = getJobOpenings;
const getJobOpeningById = async (req, res) => {
    try {
        const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const id = Number.parseInt(String(idParam), 10);
        if (!Number.isInteger(id) || id < 1)
            return res.status(400).json({ success: false, message: 'Invalid job opening ID' });
        const [rows] = await database_1.pool.execute(`${openingSelect} WHERE jo.id = ?`, [id]);
        if (!rows.length)
            return res.status(404).json({ success: false, message: 'Job opening not found' });
        const [postingRows] = await database_1.pool.execute(`SELECT id, title, status, is_active, posted_at, closing_date, application_deadline
       FROM job_postings WHERE job_opening_id = ? ORDER BY created_at DESC`, [id]);
        return res.json({ success: true, data: { opening: { ...rows[0], postings: postingRows } } });
    }
    catch (error) {
        console.error('Get job opening error:', error);
        return res.status(500).json({ success: false, message: 'Failed to retrieve job opening' });
    }
};
exports.getJobOpeningById = getJobOpeningById;
const createJobOpening = async (req, res) => {
    try {
        const { title, description, department_id, branch_id, location, salary_range_min, salary_range_max, employment_type, experience_level, headcount = 1, hiring_manager_id, target_start_date, status = 'open', } = req.body;
        if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' || !description.trim()) {
            return res.status(400).json({ success: false, message: 'Job title and internal description are required' });
        }
        if (!openingStatuses.includes(status))
            return res.status(400).json({ success: false, message: 'Invalid opening status' });
        if (employment_type && !employmentTypes.includes(employment_type))
            return res.status(400).json({ success: false, message: 'Invalid employment type' });
        if (experience_level && !experienceLevels.includes(experience_level))
            return res.status(400).json({ success: false, message: 'Invalid experience level' });
        if (!Number.isInteger(Number(headcount)) || Number(headcount) < 1 || Number(headcount) > 1000) {
            return res.status(400).json({ success: false, message: 'Headcount must be between 1 and 1000' });
        }
        const minSalary = salary_range_min === '' || salary_range_min === undefined ? null : Number(salary_range_min);
        const maxSalary = salary_range_max === '' || salary_range_max === undefined ? null : Number(salary_range_max);
        if ((minSalary !== null && (!Number.isFinite(minSalary) || minSalary < 0)) || (maxSalary !== null && (!Number.isFinite(maxSalary) || maxSalary < 0))) {
            return res.status(400).json({ success: false, message: 'Salary range must contain non-negative amounts' });
        }
        if (minSalary !== null && maxSalary !== null && minSalary > maxSalary) {
            return res.status(400).json({ success: false, message: 'Minimum salary cannot exceed maximum salary' });
        }
        const currentUser = req.currentUser;
        if (!currentUser?.id)
            return res.status(401).json({ success: false, message: 'Authenticated user not found' });
        const [result] = await database_1.pool.execute(`INSERT INTO job_openings
       (title, description, department_id, branch_id, location, salary_range_min,
        salary_range_max, employment_type, experience_level, headcount,
        hiring_manager_id, target_start_date, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            title.trim(), description.trim(), department_id || null, branch_id || null,
            location?.trim() || null, minSalary, maxSalary, employment_type || 'full_time',
            experience_level || null, Number(headcount), hiring_manager_id || null,
            target_start_date || null, status, currentUser.id,
        ]);
        const defaultStages = [
            ['Application review', 'review', 1],
            ['Interview', 'interview', 2],
            ['Assessment', 'assessment', 3],
            ['Reference checks', 'reference', 4],
            ['Offer', 'offer', 5],
        ];
        for (const [name, type, order] of defaultStages) {
            await database_1.pool.execute('INSERT INTO recruitment_stages (job_opening_id, name, stage_type, sort_order, created_by) VALUES (?, ?, ?, ?, ?)', [result.insertId, name, type, order, currentUser.id]);
        }
        const [rows] = await database_1.pool.execute(`${openingSelect} WHERE jo.id = ?`, [result.insertId]);
        return res.status(201).json({ success: true, message: 'Private job opening created', data: { opening: rows[0] } });
    }
    catch (error) {
        console.error('Create job opening error:', error);
        return res.status(500).json({ success: false, message: 'Failed to create job opening' });
    }
};
exports.createJobOpening = createJobOpening;
const updateJobOpening = async (req, res) => {
    try {
        const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const id = Number.parseInt(String(idParam), 10);
        if (!Number.isInteger(id) || id < 1)
            return res.status(400).json({ success: false, message: 'Invalid job opening ID' });
        const [existingRows] = await database_1.pool.execute('SELECT id FROM job_openings WHERE id = ?', [id]);
        if (!existingRows.length)
            return res.status(404).json({ success: false, message: 'Job opening not found' });
        const fieldMap = {
            title: 'title', description: 'description', department_id: 'department_id',
            branch_id: 'branch_id', location: 'location', salary_range_min: 'salary_range_min',
            salary_range_max: 'salary_range_max', employment_type: 'employment_type',
            experience_level: 'experience_level', headcount: 'headcount',
            hiring_manager_id: 'hiring_manager_id', target_start_date: 'target_start_date', status: 'status',
        };
        const updates = [];
        const values = [];
        for (const [key, column] of Object.entries(fieldMap)) {
            if (req.body[key] === undefined)
                continue;
            if (key === 'status' && !openingStatuses.includes(req.body[key]))
                return res.status(400).json({ success: false, message: 'Invalid opening status' });
            if (key === 'employment_type' && req.body[key] && !employmentTypes.includes(req.body[key]))
                return res.status(400).json({ success: false, message: 'Invalid employment type' });
            if (key === 'experience_level' && req.body[key] && !experienceLevels.includes(req.body[key]))
                return res.status(400).json({ success: false, message: 'Invalid experience level' });
            if (key === 'headcount' && (!Number.isInteger(Number(req.body[key])) || Number(req.body[key]) < 1 || Number(req.body[key]) > 1000))
                return res.status(400).json({ success: false, message: 'Headcount must be between 1 and 1000' });
            updates.push(`${column} = ?`);
            values.push(req.body[key] === '' && ['department_id', 'branch_id', 'location', 'salary_range_min', 'salary_range_max', 'hiring_manager_id', 'target_start_date'].includes(key) ? null : req.body[key]);
        }
        if (!updates.length)
            return res.status(400).json({ success: false, message: 'No supported fields were provided' });
        updates.push('updated_at = NOW()');
        await database_1.pool.execute(`UPDATE job_openings SET ${updates.join(', ')} WHERE id = ?`, [...values, id]);
        const [rows] = await database_1.pool.execute(`${openingSelect} WHERE jo.id = ?`, [id]);
        return res.json({ success: true, message: 'Job opening updated', data: { opening: rows[0] } });
    }
    catch (error) {
        console.error('Update job opening error:', error);
        return res.status(500).json({ success: false, message: 'Failed to update job opening' });
    }
};
exports.updateJobOpening = updateJobOpening;
//# sourceMappingURL=job-opening.controller.js.map