// Loophole hunt (tester, 2026-12-22): each test shows one bug found on c09ac63 and passes once the bug is fixed.
// They are marked { todo: 'bug' } so the suite stays green while the bug stands; remove the mark with the fix.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP } from './harness.js';

const NOW = '2026-12-23T05:00:00Z'; // Wednesday 10:30 India
const rpc = (w, who, name, args, iso = NOW) => w.db.withClock(iso, () => w.db.rpc(who, name, args));
const approvedLeave = async (w, who, day) => {
  const r = await rpc(w, who, 'request_leave', { p: { code: 'CL', from_date: day, to_date: day, reason: 'Family' } });
  await rpc(w, w.hr, 'decide_leave', { p_id: r.id, p_approve: true });
};

describe('loopholes found by the tester (todo until fixed)', { skip: SKIP }, () => {
  test('LH-01 (Low) a permission cannot be asked for a day that is already approved leave', async (t) => {
    const w = await world(t);
    await approvedLeave(w, w.e1, '2026-12-29');
    // Today the request is accepted and HR can only reject it later (decide_permission says day_marked).
    await rejectsWith(rpc(w, w.e1, 'request_permission', { p: { att_date: '2026-12-29', from: '10:00', to: '11:00', reason: 'Bank' } }), 'overlap');
  });

  test('LH-02 (Low) an OD cannot be asked for a day that is already approved leave', async (t) => {
    const w = await world(t);
    await approvedLeave(w, w.e1, '2026-12-29');
    await rejectsWith(rpc(w, w.e1, 'request_od', { p: { att_date: '2026-12-29', from: '10:00', to: '16:00', place: 'Client', reason: 'Visit' } }), 'overlap');
  });

  test('LH-03 (Low) the People form (upsert_employee) refuses a name that starts with = + - @', async (t) => {
    const w = await world(t);
    // import_employees refuses this; upsert_employee stores it.
    await assert.rejects(rpc(w, w.hr, 'upsert_employee', { p: { emp_code: 'N5', full_name: '=SUM(A1)', email: 'n5@example.com' } }), /invalid_input/);
    // a department too, trimmed as stored (none on the list can start so: save_department refuses it)
    await assert.rejects(rpc(w, w.hr, 'upsert_employee', { p: { emp_code: 'N6', full_name: 'Nia', email: 'n6@example.com', department: ' +Sales' } }), /invalid_input/);
  });

  test('LH-04 (Low) import_employees refuses a formula name that begins with a space', async (t) => {
    const w = await world(t);
    // The check runs before the name is trimmed, so " =cmd|x" passes and is stored as "=cmd|x".
    await assert.rejects(rpc(w, w.hr, 'import_employees', { p: [{ emp_code: 'N2', full_name: ' =cmd|x', email: 'n2@example.com' }] }), /invalid_input/);
  });

  test('LH-05 (Low) night_close also closes a row left open from an earlier night (a missed run)', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    const day = '2026-12-28';
    await w.db.withClock(new Date(`${day}T09:00:00+05:30`).toISOString(), () => w.db.rpc(w.e1, 'check_in', { p_lat: 13.0827, p_lng: 80.2707, p_accuracy: 20 }));
    await w.db.sql(`update public.checkins set check_out = null where employee_id = $1`, [w.e1.id]);
    // night_close ran on 2026-12-29 at 00:05 and failed; it runs again two nights later.
    await w.db.withClock(new Date('2026-12-30T00:05:00+05:30').toISOString(), () => w.db.sql('select private.night_close()'));
    const [r] = await w.db.sql(`select check_out from public.checkins where employee_id = $1 and att_date = $2`, [w.e1.id, day]);
    assert.ok(r.check_out, 'the old row is closed, not ON for ever');
  });
});
