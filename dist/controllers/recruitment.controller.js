"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.submitPublicApplication = exports.getPublicOpening = exports.getPublicOpenings = exports.downloadCandidateResume = exports.hireCandidate = exports.sendCandidateEmail = exports.addInterviewNote = exports.getApplicationDetails = exports.changeApplicationStage = exports.createSourcedApplication = exports.listOpeningApplications = exports.createPipelineStage = exports.getPipelineStages = void 0;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const resend_1 = require("resend");
const database_1 = require("../config/database");
const staff_invitation_controller_1 = require("./staff-invitation.controller");
const resend = new resend_1.Resend(process.env.RESEND_API_KEY);
const emailFrom = process.env.EMAIL_FROM || 'recruitment@femtechaccess.com.ng';
const idValue = (value) => Number.parseInt(String(value), 10);
const validId = (value) => {
    const n = idValue(value);
    return Number.isInteger(n) && n > 0 ? n : null;
};
const cleanEmail = (value) => String(value || '').trim().toLowerCase();
const getPipelineStages = async (req, res) => {
    try {
        const openingId = validId(req.params.openingId);
        if (!openingId)
            return res.status(400).json({ success: false, message: 'Invalid opening ID' });
        const [rows] = await database_1.pool.execute(`SELECT rs.*, COUNT(ja.id) AS application_count
       FROM recruitment_stages rs
       LEFT JOIN job_applications ja ON ja.current_stage_id = rs.id AND ja.decision NOT IN ('rejected','hired','withdrawn')
       WHERE rs.job_opening_id = ? AND rs.is_active = TRUE
       GROUP BY rs.id ORDER BY rs.sort_order`, [openingId]);
        return res.json({ success: true, data: { stages: rows } });
    }
    catch (error) {
        console.error('Recruitment stage list failed:', error);
        return res.status(500).json({ success: false, message: 'Could not load pipeline stages' });
    }
};
exports.getPipelineStages = getPipelineStages;
const createPipelineStage = async (req, res) => {
    try {
        const openingId = validId(req.params.openingId);
        const name = String(req.body.name || '').trim();
        const stageType = ['review', 'interview', 'assessment', 'reference', 'offer', 'custom'].includes(req.body.stage_type) ? req.body.stage_type : 'custom';
        if (!openingId || !name || name.length > 100)
            return res.status(400).json({ success: false, message: 'Opening and a stage name up to 100 characters are required' });
        const [openingRows] = await database_1.pool.execute('SELECT id FROM job_openings WHERE id = ?', [openingId]);
        if (!openingRows.length)
            return res.status(404).json({ success: false, message: 'Job opening not found' });
        const [maxRows] = await database_1.pool.execute('SELECT COALESCE(MAX(sort_order),0) AS max_order FROM recruitment_stages WHERE job_opening_id = ?', [openingId]);
        const order = Number(maxRows[0].max_order) + 1;
        const [insert] = await database_1.pool.execute('INSERT INTO recruitment_stages (job_opening_id,name,stage_type,sort_order,expected_days,created_by) VALUES (?,?,?,?,?,?)', [openingId, name, stageType, order, req.body.expected_days ? Number(req.body.expected_days) : null, req.currentUser.id]);
        const [rows] = await database_1.pool.execute('SELECT * FROM recruitment_stages WHERE id = ?', [insert.insertId]);
        return res.status(201).json({ success: true, data: { stage: rows[0] } });
    }
    catch (error) {
        console.error('Recruitment stage create failed:', error);
        return res.status(500).json({ success: false, message: 'Could not create pipeline stage' });
    }
};
exports.createPipelineStage = createPipelineStage;
const listOpeningApplications = async (req, res) => {
    try {
        const openingId = validId(req.params.openingId);
        if (!openingId)
            return res.status(400).json({ success: false, message: 'Invalid opening ID' });
        const [rows] = await database_1.pool.execute(`SELECT ja.id,ja.job_opening_id,ja.job_posting_id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,
              ja.applicant_location,ja.experience_summary,ja.education_summary,ja.profile_links,ja.resume_file_path,
              ja.cover_letter,ja.application_status,ja.decision,ja.source,ja.applied_at,ja.next_action_at,
              ja.assigned_to,rs.name AS stage_name,rs.id AS stage_id,u.full_name AS assigned_to_name
       FROM job_applications ja
       LEFT JOIN recruitment_stages rs ON rs.id=ja.current_stage_id
       LEFT JOIN users u ON u.id=ja.assigned_to
       WHERE ja.job_opening_id=? ORDER BY ja.applied_at DESC`, [openingId]);
        return res.json({ success: true, data: { applications: rows } });
    }
    catch (error) {
        console.error('Recruitment applications list failed:', error);
        return res.status(500).json({ success: false, message: 'Could not load applications' });
    }
};
exports.listOpeningApplications = listOpeningApplications;
const createSourcedApplication = async (req, res) => {
    const file = req.file;
    const discardResume = () => { if (file)
        fs_1.default.unlink(file.path, () => undefined); };
    try {
        const openingId = validId(req.params.openingId);
        const name = String(req.body.applicant_name || '').trim();
        const email = cleanEmail(req.body.applicant_email);
        const phone = String(req.body.applicant_phone || '').trim();
        if (!openingId || !name || name.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            discardResume();
            return res.status(400).json({ success: false, message: 'A valid opening, candidate name and email are required' });
        }
        const source = ['referral', 'sourced', 'direct'].includes(req.body.source) ? req.body.source : 'sourced';
        const resumePath = file ? path_1.default.relative(process.cwd(), file.path) : null;
        const [openingRows] = await database_1.pool.execute(`SELECT jo.id,jo.status,rs.id AS stage_id FROM job_openings jo
       LEFT JOIN recruitment_stages rs ON rs.job_opening_id=jo.id AND rs.sort_order=1 AND rs.is_active=TRUE
       WHERE jo.id=?`, [openingId]);
        if (!openingRows.length) {
            discardResume();
            return res.status(404).json({ success: false, message: 'Job opening not found' });
        }
        if (['filled', 'cancelled', 'archived'].includes(openingRows[0].status)) {
            discardResume();
            return res.status(409).json({ success: false, message: 'This opening is closed to new candidates' });
        }
        const [dupes] = await database_1.pool.execute('SELECT id FROM job_applications WHERE job_opening_id=? AND applicant_email=? AND decision <> \'withdrawn\' LIMIT 1', [openingId, email]);
        if (dupes.length) {
            discardResume();
            return res.status(409).json({ success: false, message: 'This candidate already has an active application for the opening' });
        }
        const [insert] = await database_1.pool.execute(`INSERT INTO job_applications (job_opening_id,job_posting_id,applicant_name,applicant_email,applicant_phone,
       applicant_location,experience_summary,education_summary,cover_letter,resume_file_path,application_status,decision,source,current_stage_id,assigned_to)
       VALUES (?,NULL,?,?,?,?,?,?,?,?,'under_review','pending',?,?,?)`, [openingId, name, email, phone || null, req.body.applicant_location || null, req.body.experience_summary || null,
            req.body.education_summary || null, req.body.cover_letter || null, resumePath, source, openingRows[0].stage_id || null, validId(req.body.assigned_to)]);
        await database_1.pool.execute('INSERT INTO recruitment_stage_history (job_application_id,from_stage_id,to_stage_id,decision,explanation,changed_by) VALUES (?,NULL,?,\'pending\',?,?)', [insert.insertId, openingRows[0].stage_id || null, `Candidate added via ${source}`, req.currentUser.id]);
        return res.status(201).json({ success: true, data: { application_id: insert.insertId } });
    }
    catch (error) {
        discardResume();
        console.error('Sourced candidate creation failed:', error);
        return res.status(500).json({ success: false, message: 'Could not add candidate' });
    }
};
exports.createSourcedApplication = createSourcedApplication;
const changeApplicationStage = async (req, res) => {
    const conn = await database_1.pool.getConnection();
    try {
        const applicationId = validId(req.params.applicationId);
        const requestedStageId = req.body.stage_id === null || req.body.stage_id === undefined ? null : validId(req.body.stage_id);
        const decision = String(req.body.decision || 'pending');
        const explanation = String(req.body.explanation || '').trim().slice(0, 4000) || null;
        if (!applicationId || !['pending', 'passed', 'rejected', 'on_hold', 'withdrawn'].includes(decision))
            return res.status(400).json({ success: false, message: 'Invalid application or decision. Use staff onboarding to complete a hire.' });
        if (req.body.stage_id !== null && req.body.stage_id !== undefined && !requestedStageId)
            return res.status(400).json({ success: false, message: 'Invalid stage' });
        await conn.beginTransaction();
        const [appRows] = await conn.execute('SELECT * FROM job_applications WHERE id=? FOR UPDATE', [applicationId]);
        if (!appRows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'Application not found' });
        }
        const app = appRows[0];
        let nextStageId = requestedStageId ?? app.current_stage_id;
        if (decision === 'passed' && requestedStageId === null) {
            const [nextRows] = await conn.execute('SELECT id FROM recruitment_stages WHERE job_opening_id=? AND is_active=TRUE AND sort_order>(SELECT sort_order FROM recruitment_stages WHERE id=?) ORDER BY sort_order LIMIT 1', [app.job_opening_id, app.current_stage_id]);
            nextStageId = nextRows[0]?.id ?? app.current_stage_id;
        }
        if (nextStageId) {
            const [stageRows] = await conn.execute('SELECT id FROM recruitment_stages WHERE id=? AND job_opening_id=? AND is_active=TRUE', [nextStageId, app.job_opening_id]);
            if (!stageRows.length) {
                await conn.rollback();
                return res.status(400).json({ success: false, message: 'Stage does not belong to this opening' });
            }
        }
        const legacyStatus = { rejected: 'rejected', withdrawn: 'withdrawn', hired: 'offered', on_hold: 'under_review', passed: 'under_review', pending: app.application_status === 'applied' ? 'under_review' : app.application_status };
        await conn.execute(`UPDATE job_applications SET current_stage_id=?,decision=?,application_status=?,rejection_reason=?,reviewed_by=?,reviewed_at=NOW(),
       assigned_to=COALESCE(?,assigned_to),next_action_at=?,hired_at=IF(?='hired',NOW(),hired_at),hired_by=IF(?='hired',?,hired_by),updated_at=NOW() WHERE id=?`, [nextStageId, decision, legacyStatus[decision], decision === 'rejected' ? explanation : app.rejection_reason,
            req.currentUser.id, validId(req.body.assigned_to), req.body.next_action_at || null, decision, decision, req.currentUser.id, applicationId]);
        await conn.execute('INSERT INTO recruitment_stage_history (job_application_id,from_stage_id,to_stage_id,decision,explanation,changed_by) VALUES (?,?,?,?,?,?)', [applicationId, app.current_stage_id, nextStageId, decision, explanation, req.currentUser.id]);
        await conn.commit();
        return res.json({ success: true, message: 'Candidate updated', data: { application_id: applicationId, stage_id: nextStageId, decision } });
    }
    catch (error) {
        await conn.rollback();
        console.error('Application stage update failed:', error);
        return res.status(500).json({ success: false, message: 'Could not update candidate stage' });
    }
    finally {
        conn.release();
    }
};
exports.changeApplicationStage = changeApplicationStage;
const getApplicationDetails = async (req, res) => {
    try {
        const applicationId = validId(req.params.applicationId);
        if (!applicationId)
            return res.status(400).json({ success: false, message: 'Invalid application ID' });
        const [applications] = await database_1.pool.execute(`SELECT ja.id,ja.job_opening_id,ja.job_posting_id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,
       ja.applicant_location,ja.experience_summary,ja.education_summary,ja.profile_links,ja.resume_file_path,
       ja.cover_letter,ja.decision,ja.source,ja.applied_at,ja.next_action_at,ja.assigned_to,rs.name AS stage_name,
       jo.title AS job_title,u.full_name AS assigned_to_name
       FROM job_applications ja JOIN job_openings jo ON jo.id=ja.job_opening_id
       LEFT JOIN recruitment_stages rs ON rs.id=ja.current_stage_id LEFT JOIN users u ON u.id=ja.assigned_to WHERE ja.id=?`, [applicationId]);
        if (!applications.length)
            return res.status(404).json({ success: false, message: 'Application not found' });
        const [notes] = await database_1.pool.execute(`SELECT n.id,n.stage_id,s.name AS stage_name,n.interview_at,n.interview_type,n.note,n.recommendation,n.rating,n.created_at,u.full_name AS author
       FROM recruitment_interview_notes n LEFT JOIN recruitment_stages s ON s.id=n.stage_id LEFT JOIN users u ON u.id=n.created_by
       WHERE n.job_application_id=? ORDER BY n.created_at DESC`, [applicationId]);
        const [history] = await database_1.pool.execute(`SELECT h.*,fs.name AS from_stage_name,ts.name AS to_stage_name,u.full_name AS changed_by_name
       FROM recruitment_stage_history h LEFT JOIN recruitment_stages fs ON fs.id=h.from_stage_id
       LEFT JOIN recruitment_stages ts ON ts.id=h.to_stage_id LEFT JOIN users u ON u.id=h.changed_by
       WHERE h.job_application_id=? ORDER BY h.created_at DESC`, [applicationId]);
        const [communications] = await database_1.pool.execute('SELECT id,recipient_email,subject,sent_by,delivery_status,error_message,created_at FROM recruitment_communications WHERE job_application_id=? ORDER BY created_at DESC', [applicationId]);
        return res.json({ success: true, data: { application: applications[0], notes, history, communications } });
    }
    catch (error) {
        console.error('Application details load failed:', error);
        return res.status(500).json({ success: false, message: 'Could not load candidate profile' });
    }
};
exports.getApplicationDetails = getApplicationDetails;
const addInterviewNote = async (req, res) => {
    try {
        const applicationId = validId(req.params.applicationId);
        const note = String(req.body.note || '').trim();
        const rating = req.body.rating === '' || req.body.rating === undefined || req.body.rating === null ? null : Number(req.body.rating);
        if (!applicationId || !note || note.length > 20000 || (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)))
            return res.status(400).json({ success: false, message: 'Enter a note of up to 20,000 characters and an optional 1–5 rating' });
        const [rows] = await database_1.pool.execute('SELECT ja.current_stage_id FROM job_applications ja WHERE ja.id=?', [applicationId]);
        if (!rows.length)
            return res.status(404).json({ success: false, message: 'Application not found' });
        const recommendation = ['strong_yes', 'yes', 'undecided', 'no', 'strong_no'].includes(req.body.recommendation) ? req.body.recommendation : null;
        await database_1.pool.execute('INSERT INTO recruitment_interview_notes (job_application_id,stage_id,interview_at,interview_type,note,recommendation,rating,created_by) VALUES (?,?,?,?,?,?,?,?)', [applicationId, validId(req.body.stage_id) || rows[0].current_stage_id, req.body.interview_at || null, String(req.body.interview_type || '').slice(0, 80) || null, note, recommendation, rating, req.currentUser.id]);
        return res.status(201).json({ success: true, message: 'Private interview note saved' });
    }
    catch (error) {
        console.error('Interview note save failed:', error);
        return res.status(500).json({ success: false, message: 'Could not save interview note' });
    }
};
exports.addInterviewNote = addInterviewNote;
const sendCandidateEmail = async (req, res) => {
    const applicationId = validId(req.params.applicationId);
    const subject = String(req.body.subject || '').trim();
    const body = String(req.body.body || '').trim();
    if (!applicationId || !subject || !body || subject.length > 255 || body.length > 20000)
        return res.status(400).json({ success: false, message: 'Subject and message are required' });
    let deliveryStatus = 'failed';
    let providerId = null;
    let errorText = null;
    let recipient = '';
    try {
        const [rows] = await database_1.pool.execute(`SELECT ja.applicant_name,ja.applicant_email,jo.title FROM job_applications ja JOIN job_openings jo ON jo.id=ja.job_opening_id WHERE ja.id=?`, [applicationId]);
        if (!rows.length)
            return res.status(404).json({ success: false, message: 'Application not found' });
        recipient = cleanEmail(rows[0].applicant_email);
        const safeBody = body.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char)).replace(/\n/g, '<br>');
        try {
            if (!process.env.RESEND_API_KEY)
                throw new Error('Email provider is not configured (RESEND_API_KEY missing)');
            const result = await resend.emails.send({
                from: `Femtech Recruitment <${emailFrom}>`, to: recipient, subject,
                html: `<div style="font-family:Arial,sans-serif;max-width:640px"><p>Hello ${String(rows[0].applicant_name).replace(/[&<>"']/g, '')}</p><p>Regarding your application for <strong>${String(rows[0].title).replace(/[&<>"']/g, '')}</strong>:</p><p>${safeBody}</p><p>Regards,<br>Femtech Recruitment</p></div>`,
                text: `Hello ${rows[0].applicant_name},\n\nRegarding your application for ${rows[0].title}:\n\n${body}\n\nRegards,\nFemtech Recruitment`,
            });
            if (result.error)
                throw new Error(result.error.message || 'Email provider rejected the message');
            deliveryStatus = 'sent';
            providerId = result.data?.id || null;
        }
        catch (error) {
            errorText = String(error?.message || 'Email delivery failed').slice(0, 500);
        }
        await database_1.pool.execute('INSERT INTO recruitment_communications (job_application_id,recipient_email,subject,body,sent_by,delivery_status,provider_message_id,error_message) VALUES (?,?,?,?,?,?,?,?)', [applicationId, recipient, subject, body, req.currentUser.id, deliveryStatus, providerId, errorText]);
        if (deliveryStatus === 'failed')
            return res.status(502).json({ success: false, message: `Email was not sent: ${errorText}` });
        return res.json({ success: true, message: 'Email sent and recorded' });
    }
    catch (error) {
        console.error('Candidate email action failed:', error);
        return res.status(500).json({ success: false, message: 'Could not send candidate email' });
    }
};
exports.sendCandidateEmail = sendCandidateEmail;
const hireCandidate = async (req, res) => {
    try {
        const applicationId = validId(req.params.applicationId);
        const roleId = validId(req.body.role_id);
        const branchId = validId(req.body.branch_id);
        const departmentId = validId(req.body.department_id);
        if (!applicationId || !roleId || !branchId || !departmentId)
            return res.status(400).json({ success: false, message: 'Role, branch, and department are required to invite a new staff member' });
        const [rows] = await database_1.pool.execute(`SELECT ja.id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,ja.decision,ja.hired_user_id,
       jo.title AS position_title,jo.employment_type,jo.target_start_date
       FROM job_applications ja JOIN job_openings jo ON jo.id=ja.job_opening_id WHERE ja.id=?`, [applicationId]);
        if (!rows.length)
            return res.status(404).json({ success: false, message: 'Application not found' });
        const app = rows[0];
        if (app.hired_user_id)
            return res.json({ success: true, message: 'Candidate was already handed off to staff', data: { user_id: app.hired_user_id } });
        if (['rejected', 'withdrawn'].includes(app.decision))
            return res.status(409).json({ success: false, message: 'Rejected or withdrawn candidates cannot be hired' });
        const parts = String(app.applicant_name).trim().split(/\s+/);
        const firstName = parts.shift() || '';
        const lastName = parts.join(' ') || firstName;
        const invitation = await (0, staff_invitation_controller_1.createSingleInvitation)(firstName, lastName, app.applicant_email, app.applicant_phone || undefined, roleId, branchId, departmentId, req.currentUser?.id);
        if (!invitation.success) {
            const status = invitation.code === 'USER_EXISTS' ? 409 : invitation.code === 'EMAIL_FAILED' ? 502 : 400;
            return res.status(status).json({ success: false, message: invitation.message, code: invitation.code });
        }
        const userId = validId(invitation.data?.userId);
        if (!userId)
            return res.status(500).json({ success: false, message: 'Invitation was created but the staff account ID could not be confirmed' });
        const conn = await database_1.pool.getConnection();
        try {
            await conn.beginTransaction();
            const [lockedRows] = await conn.execute('SELECT decision,hired_user_id,current_stage_id FROM job_applications WHERE id=? FOR UPDATE', [applicationId]);
            if (!lockedRows.length) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: 'Application not found' });
            }
            if (!lockedRows[0].hired_user_id) {
                await conn.execute('UPDATE staff SET designation=?,employment_type=?,joining_date=COALESCE(?,joining_date) WHERE user_id=?', [app.position_title, app.employment_type, app.target_start_date, userId]);
                await conn.execute("UPDATE job_applications SET decision='hired',application_status='offered',hired_at=NOW(),hired_by=?,hired_user_id=?,updated_at=NOW() WHERE id=?", [req.currentUser.id, userId, applicationId]);
                await conn.execute("INSERT INTO recruitment_stage_history (job_application_id,from_stage_id,to_stage_id,decision,explanation,changed_by) VALUES (?,?,?,'hired','Candidate invited into staff onboarding',?)", [applicationId, lockedRows[0].current_stage_id, lockedRows[0].current_stage_id, req.currentUser.id]);
            }
            await conn.commit();
        }
        catch (error) {
            await conn.rollback();
            throw error;
        }
        finally {
            conn.release();
        }
        return res.status(201).json({ success: true, message: 'Candidate invited and linked to staff onboarding', data: { user_id: userId } });
    }
    catch (error) {
        console.error('Candidate hire handoff failed:', error);
        return res.status(500).json({ success: false, message: 'Could not hand off candidate to staff onboarding' });
    }
};
exports.hireCandidate = hireCandidate;
const downloadCandidateResume = async (req, res) => {
    try {
        const applicationId = validId(req.params.applicationId);
        const [rows] = await database_1.pool.execute('SELECT resume_file_path,applicant_name FROM job_applications WHERE id=?', [applicationId]);
        if (!rows.length || !rows[0].resume_file_path)
            return res.status(404).json({ success: false, message: 'Resume not found' });
        const uploadRoot = path_1.default.resolve(process.cwd(), 'uploads', 'resumes');
        const stored = String(rows[0].resume_file_path);
        const filePath = path_1.default.resolve(stored.startsWith('/') ? stored : path_1.default.join(process.cwd(), stored));
        if (!filePath.startsWith(uploadRoot + path_1.default.sep) || !fs_1.default.existsSync(filePath))
            return res.status(404).json({ success: false, message: 'Resume file not found' });
        res.download(filePath, path_1.default.basename(filePath));
    }
    catch (error) {
        console.error('Resume download failed:', error);
        return res.status(500).json({ success: false, message: 'Could not download resume' });
    }
};
exports.downloadCandidateResume = downloadCandidateResume;
const getPublicOpenings = async (_req, res) => {
    try {
        const [rows] = await database_1.pool.execute(`SELECT jp.id,jp.job_opening_id,jp.title,jp.description,jp.location,jp.employment_type,jp.experience_level,
       CASE WHEN jp.show_salary_range=TRUE THEN jp.salary_range_min ELSE NULL END AS salary_range_min,
       CASE WHEN jp.show_salary_range=TRUE THEN jp.salary_range_max ELSE NULL END AS salary_range_max,
       jp.application_deadline,d.name AS department_name
       FROM job_postings jp LEFT JOIN departments d ON d.id=jp.department_id
       JOIN job_openings jo ON jo.id=jp.job_opening_id
       WHERE jp.status='open' AND jp.is_active=TRUE AND jp.closing_date>=CURDATE() AND jp.application_deadline>=CURDATE() AND jo.status='open'
       ORDER BY jp.posted_at DESC`);
        return res.json({ success: true, data: { postings: rows } });
    }
    catch (error) {
        console.error('Public job list failed:', error);
        return res.status(500).json({ success: false, message: 'Could not load job postings' });
    }
};
exports.getPublicOpenings = getPublicOpenings;
const getPublicOpening = async (req, res) => {
    try {
        const postingId = validId(req.params.postingId);
        const [rows] = await database_1.pool.execute(`SELECT jp.id,jp.job_opening_id,jp.title,jp.description,jp.location,jp.employment_type,jp.experience_level,
       CASE WHEN jp.show_salary_range=TRUE THEN jp.salary_range_min ELSE NULL END AS salary_range_min,
       CASE WHEN jp.show_salary_range=TRUE THEN jp.salary_range_max ELSE NULL END AS salary_range_max,
       jp.application_deadline,d.name AS department_name
       FROM job_postings jp LEFT JOIN departments d ON d.id=jp.department_id
       JOIN job_openings jo ON jo.id=jp.job_opening_id
       WHERE jp.id=? AND jp.status='open' AND jp.is_active=TRUE AND jp.closing_date>=CURDATE() AND jp.application_deadline>=CURDATE() AND jo.status='open'`, [postingId]);
        if (!rows.length)
            return res.status(404).json({ success: false, message: 'Job posting not found or closed' });
        return res.json({ success: true, data: { posting: rows[0] } });
    }
    catch (error) {
        console.error('Public job detail failed:', error);
        return res.status(500).json({ success: false, message: 'Could not load job posting' });
    }
};
exports.getPublicOpening = getPublicOpening;
const submitPublicApplication = async (req, res) => {
    const uploadedResumePath = req.file?.path || null;
    const discardUpload = () => { if (uploadedResumePath)
        fs_1.default.unlink(uploadedResumePath, () => undefined); };
    try {
        const postingId = validId(req.params.postingId);
        const name = String(req.body.applicant_name || '').trim();
        const email = cleanEmail(req.body.applicant_email);
        if (!postingId || !name || name.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            discardUpload();
            return res.status(400).json({ success: false, message: 'Name and valid email address are required' });
        }
        if (!['true', '1'].includes(String(req.body.privacy_consent).toLowerCase())) {
            discardUpload();
            return res.status(400).json({ success: false, message: 'Consent to the recruitment privacy notice is required' });
        }
        const [postings] = await database_1.pool.execute(`SELECT jp.id,jp.job_opening_id,jp.title,jp.posted_by,rs.id AS stage_id FROM job_postings jp JOIN job_openings jo ON jo.id=jp.job_opening_id
       LEFT JOIN recruitment_stages rs ON rs.job_opening_id=jo.id AND rs.sort_order=1 AND rs.is_active=TRUE
       WHERE jp.id=? AND jp.status='open' AND jp.is_active=TRUE AND jp.closing_date>=CURDATE() AND jp.application_deadline>=CURDATE() AND jo.status='open'`, [postingId]);
        if (!postings.length) {
            discardUpload();
            return res.status(404).json({ success: false, message: 'This job is no longer accepting applications' });
        }
        const [duplicates] = await database_1.pool.execute('SELECT id FROM job_applications WHERE job_opening_id=? AND applicant_email=? AND decision <> \'withdrawn\' LIMIT 1', [postings[0].job_opening_id, email]);
        const file = req.file;
        if (duplicates.length) {
            discardUpload();
            return res.status(409).json({ success: false, message: 'An application with this email already exists for this job' });
        }
        const resumePath = file ? path_1.default.relative(process.cwd(), file.path) : null;
        const links = req.body.profile_links ? JSON.stringify(req.body.profile_links) : null;
        const [insert] = await database_1.pool.execute(`INSERT INTO job_applications (job_posting_id,job_opening_id,applicant_name,applicant_email,applicant_phone,
       applicant_location,experience_summary,education_summary,profile_links,privacy_consent,privacy_consent_at,resume_file_path,cover_letter,application_status,decision,source,current_stage_id)
       VALUES (?,?,?,?,?,?,?,?,?,TRUE,NOW(),?,?,'under_review','pending','public_posting',?)`, [postingId, postings[0].job_opening_id, name, email, String(req.body.applicant_phone || '').slice(0, 20) || null,
            String(req.body.applicant_location || '').slice(0, 255) || null, String(req.body.experience_summary || '').slice(0, 10000) || null,
            String(req.body.education_summary || '').slice(0, 10000) || null, links, resumePath, String(req.body.cover_letter || '').slice(0, 10000) || null, postings[0].stage_id || null]);
        await database_1.pool.execute('INSERT INTO recruitment_stage_history (job_application_id,from_stage_id,to_stage_id,decision,explanation,changed_by) VALUES (?,NULL,?,\'pending\',\'Public application received\',NULL)', [insert.insertId, postings[0].stage_id || null]);
        const reference = `APP-${String(insert.insertId).padStart(6, '0')}`;
        let confirmationSent = false;
        let emailError = null;
        try {
            if (!process.env.RESEND_API_KEY)
                throw new Error('Email provider is not configured');
            const sent = await resend.emails.send({
                from: `Femtech Recruitment <${emailFrom}>`, to: email,
                subject: `Application received: ${postings[0].title}`,
                html: `<p>Hello ${name.replace(/[&<>"']/g, '')},</p><p>Thank you for applying for <strong>${String(postings[0].title).replace(/[&<>"']/g, '')}</strong>. We have received your application and will contact you about next steps.</p><p>Reference: <strong>${reference}</strong></p><p>Femtech Recruitment</p>`,
                text: `Hello ${name},\n\nThank you for applying for ${postings[0].title}. We have received your application.\nReference: ${reference}\n\nFemtech Recruitment`,
            });
            if (sent.error)
                throw new Error(sent.error.message || 'Email provider rejected confirmation');
            confirmationSent = true;
            await database_1.pool.execute('INSERT INTO recruitment_communications (job_application_id,recipient_email,subject,body,sent_by,delivery_status,provider_message_id) VALUES (?,?,?,?,?,\'sent\',?)', [insert.insertId, email, `Application received: ${postings[0].title}`, `Automated application confirmation (${reference})`, postings[0].posted_by, sent.data?.id || null]);
        }
        catch (mailError) {
            emailError = String(mailError?.message || 'Confirmation email could not be delivered').slice(0, 500);
            await database_1.pool.execute('INSERT INTO recruitment_communications (job_application_id,recipient_email,subject,body,sent_by,delivery_status,error_message) VALUES (?,?,?,?,?,\'failed\',?)', [insert.insertId, email, `Application received: ${postings[0].title}`, `Automated application confirmation (${reference})`, postings[0].posted_by, emailError]).catch(logError => console.error('Could not record confirmation email failure:', logError));
        }
        return res.status(201).json({ success: true, message: 'Application received', data: { reference, confirmation_sent: confirmationSent, confirmation_message: emailError } });
    }
    catch (error) {
        discardUpload();
        console.error('Public application submission failed:', error);
        if (error?.code === 'ER_DUP_ENTRY')
            return res.status(409).json({ success: false, message: 'An application with this email already exists for this job' });
        return res.status(500).json({ success: false, message: 'Could not submit application' });
    }
};
exports.submitPublicApplication = submitPublicApplication;
//# sourceMappingURL=recruitment.controller.js.map