"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const auth_middleware_1 = require("../middleware/auth.middleware");
const recruitment_controller_1 = require("../controllers/recruitment.controller");
const router = (0, express_1.Router)();
const uploadDir = path_1.default.resolve(process.cwd(), 'uploads', 'resumes');
fs_1.default.mkdirSync(uploadDir, { recursive: true });
const resumeUpload = (0, multer_1.default)({
    storage: multer_1.default.diskStorage({
        destination: (_req, _file, cb) => cb(null, uploadDir),
        filename: (_req, file, cb) => cb(null, `${crypto_1.default.randomUUID()}${path_1.default.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
        const ext = path_1.default.extname(file.originalname).toLowerCase();
        const allowedMime = {
            '.pdf': ['application/pdf'],
            '.doc': ['application/msword', 'application/octet-stream'],
            '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
        };
        const allowed = Boolean(allowedMime[ext]?.includes(file.mimetype));
        if (!allowed)
            return cb(new Error('Resume must be a PDF, DOC, or DOCX file'));
        return cb(null, true);
    },
});
const publicApplyLimit = (0, express_rate_limit_1.default)({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false });
router.get('/public/jobs', recruitment_controller_1.getPublicOpenings);
router.get('/public/jobs/:postingId', recruitment_controller_1.getPublicOpening);
router.post('/public/jobs/:postingId/apply', publicApplyLimit, (req, res, next) => {
    resumeUpload.single('resume')(req, res, error => {
        if (error)
            return res.status(400).json({ success: false, message: error.message || 'Invalid resume upload' });
        const file = req.file;
        if (file) {
            const header = Buffer.alloc(8);
            const fd = fs_1.default.openSync(file.path, 'r');
            try {
                fs_1.default.readSync(fd, header, 0, 8, 0);
            }
            finally {
                fs_1.default.closeSync(fd);
            }
            const ext = path_1.default.extname(file.originalname).toLowerCase();
            const valid = ext === '.pdf' ? header.toString('utf8', 0, 5) === '%PDF-'
                : ext === '.doc' ? header[0] === 0xD0 && header[1] === 0xCF && header[2] === 0x11 && header[3] === 0xE0
                    : header[0] === 0x50 && header[1] === 0x4B;
            if (!valid) {
                fs_1.default.unlink(file.path, () => undefined);
                return res.status(400).json({ success: false, message: 'The uploaded file does not match its PDF, DOC, or DOCX file type' });
            }
        }
        return next();
    });
}, recruitment_controller_1.submitPublicApplication);
router.use(auth_middleware_1.authenticateJWT);
router.get('/openings/:openingId/stages', (0, auth_middleware_1.checkPermission)('job_application:read'), recruitment_controller_1.getPipelineStages);
router.post('/openings/:openingId/stages', (0, auth_middleware_1.checkPermission)('job_opening:update'), recruitment_controller_1.createPipelineStage);
router.get('/openings/:openingId/applications', (0, auth_middleware_1.checkPermission)('job_application:read'), recruitment_controller_1.listOpeningApplications);
router.post('/openings/:openingId/applications', (0, auth_middleware_1.checkPermission)('job_application:create'), (req, res, next) => {
    resumeUpload.single('resume')(req, res, error => {
        if (error)
            return res.status(400).json({ success: false, message: error.message || 'Invalid resume upload' });
        const file = req.file;
        if (file) {
            const header = Buffer.alloc(8);
            const fd = fs_1.default.openSync(file.path, 'r');
            try {
                fs_1.default.readSync(fd, header, 0, 8, 0);
            }
            finally {
                fs_1.default.closeSync(fd);
            }
            const ext = path_1.default.extname(file.originalname).toLowerCase();
            const valid = ext === '.pdf' ? header.toString('utf8', 0, 5) === '%PDF-'
                : ext === '.doc' ? header[0] === 0xD0 && header[1] === 0xCF && header[2] === 0x11 && header[3] === 0xE0
                    : header[0] === 0x50 && header[1] === 0x4B;
            if (!valid) {
                fs_1.default.unlink(file.path, () => undefined);
                return res.status(400).json({ success: false, message: 'The uploaded file does not match its PDF, DOC, or DOCX file type' });
            }
        }
        return next();
    });
}, recruitment_controller_1.createSourcedApplication);
router.get('/applications/:applicationId', (0, auth_middleware_1.checkPermission)('job_application:read'), recruitment_controller_1.getApplicationDetails);
router.patch('/applications/:applicationId/stage', (0, auth_middleware_1.checkPermission)('job_application:update'), recruitment_controller_1.changeApplicationStage);
router.post('/applications/:applicationId/notes', (0, auth_middleware_1.checkPermission)('job_application:comment'), recruitment_controller_1.addInterviewNote);
router.post('/applications/:applicationId/email', (0, auth_middleware_1.checkPermission)('job_application:email'), recruitment_controller_1.sendCandidateEmail);
router.post('/applications/:applicationId/hire', (0, auth_middleware_1.checkPermission)('job_application:update'), (0, auth_middleware_1.checkPermission)('staff:create'), recruitment_controller_1.hireCandidate);
router.get('/applications/:applicationId/resume', (0, auth_middleware_1.checkPermission)('job_application:read'), recruitment_controller_1.downloadCandidateResume);
exports.default = router;
//# sourceMappingURL=recruitment.route.js.map