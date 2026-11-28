"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const application_submission_controller_1 = require("../controllers/application-submission.controller");
const application_submission_controller_2 = require("../controllers/application-submission.controller");
const auth_middleware_1 = require("../middleware/auth.middleware");
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const router = (0, express_1.Router)();
const publicApplicationLimit = (0, express_rate_limit_1.default)({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false });
router.post('/', publicApplicationLimit, application_submission_controller_2.upload.single('resume'), application_submission_controller_1.submitJobApplication);
router.use(auth_middleware_1.authenticateJWT);
router.get('/my-applications/:email', application_submission_controller_1.getApplicationsByApplicant);
router.get('/:id', application_submission_controller_1.getApplicationById);
router.get('/by-job/:job_posting_id', (0, auth_middleware_1.checkPermission)('job_application:read'), application_submission_controller_1.getApplicationsByJobPosting);
exports.default = router;
//# sourceMappingURL=application-submission.route.js.map