import { Request, Response } from 'express';
import { pool } from '../config/database';
import { notificationService } from '../services/notification.service';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

// Set up multer for file uploads
const resumeDirectory = path.resolve(process.cwd(), 'uploads', 'resumes');
fs.mkdirSync(resumeDirectory, { recursive: true });
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, resumeDirectory);
  },
  filename: (req, file, cb) => {
    cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
  }
});

export const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = (ext === '.pdf' && file.mimetype === 'application/pdf')
      || (ext === '.doc' && ['application/msword','application/octet-stream'].includes(file.mimetype))
      || (ext === '.docx' && ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/zip','application/octet-stream'].includes(file.mimetype));
    if (!allowed) return cb(new Error('Resume must be a PDF, DOC, or DOCX file'));
    cb(null, true);
  },
});

/**
 * Submit a job application
 */
export const submitJobApplication = async (req: Request, res: Response) => {
  try {
    const { job_posting_id, applicant_name, applicant_email, applicant_phone, applicant_location, experience_summary, education_summary, cover_letter, privacy_consent } = req.body;

    // Validate required fields
    if (!job_posting_id || !applicant_name || !applicant_email) {
      if (req.file) fs.unlink(req.file.path,()=>undefined);
      return res.status(400).json({
        success: false,
        message: 'Job posting ID, applicant name, and applicant email are required'
      });
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(applicant_email)) {
      if (req.file) fs.unlink(req.file.path,()=>undefined);
      return res.status(400).json({
        success: false,
        message: 'Invalid email format'
      });
    }
    if (!['true','1'].includes(String(privacy_consent).toLowerCase())) {
      if (req.file) fs.unlink(req.file.path,()=>undefined);
      return res.status(400).json({ success:false,message:'Consent to the recruitment privacy notice is required' });
    }

    // Check if job posting exists and is still open
    const [jobPostingRows]: any = await pool.execute(
      `SELECT jp.*,jo.status AS opening_status,rs.id AS first_stage_id
       FROM job_postings jp JOIN job_openings jo ON jo.id=jp.job_opening_id
       LEFT JOIN recruitment_stages rs ON rs.job_opening_id=jo.id AND rs.sort_order=1 AND rs.is_active=TRUE
       WHERE jp.id = ? AND jp.status = ? AND jp.is_active = TRUE AND jp.closing_date >= CURDATE() AND jp.application_deadline >= CURDATE() AND jo.status='open'`,
      [job_posting_id, 'open']
    );

    if (jobPostingRows.length === 0) {
      if (req.file) fs.unlink(req.file.path,()=>undefined);
      return res.status(404).json({
        success: false,
        message: 'Job posting not found, closed, or expired'
      });
    }

    const jobPosting = jobPostingRows[0];

    // Check if applicant has already applied for this job
    const [existingApplicationRows]: any = await pool.execute(
      'SELECT id FROM job_applications WHERE job_opening_id = ? AND applicant_email = ? AND decision <> \'withdrawn\'',
      [jobPostingRows[0].job_opening_id, String(applicant_email).trim().toLowerCase()]
    );

    if (existingApplicationRows.length > 0) {
      if (req.file) fs.unlink(req.file.path,()=>undefined);
      return res.status(400).json({
        success: false,
        message: 'You have already applied for this position'
      });
    }

    // Handle resume upload if present
    let resumeFilePath = null;
    if (req.file) {
      resumeFilePath = path.relative(process.cwd(),req.file.path);
    }

    // Create the job application
    const [result]: any = await pool.execute(
      `INSERT INTO job_applications 
       (job_posting_id,job_opening_id,current_stage_id,applicant_name,applicant_email,applicant_phone,applicant_location,experience_summary,education_summary,privacy_consent,privacy_consent_at,resume_file_path,cover_letter,application_status,decision,source)
       VALUES (?,?,?,?,?,?,?,?,?,TRUE,NOW(),?,?,'under_review','pending','public_posting')`,
      [
        job_posting_id,
        jobPosting.job_opening_id,
        jobPosting.first_stage_id || null,
        applicant_name,
        String(applicant_email).trim().toLowerCase(),
        applicant_phone || null,
        applicant_location || null,
        experience_summary || null,
        education_summary || null,
        resumeFilePath,
        cover_letter || null,
      ]
    );

    const applicationId = result.insertId;
    await pool.execute('INSERT INTO recruitment_stage_history (job_application_id,from_stage_id,to_stage_id,decision,explanation,changed_by) VALUES (?,NULL,?,\'pending\',\'Public application received\',NULL)',[applicationId,jobPosting.first_stage_id||null]);

    // Get the created application
    const [applicationRows]: any = await pool.execute(
      `SELECT ja.id,ja.applicant_name,ja.applicant_email,ja.application_status,ja.decision,ja.applied_at,jp.title as job_title, jp.closing_date
       FROM job_applications ja
       JOIN job_postings jp ON ja.job_posting_id = jp.id
       WHERE ja.id = ?`,
      [applicationId]
    );

    // Queue application confirmation notification
    try {
      const reference=`APP-${String(applicationId).padStart(6,'0')}`;
      const message:any=await resend.emails.send({from:`Femtech Recruitment <${process.env.EMAIL_FROM||'recruitment@femtechaccess.com.ng'}>`,to:String(applicant_email).trim().toLowerCase(),subject:`Application received: ${jobPosting.title}`,text:`Hello ${applicant_name},\n\nWe received your application for ${jobPosting.title}. Reference: ${reference}`,html:`<p>Hello ${String(applicant_name).replace(/[&<>"']/g,'')},</p><p>We received your application for <strong>${String(jobPosting.title).replace(/[&<>"']/g,'')}</strong>.</p><p>Reference: <strong>${reference}</strong></p>`});
      if(message.error)throw new Error(message.error.message||'Email provider rejected confirmation');
      await pool.execute('INSERT INTO recruitment_communications (job_application_id,recipient_email,subject,body,sent_by,delivery_status,provider_message_id) VALUES (?,?,?,?,?,\'sent\',?)',[applicationId,String(applicant_email).trim().toLowerCase(),`Application received: ${jobPosting.title}`,`Automated application confirmation (${reference})`,jobPosting.posted_by,message.data?.id||null]);
    } catch (notificationError) {
      console.error('Error queuing application confirmation notification:', notificationError);
      await pool.execute('INSERT INTO recruitment_communications (job_application_id,recipient_email,subject,body,sent_by,delivery_status,error_message) VALUES (?,?,?,?,?,\'failed\',?)',[applicationId,String(applicant_email).trim().toLowerCase(),`Application received: ${jobPosting.title}`,'Automated application confirmation',jobPosting.posted_by,String((notificationError as any)?.message||'Email could not be sent').slice(0,500)]).catch(()=>undefined);
    }

    return res.status(201).json({
      success: true,
      message: 'Job application submitted successfully',
      data: {
        application: applicationRows[0]
      }
    });
  } catch (error) {
    if (req.file) fs.unlink(req.file.path,()=>undefined);
    console.error('Error submitting job application:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while submitting job application'
    });
  }
};

/**
 * Get application by ID (for applicants to check their application status)
 */
export const getApplicationById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const currentUser = (req as any).currentUser;

    // Get application details
    const [rows]: any = await pool.execute(
      `SELECT ja.id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,ja.application_status,ja.decision,ja.applied_at,
              jp.title as job_title, jp.department_id, d.name as department_name
       FROM job_applications ja
       JOIN job_postings jp ON ja.job_posting_id = jp.id
       LEFT JOIN departments d ON jp.department_id = d.id
       WHERE ja.id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Application not found'
      });
    }

    const application = rows[0];

    // Check if the current user is authorized to view this application
    // Either the applicant themselves or an authorized HR person
    const isApplicant = application.applicant_email === currentUser?.email;
    const permissions: string[] = currentUser?.permissions || [];
    const isAuthorizedHR = permissions.includes('*') || permissions.includes('job_application:read');

    if (!isApplicant && !isAuthorizedHR) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized to view this application'
      });
    }

    return res.json({
      success: true,
      data: {
        application
      }
    });
  } catch (error) {
    console.error('Error fetching application:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching application'
    });
  }
};

/**
 * Get applications by job posting
 */
export const getApplicationsByJobPosting = async (req: Request, res: Response) => {
  try {
    const { job_posting_id } = req.params;

    // Check if current user is authorized to view applications for this job
    const [jobPostingRows]: any = await pool.execute(
      'SELECT * FROM job_postings WHERE id = ?',
      [job_posting_id]
    );

    if (jobPostingRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Job posting not found'
      });
    }

    const jobPosting = jobPostingRows[0];
    // Route middleware authorizes this list through job_application:read.

    // Get applications for this job posting
    const [rows]: any = await pool.execute(
      `SELECT ja.id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,ja.application_status,ja.decision,ja.applied_at,
              u.full_name as reviewed_by_name
       FROM job_applications ja
       LEFT JOIN users u ON ja.reviewed_by = u.id
       WHERE ja.job_posting_id = ?
       ORDER BY ja.applied_at DESC`,
      [job_posting_id]
    );

    return res.json({
      success: true,
      data: {
        applications: rows
      }
    });
  } catch (error) {
    console.error('Error fetching applications by job posting:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching applications'
    });
  }
};

/**
 * Get applications by applicant email
 */
export const getApplicationsByApplicant = async (req: Request, res: Response) => {
  try {
    const { email } = req.params;
    const currentUser = (req as any).currentUser;

    // Check if the current user is authorized to view these applications
    if (currentUser?.email !== email) {
      const permissions: string[] = currentUser?.permissions || [];
      const isAuthorizedHR = permissions.includes('*') || permissions.includes('job_application:read');
      if (!isAuthorizedHR) {
        return res.status(403).json({
          success: false,
          message: 'Unauthorized to view applications for this email'
        });
      }
    }

    // Get applications by applicant email
    const [rows]: any = await pool.execute(
      `SELECT ja.id,ja.applicant_name,ja.applicant_email,ja.applicant_phone,ja.application_status,ja.decision,ja.applied_at,
              jp.title as job_title, jp.department_id, d.name as department_name
       FROM job_applications ja
       JOIN job_postings jp ON ja.job_posting_id = jp.id
       LEFT JOIN departments d ON jp.department_id = d.id
       WHERE ja.applicant_email = ?
       ORDER BY ja.applied_at DESC`,
      [email]
    );

    return res.json({
      success: true,
      data: {
        applications: rows
      }
    });
  } catch (error) {
    console.error('Error fetching applications by applicant:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching applications'
    });
  }
};
