"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getBranchLocalClock = void 0;
const getBranchLocalClock = (instant, timezone) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(instant);
    const value = (type) => parts.find(part => part.type === type)?.value || '';
    return {
        date: `${value('year')}-${value('month')}-${value('day')}`,
        time: `${value('hour')}:${value('minute')}`
    };
};
exports.getBranchLocalClock = getBranchLocalClock;
//# sourceMappingURL=branch-timezone.util.js.map