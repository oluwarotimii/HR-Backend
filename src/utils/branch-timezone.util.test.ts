import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { getBranchLocalClock } from './branch-timezone.util';

test('branch clock uses the branch timezone rather than the server date', () => {
  const instant = new Date('2026-12-02T23:30:00.000Z');
  assert.deepEqual(getBranchLocalClock(instant, 'Africa/Lagos'), {
    date: '2026-12-03',
    time: '00:30'
  });
});

test('branch clock handles a timezone behind UTC', () => {
  const instant = new Date('2026-01-01T01:15:00.000Z');
  assert.deepEqual(getBranchLocalClock(instant, 'America/New_York'), {
    date: '2025-12-31',
    time: '20:15'
  });
});
