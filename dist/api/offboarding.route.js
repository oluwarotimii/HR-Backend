"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const auth_middleware_1 = require("../middleware/auth.middleware");
const database_1 = require("../config/database");
const permission_service_1 = __importDefault(require("../services/permission.service"));
const router = (0, express_1.Router)();
const letterDir = path_1.default.join(process.cwd(), 'uploads', 'resignation-letters');
const upload = (0, multer_1.default)({
    storage: multer_1.default.diskStorage({
        destination: (_req, _file, callback) => {
            fs_1.default.mkdirSync(letterDir, { recursive: true });
            callback(null, letterDir);
        },
        filename: (_req, file, callback) => callback(null, `resignation-${Date.now()}-${Math.round(Math.random() * 1e9)}${path_1.default.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, callback) => {
        const extension = path_1.default.extname(file.originalname).toLowerCase();
        const accepted = {
            '.pdf': ['application/pdf'],
            '.doc': ['application/msword', 'application/octet-stream'],
            '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
        };
        if (accepted[extension]?.includes(file.mimetype))
            callback(null, true);
        else
            callback(new Error('Upload a resignation letter as PDF, DOC, or DOCX (10 MB max).'));
    },
});
const userId = (req) => Number(req.currentUser?.id || 0);
const parseOptions = (value) => {
    if (Array.isArray(value))
        return value.map(item => String(item));
    if (typeof value !== 'string' || !value.trim())
        return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.map(item => String(item)) : [];
    }
    catch {
        return [];
    }
};
const normalizeQuestions = (rows) => rows.map(row => ({ ...row, options: parseOptions(row.options_json) }));
const choiceTypes = ['dropdown', 'single_choice', 'multiple_choice'];
const isCompleteAnswer = (responseType, rawValue) => {
    const value = String(rawValue ?? '').trim();
    if (!value)
        return false;
    if (responseType === 'acknowledgement')
        return value === 'true';
    if (responseType === 'multiple_choice') {
        try {
            const selected = JSON.parse(value);
            return Array.isArray(selected) && selected.length > 0 && selected.every(item => typeof item === 'string');
        }
        catch {
            return false;
        }
    }
    return true;
};
const sendError = (res, error, fallback) => {
    console.error(`[Offboarding] ${fallback}`, error);
    return res.status(error?.status || 500).json({ success: false, message: error?.message || fallback });
};
const staffFor = async (user) => {
    const [rows] = await database_1.pool.execute(`SELECT id, user_id, status FROM staff WHERE user_id = ? AND deleted_at IS NULL LIMIT 1`, [user]);
    return rows[0];
};
const getRequest = async (id) => {
    const [rows] = await database_1.pool.execute(`SELECT rr.*, s.employee_id, s.designation, s.department, s.branch_id, u.full_name, u.email
     FROM resignation_requests rr
     JOIN staff s ON s.id = rr.staff_id
     JOIN users u ON u.id = rr.user_id
     WHERE rr.id = ? LIMIT 1`, [id]);
    return rows[0];
};
router.get('/mine', auth_middleware_1.authenticateJWT, async (req, res) => {
    try {
        const user = userId(req);
        const [requests] = await database_1.pool.execute(`SELECT id,staff_id,user_id,letter_text,letter_file_name,proposed_last_working_date,reason_for_leaving,status,
              employee_submitted_at,reviewed_by,reviewed_at,hr_notes,offboarding_submitted_at,completed_by,completed_at,created_at,updated_at
       FROM resignation_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1`, [user]);
        const request = requests[0] || null;
        let questions = [];
        if (request?.status === 'offboarding') {
            const [rows] = await database_1.pool.execute(`SELECT q.id, q.question_text, q.response_type, q.options_json, q.is_required, q.sort_order,
                a.answer_text, a.answered_at
         FROM offboarding_questions q
         LEFT JOIN offboarding_answers a ON a.question_id = q.id AND a.resignation_request_id = ?
         WHERE q.is_active = 1 ORDER BY q.sort_order, q.id`, [request.id]);
            questions = normalizeQuestions(rows);
        }
        return res.json({ success: true, data: { request, questions } });
    }
    catch (error) {
        return sendError(res, error, 'Could not load your offboarding request');
    }
});
router.post('/mine', auth_middleware_1.authenticateJWT, upload.single('letter_file'), async (req, res) => {
    try {
        const user = userId(req);
        const staff = await staffFor(user);
        const rejectUpload = (status, message) => {
            if (req.file?.path && fs_1.default.existsSync(req.file.path))
                fs_1.default.unlinkSync(req.file.path);
            return res.status(status).json({ success: false, message });
        };
        if (!staff || staff.status !== 'active')
            return rejectUpload(403, 'Only active staff can submit a resignation.');
        const letterText = String(req.body.letter_text || '').trim();
        const lastDay = String(req.body.proposed_last_working_date || '').trim();
        if (!letterText)
            return rejectUpload(400, 'Write your resignation letter before submitting.');
        if (!req.file)
            return res.status(400).json({ success: false, message: 'Attach a signed resignation letter file.' });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay))
            return rejectUpload(400, 'Choose a valid proposed last working date.');
        const [year, month, day] = lastDay.split('-').map(Number);
        const parsedLastDay = new Date(Date.UTC(year, month - 1, day));
        if (parsedLastDay.getUTCFullYear() !== year || parsedLastDay.getUTCMonth() !== month - 1 || parsedLastDay.getUTCDate() !== day) {
            return rejectUpload(400, 'Choose a valid proposed last working date.');
        }
        const today = new Date();
        const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        if (lastDay < todayKey)
            return rejectUpload(400, 'The proposed last working date cannot be in the past.');
        const [existing] = await database_1.pool.execute(`SELECT id FROM resignation_requests WHERE user_id = ? AND status IN ('submitted','under_review','offboarding') LIMIT 1`, [user]);
        if (existing.length)
            return rejectUpload(409, 'You already have an active resignation request.');
        const [result] = await database_1.pool.execute(`INSERT INTO resignation_requests
       (staff_id,user_id,letter_text,letter_file_path,letter_file_name,proposed_last_working_date,reason_for_leaving,status)
       VALUES (?,?,?,?,?,?,?,'submitted')`, [staff.id, user, letterText, path_1.default.basename(req.file.filename), req.file.originalname, lastDay, String(req.body.reason_for_leaving || '').trim() || null]);
        return res.status(201).json({ success: true, message: 'Resignation submitted to HR for review.', data: { id: result.insertId } });
    }
    catch (error) {
        if (req.file?.path && fs_1.default.existsSync(req.file.path))
            fs_1.default.unlinkSync(req.file.path);
        return sendError(res, error, 'Could not submit resignation');
    }
});
router.post('/mine/answers', auth_middleware_1.authenticateJWT, async (req, res) => {
    try {
        const user = userId(req);
        const requestId = Number(req.body.request_id);
        const answers = req.body.answers;
        if (!requestId || !answers || typeof answers !== 'object' || Array.isArray(answers))
            return res.status(400).json({ success: false, message: 'Provide answers for this offboarding request.' });
        const [owned] = await database_1.pool.execute(`SELECT id FROM resignation_requests WHERE id = ? AND user_id = ? AND status = 'offboarding'`, [requestId, user]);
        if (!owned.length)
            return res.status(404).json({ success: false, message: 'Offboarding request not found.' });
        const connection = await database_1.pool.getConnection();
        try {
            await connection.beginTransaction();
            for (const [questionIdText, rawAnswer] of Object.entries(answers)) {
                const questionId = Number(questionIdText);
                const value = String(rawAnswer ?? '').trim();
                const [question] = await connection.execute(`SELECT id,response_type,options_json FROM offboarding_questions WHERE id = ? AND is_active = 1`, [questionId]);
                if (!question.length)
                    continue;
                const responseType = question[0].response_type;
                const allowedOptions = parseOptions(question[0].options_json);
                if (value && choiceTypes.includes(responseType)) {
                    let submittedOptions;
                    if (responseType === 'multiple_choice') {
                        try {
                            const parsed = JSON.parse(value);
                            if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string'))
                                throw new Error();
                            submittedOptions = parsed;
                        }
                        catch {
                            throw Object.assign(new Error('Choose one or more listed options.'), { status: 400 });
                        }
                        if (new Set(submittedOptions).size !== submittedOptions.length)
                            throw Object.assign(new Error('Remove duplicate choices.'), { status: 400 });
                    }
                    else
                        submittedOptions = [value];
                    if ((responseType !== 'multiple_choice' && submittedOptions.length !== 1)
                        || submittedOptions.some(option => !allowedOptions.includes(option))) {
                        throw Object.assign(new Error('Choose only from the listed options.'), { status: 400 });
                    }
                }
                if (value && responseType === 'rating' && !/^[1-5]$/.test(value)) {
                    throw Object.assign(new Error('Choose a rating from 1 to 5.'), { status: 400 });
                }
                if (value && responseType === 'acknowledgement' && !['true', 'false'].includes(value)) {
                    throw Object.assign(new Error('Provide a valid acknowledgement response.'), { status: 400 });
                }
                if (value && responseType === 'number' && !Number.isFinite(Number(value))) {
                    throw Object.assign(new Error('Enter a valid number.'), { status: 400 });
                }
                if (value && responseType === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00`)))) {
                    throw Object.assign(new Error('Enter a valid date.'), { status: 400 });
                }
                await connection.execute(`INSERT INTO offboarding_answers (resignation_request_id,question_id,answer_text,answered_by)
           VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE answer_text = VALUES(answer_text), answered_by = VALUES(answered_by), answered_at = CURRENT_TIMESTAMP`, [requestId, questionId, value || null, user]);
            }
            await connection.execute(`UPDATE resignation_requests SET offboarding_submitted_at = NULL WHERE id = ?`, [requestId]);
            await connection.commit();
        }
        catch (error) {
            await connection.rollback();
            throw error;
        }
        finally {
            connection.release();
        }
        return res.json({ success: true, message: 'Offboarding answers saved.' });
    }
    catch (error) {
        return sendError(res, error, 'Could not save offboarding answers');
    }
});
router.get('/requests', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('offboarding:manage'), async (_req, res) => {
    try {
        const [requests] = await database_1.pool.execute(`SELECT rr.id,rr.staff_id,rr.user_id,rr.letter_text,rr.letter_file_name,rr.proposed_last_working_date,rr.reason_for_leaving,
              rr.status,rr.employee_submitted_at,rr.reviewed_by,rr.reviewed_at,rr.hr_notes,rr.offboarding_submitted_at,
              rr.completed_by,rr.completed_at,rr.created_at,rr.updated_at,
              s.employee_id, s.designation, s.department, s.branch_id, u.full_name, u.email,
              reviewer.full_name AS reviewer_name
       FROM resignation_requests rr JOIN staff s ON s.id = rr.staff_id JOIN users u ON u.id = rr.user_id
       LEFT JOIN users reviewer ON reviewer.id = rr.reviewed_by
       ORDER BY FIELD(rr.status,'submitted','under_review','offboarding','completed','rejected','withdrawn'), rr.employee_submitted_at DESC`);
        if (requests.length) {
            const placeholders = requests.map(() => '?').join(',');
            const [answerRows] = await database_1.pool.execute(`SELECT a.resignation_request_id, a.question_id, a.answer_text, a.answered_at, q.question_text, q.response_type
         FROM offboarding_answers a JOIN offboarding_questions q ON q.id=a.question_id
         WHERE a.resignation_request_id IN (${placeholders}) ORDER BY q.sort_order, q.id`, requests.map((request) => request.id));
            const answersByRequest = new Map();
            answerRows.forEach((answer) => {
                const values = answersByRequest.get(Number(answer.resignation_request_id)) || [];
                values.push(answer);
                answersByRequest.set(Number(answer.resignation_request_id), values);
            });
            requests.forEach((request) => { request.offboarding_answers = answersByRequest.get(Number(request.id)) || []; });
        }
        return res.json({ success: true, data: { requests } });
    }
    catch (error) {
        return sendError(res, error, 'Could not load resignation requests');
    }
});
router.patch('/requests/:id/review', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('offboarding:manage'), async (req, res) => {
    try {
        const id = Number(req.params.id);
        const decision = String(req.body.decision || '');
        if (!['approve', 'reject', 'review'].includes(decision))
            return res.status(400).json({ success: false, message: 'Choose approve, reject, or start review.' });
        const request = await getRequest(id);
        if (!request)
            return res.status(404).json({ success: false, message: 'Resignation request not found.' });
        if (!['submitted', 'under_review'].includes(request.status))
            return res.status(409).json({ success: false, message: 'This request has already been decided.' });
        const user = userId(req);
        if (decision === 'review') {
            await database_1.pool.execute(`UPDATE resignation_requests SET status='under_review', reviewed_by=?, reviewed_at=NOW(), hr_notes=? WHERE id=?`, [user, req.body.hr_notes || null, id]);
            return res.json({ success: true, message: 'Request moved to review.' });
        }
        if (decision === 'reject') {
            await database_1.pool.execute(`UPDATE resignation_requests SET status='rejected', reviewed_by=?, reviewed_at=NOW(), hr_notes=? WHERE id=?`, [user, req.body.hr_notes || null, id]);
            return res.json({ success: true, message: 'Resignation request rejected.' });
        }
        const connection = await database_1.pool.getConnection();
        try {
            await connection.beginTransaction();
            await connection.execute(`UPDATE resignation_requests SET status='offboarding', reviewed_by=?, reviewed_at=NOW(), hr_notes=? WHERE id=?`, [user, req.body.hr_notes || null, id]);
            await connection.execute(`UPDATE staff SET resignation_date=COALESCE(resignation_date,CURDATE()), notice_period_start_date=COALESCE(notice_period_start_date,CURDATE()), last_working_date=?, reason_for_leaving=? WHERE id=?`, [request.proposed_last_working_date, request.reason_for_leaving || null, request.staff_id]);
            await connection.commit();
        }
        catch (error) {
            await connection.rollback();
            throw error;
        }
        finally {
            connection.release();
        }
        return res.json({ success: true, message: 'Resignation approved. Offboarding is now open for the employee.' });
    }
    catch (error) {
        return sendError(res, error, 'Could not review resignation');
    }
});
router.post('/requests/:id/complete', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('offboarding:manage'), async (req, res) => {
    try {
        const id = Number(req.params.id);
        const request = await getRequest(id);
        if (!request || request.status !== 'offboarding')
            return res.status(404).json({ success: false, message: 'Open offboarding case not found.' });
        const [dateCheck] = await database_1.pool.execute(`SELECT proposed_last_working_date <= CURDATE() AS last_day_passed FROM resignation_requests WHERE id = ?`, [id]);
        if (!dateCheck[0]?.last_day_passed)
            return res.status(409).json({ success: false, message: 'The proposed last working date has not passed yet.' });
        const [requiredAnswers] = await database_1.pool.execute(`SELECT q.id, q.response_type, a.answer_text FROM offboarding_questions q
       LEFT JOIN offboarding_answers a ON a.question_id=q.id AND a.resignation_request_id=?
       WHERE q.is_active=1 AND q.is_required=1`, [id]);
        const missing = requiredAnswers.some((answer) => !isCompleteAnswer(answer.response_type, answer.answer_text));
        if (missing)
            return res.status(409).json({ success: false, message: 'The employee still has required offboarding questions to answer.' });
        const connection = await database_1.pool.getConnection();
        try {
            await connection.beginTransaction();
            await connection.execute(`UPDATE resignation_requests SET status='completed', completed_by=?, completed_at=NOW() WHERE id=?`, [userId(req), id]);
            await connection.execute(`UPDATE staff SET status='inactive', relieving_date=COALESCE(relieving_date,CURDATE()) WHERE id=?`, [request.staff_id]);
            await connection.execute(`UPDATE users SET status='inactive' WHERE id=?`, [request.user_id]);
            await connection.commit();
        }
        catch (error) {
            await connection.rollback();
            throw error;
        }
        finally {
            connection.release();
        }
        return res.json({ success: true, message: 'Offboarding completed and staff access deactivated.' });
    }
    catch (error) {
        return sendError(res, error, 'Could not complete offboarding');
    }
});
router.get('/requests/:id/letter', auth_middleware_1.authenticateJWT, async (req, res) => {
    try {
        const request = await getRequest(Number(req.params.id));
        if (!request?.letter_file_path)
            return res.status(404).json({ success: false, message: 'Letter file not found.' });
        if (request.user_id !== userId(req)) {
            const permission = await permission_service_1.default.hasPermissionAny(userId(req), ['offboarding:manage']);
            if (!permission.hasPermission)
                return res.status(403).json({ success: false, message: 'Not allowed to view this letter.' });
        }
        const filePath = path_1.default.join(letterDir, path_1.default.basename(request.letter_file_path));
        if (!fs_1.default.existsSync(filePath))
            return res.status(404).json({ success: false, message: 'Stored letter file is missing.' });
        return res.download(filePath, request.letter_file_name || 'resignation-letter');
    }
    catch (error) {
        return sendError(res, error, 'Could not retrieve resignation letter');
    }
});
router.get('/questions', auth_middleware_1.authenticateJWT, async (_req, res) => {
    try {
        const [questions] = await database_1.pool.execute(`SELECT * FROM offboarding_questions WHERE is_active=1 ORDER BY sort_order,id`);
        return res.json({ success: true, data: { questions: normalizeQuestions(questions) } });
    }
    catch (error) {
        return sendError(res, error, 'Could not load offboarding questions');
    }
});
router.post('/questions', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('offboarding:questions:manage'), async (req, res) => {
    try {
        const question = String(req.body.question_text || '').trim();
        const type = String(req.body.response_type || 'long_text');
        const rawOptions = Array.isArray(req.body.options) ? req.body.options : [];
        const options = [...new Set(rawOptions.map(option => String(option).trim()).filter(option => option.length > 0))];
        const supportedTypes = ['short_text', 'long_text', 'yes_no', 'date', 'dropdown', 'single_choice', 'multiple_choice', 'rating', 'acknowledgement', 'number'];
        if (!question || question.length > 1000 || !supportedTypes.includes(type))
            return res.status(400).json({ success: false, message: 'Enter a question (up to 1,000 characters) and choose a supported answer type.' });
        if (choiceTypes.includes(type) && (options.length < 2 || options.length > 30 || options.some(option => option.length > 200)))
            return res.status(400).json({ success: false, message: 'Choice questions need 2 to 30 non-empty options, each no longer than 200 characters.' });
        const [result] = await database_1.pool.execute(`INSERT INTO offboarding_questions (question_text,response_type,options_json,is_required,is_active,sort_order,created_by) VALUES (?,?,?,?,?,?,?)`, [question, type, choiceTypes.includes(type) ? JSON.stringify(options) : null, req.body.is_required === false ? 0 : 1, 1, Number(req.body.sort_order) || 0, userId(req)]);
        return res.status(201).json({ success: true, data: { id: result.insertId } });
    }
    catch (error) {
        return sendError(res, error, 'Could not create question');
    }
});
router.delete('/questions/:id', auth_middleware_1.authenticateJWT, (0, auth_middleware_1.checkPermission)('offboarding:questions:manage'), async (req, res) => {
    try {
        await database_1.pool.execute(`UPDATE offboarding_questions SET is_active=0 WHERE id=?`, [Number(req.params.id)]);
        return res.json({ success: true, message: 'Question archived.' });
    }
    catch (error) {
        return sendError(res, error, 'Could not archive question');
    }
});
exports.default = router;
//# sourceMappingURL=offboarding.route.js.map