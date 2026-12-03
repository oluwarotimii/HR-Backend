"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = require("node:assert");
const node_test_1 = require("node:test");
const branch_timezone_util_1 = require("./branch-timezone.util");
(0, node_test_1.test)('branch clock uses the branch timezone rather than the server date', () => {
    const instant = new Date('2026-12-02T23:30:00.000Z');
    node_assert_1.strict.deepEqual((0, branch_timezone_util_1.getBranchLocalClock)(instant, 'Africa/Lagos'), {
        date: '2026-12-03',
        time: '00:30'
    });
});
(0, node_test_1.test)('branch clock handles a timezone behind UTC', () => {
    const instant = new Date('2026-01-01T01:15:00.000Z');
    node_assert_1.strict.deepEqual((0, branch_timezone_util_1.getBranchLocalClock)(instant, 'America/New_York'), {
        date: '2025-12-31',
        time: '20:15'
    });
});
//# sourceMappingURL=branch-timezone.util.test.js.map