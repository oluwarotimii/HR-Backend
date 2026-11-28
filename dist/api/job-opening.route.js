"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_middleware_1 = require("../middleware/auth.middleware");
const job_opening_controller_1 = require("../controllers/job-opening.controller");
const router = (0, express_1.Router)();
router.use(auth_middleware_1.authenticateJWT);
router.get('/', (0, auth_middleware_1.checkPermission)('job_opening:read'), job_opening_controller_1.getJobOpenings);
router.post('/', (0, auth_middleware_1.checkPermission)('job_opening:create'), job_opening_controller_1.createJobOpening);
router.get('/:id', (0, auth_middleware_1.checkPermission)('job_opening:read'), job_opening_controller_1.getJobOpeningById);
router.put('/:id', (0, auth_middleware_1.checkPermission)('job_opening:update'), job_opening_controller_1.updateJobOpening);
exports.default = router;
//# sourceMappingURL=job-opening.route.js.map