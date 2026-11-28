import { Router } from 'express';
import {
  submitJobApplication,
  getApplicationById,
  getApplicationsByJobPosting,
  getApplicationsByApplicant
} from '../controllers/application-submission.controller';
import { upload } from '../controllers/application-submission.controller';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import rateLimit from 'express-rate-limit';

const router = Router();
const publicApplicationLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false });

// Public route for job seekers to submit applications
router.post('/', publicApplicationLimit, upload.single('resume'), submitJobApplication);

// Protected routes for applicants and HR to view applications
router.use(authenticateJWT);

// Routes for applicants to check their application status
router.get('/my-applications/:email', getApplicationsByApplicant);
router.get('/:id', getApplicationById);

// Route for HR to get applications for a specific job posting
router.get('/by-job/:job_posting_id', checkPermission('job_application:read'), getApplicationsByJobPosting);

export default router;
