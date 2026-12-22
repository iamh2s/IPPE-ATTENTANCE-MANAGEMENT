// Loophole hunt (tester, 2026-12-22): a screen rule that is wrong on c09ac63. { todo: 'bug' } keeps the suite green until it is fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leaveProblem } from '../js/leave-rules.js';

test('LH-06 (Medium) leave over 31 Dec to 1 Jan is refused up front, and the text says to split it at the year end', { todo: 'bug' }, () => {
  // The server refuses a request that spans two years (invalid_input). The screen sends it anyway and shows
  // "Check the days: the first day at most 7 days ago, the last at most 90 days ahead, ..." which does not say why.
  const msg = leaveProblem({ code: 'CL', from: '2026-12-31', to: '2027-01-04', reason: 'Trip', today: '2026-12-23', holidays: new Set() });
  assert.match(msg, /year/i);
});
