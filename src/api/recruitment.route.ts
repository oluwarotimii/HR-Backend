import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import {
  addInterviewNote,
  changeApplicationStage,
  createPipelineStage,
  createSourcedApplication,
  downloadCandidateResume,
  getApplicationDetails,
  getPipelineStages,
  getPublicOpening,
  getPublicOpenings,
  hireCandidate,
  listOpeningApplications,
  sendCandidateEmail,
  submitPublicApplication,
} from '../controllers/recruitment.controller';

const router = Router();
const uploadDir = path.resolve(process.cwd(), 'uploads', 'resumes');
fs.mkdirSync(uploadDir, { recursive: true });
const resumeUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedMime: Record<string,string[]> = {
      '.pdf':['application/pdf'],
      '.doc':['application/msword','application/octet-stream'],
      '.docx':['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/zip','application/octet-stream'],
    };
    const allowed = Boolean(allowedMime[ext]?.includes(file.mimetype));
    if (!allowed) return cb(new Error('Resume must be a PDF, DOC, or DOCX file'));
    return cb(null, true);
  },
});
const publicApplyLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false });

// Candidate facing routes intentionally do not require a Femtech account.
router.get('/public/jobs', getPublicOpenings);
router.get('/public/jobs/:postingId', getPublicOpening);
router.post('/public/jobs/:postingId/apply', publicApplyLimit, (req, res, next) => {
  resumeUpload.single('resume')(req, res, error => {
    if (error) return res.status(400).json({ success: false, message: error.message || 'Invalid resume upload' });
    const file = (req as any).file as Express.Multer.File | undefined;
    if (file) {
      const header = Buffer.alloc(8);
      const fd = fs.openSync(file.path, 'r');
      try { fs.readSync(fd, header, 0, 8, 0); } finally { fs.closeSync(fd); }
      const ext = path.extname(file.originalname).toLowerCase();
      const valid = ext === '.pdf' ? header.toString('utf8',0,5) === '%PDF-'
        : ext === '.doc' ? header[0] === 0xD0 && header[1] === 0xCF && header[2] === 0x11 && header[3] === 0xE0
        : header[0] === 0x50 && header[1] === 0x4B;
      if (!valid) {
        fs.unlink(file.path, () => undefined);
        return res.status(400).json({ success:false,message:'The uploaded file does not match its PDF, DOC, or DOCX file type' });
      }
    }
    return next();
  });
}, submitPublicApplication);

router.use(authenticateJWT);
router.get('/openings/:openingId/stages', checkPermission('job_application:read'), getPipelineStages);
router.post('/openings/:openingId/stages', checkPermission('job_opening:update'), createPipelineStage);
router.get('/openings/:openingId/applications', checkPermission('job_application:read'), listOpeningApplications);
router.post('/openings/:openingId/applications', checkPermission('job_application:create'), (req, res, next) => {
  resumeUpload.single('resume')(req, res, error => {
    if (error) return res.status(400).json({ success: false, message: error.message || 'Invalid resume upload' });
    const file = (req as any).file as Express.Multer.File | undefined;
    if (file) {
      const header = Buffer.alloc(8);
      const fd = fs.openSync(file.path, 'r');
      try { fs.readSync(fd, header, 0, 8, 0); } finally { fs.closeSync(fd); }
      const ext = path.extname(file.originalname).toLowerCase();
      const valid = ext === '.pdf' ? header.toString('utf8', 0, 5) === '%PDF-'
        : ext === '.doc' ? header[0] === 0xD0 && header[1] === 0xCF && header[2] === 0x11 && header[3] === 0xE0
        : header[0] === 0x50 && header[1] === 0x4B;
      if (!valid) {
        fs.unlink(file.path, () => undefined);
        return res.status(400).json({ success: false, message: 'The uploaded file does not match its PDF, DOC, or DOCX file type' });
      }
    }
    return next();
  });
}, createSourcedApplication);
router.get('/applications/:applicationId', checkPermission('job_application:read'), getApplicationDetails);
router.patch('/applications/:applicationId/stage', checkPermission('job_application:update'), changeApplicationStage);
router.post('/applications/:applicationId/notes', checkPermission('job_application:comment'), addInterviewNote);
router.post('/applications/:applicationId/email', checkPermission('job_application:email'), sendCandidateEmail);
router.post('/applications/:applicationId/hire', checkPermission('job_application:update'), checkPermission('staff:create'), hireCandidate);
router.get('/applications/:applicationId/resume', checkPermission('job_application:read'), downloadCandidateResume);

export default router;
