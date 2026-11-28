import { Router } from 'express';
import { authenticateJWT, checkPermission } from '../middleware/auth.middleware';
import {
  createJobOpening,
  getJobOpeningById,
  getJobOpenings,
  updateJobOpening,
} from '../controllers/job-opening.controller';

const router = Router();

router.use(authenticateJWT);
router.get('/', checkPermission('job_opening:read'), getJobOpenings);
router.post('/', checkPermission('job_opening:create'), createJobOpening);
router.get('/:id', checkPermission('job_opening:read'), getJobOpeningById);
router.put('/:id', checkPermission('job_opening:update'), updateJobOpening);

export default router;
