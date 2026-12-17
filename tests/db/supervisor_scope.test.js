// The owner's supervisor rule (docs/orders/2026-12-17.md, "Supervisors"): fix-my-times requests are HR only, and a
// supervisor marks their team with P, A and OD only. Leave is HR only too (permissions: permissions.test.js; slice L, comp-off for extra hours, is retired).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, addDays, row } from './harness.js';

// 2026-12-16 is a Wednesday; 13:00 UTC is 18:30 in India.
const DAY = '2026-12-16';
const NOW = `${DAY}T13:00:00Z`;
const at = (w, fn) => w.db.withClock(NOW, fn);
const ask = (w, who, field = 'check_in') => at(w, () => w.db.rpc(who, 'request_correction', { p: { att_date: DAY, field, time: '09:00', reason: 'Forgot' } }));
const save = (w, who, rows, day = DAY) => at(w, () => w.db.rpc(who, 'save_day', { p_date: day, p_rows: rows }));

describe('fix-my-times requests are HR only', { skip: SKIP }, () => {
  test('a supervisor cannot decide a request of their own team: forbidden, nothing changes, and can_decide is false', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1);
    for (const approve of [true, false]) await rejectsWith(at(w, () => w.db.rpc(w.sup, 'decide_correction', { p_id: r.id, p_approve: approve })), 'forbidden');
    assert.deepEqual(await w.db.sql(`select status from public.correction_requests`), [{ status: 'pending' }]);
    assert.deepEqual(await w.db.sql(`select 1 from public.checkins`), []);
    const mine = await ask(w, w.sup, 'check_out');
    const seen = await at(w, () => w.db.rpc(w.sup, 'get_corrections', { p_status: 'all' }));
    assert.deepEqual(seen.map((x) => [x.id, x.can_decide]), [[mine.id, false]], 'a supervisor sees only their own requests');
    assert.equal((await at(w, () => w.db.rpc(w.hr, 'decide_correction', { p_id: r.id, p_approve: true }))).status, 'approved', 'HR still decides');
  });
});

describe('save_day: a supervisor marks only P, A and OD', { skip: SKIP }, () => {
  test('P, A and OD for the team are saved; every other code is code_not_allowed and nothing is saved', async (t) => {
    const w = await world(t);
    assert.equal((await save(w, w.sup, [row(w.e1, 'P'), row(w.e2, 'A'), row(w.wfh, 'OD')])).saved, 3);
    for (const code of ['CL', 'SL', 'HL', 'LOP', 'CO', 'PERM', 'HOL']) {
      await rejectsWith(save(w, w.sup, [row(w.e1, 'A'), row(w.e2, code)], addDays(DAY, -1)), 'code_not_allowed');
    }
    await rejectsWith(save(w, w.sup, [row(w.wfh, 'WFH')]), 'forbidden'); // as before
    assert.deepEqual((await w.db.sql(`select att_date::text as d, status from public.attendance order by status`)).map((x) => x.status), ['A', 'OD', 'P']);
  });

  test('a supervisor cannot replace a leave or holiday mark, but may resend it unchanged; HR may set any code', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, DAY, 'CL');
    await rejectsWith(save(w, w.sup, [row(w.e1, 'P')]), 'code_not_allowed');
    assert.equal((await save(w, w.sup, [row(w.e1, 'CL'), row(w.e2, 'P')])).saved, 1, 'the unchanged CL row is a no-op');
    assert.equal((await save(w, w.hr, [row(w.e1, 'SL'), row(w.e2, 'HOL')])).saved, 2);
  });
});

describe('leave requests are HR only (Friday)', { skip: SKIP }, () => {
  const leave = (w, who, day) => at(w, () => w.db.rpc(who, 'request_leave', { p: { code: 'LOP', from_date: day, to_date: day, reason: 'Family' } }));

  test('a supervisor cannot decide their team\'s leave: forbidden, nothing is written; they see only their own; HR decides', async (t) => {
    const w = await world(t);
    const r = await leave(w, w.e1, '2026-12-17');
    for (const approve of [true, false]) await rejectsWith(at(w, () => w.db.rpc(w.sup, 'decide_leave', { p_id: r.id, p_approve: approve })), 'forbidden');
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    const mine = await leave(w, w.sup, '2026-12-18');
    const seen = await at(w, () => w.db.rpc(w.sup, 'get_leave_requests', { p_status: 'all' }));
    assert.deepEqual(seen.map((x) => [x.id, x.can_decide]), [[mine.id, false]], 'a supervisor sees only their own requests');
    assert.equal((await at(w, () => w.db.rpc(w.hr, 'decide_leave', { p_id: r.id, p_approve: true }))).written, 1, 'HR still decides');
  });
});
