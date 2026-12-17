// Slice Q (Friday): get_history, the attendance history screen's one read. docs/orders/2026-12-17.md, "Attendance history".
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP } from './harness.js';

const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
const at = (w, fn) => w.db.withClock(NOW, fn);
const history = (w, who, from, to, person) => at(w, () => w.db.rpc(who, 'get_history', { p_from: from, p_to: to, ...(person ? { p_person: person.id } : {}) }));
const days = (h) => h.days.map((d) => [d.full_name ?? d.employee_id, d.att_date, d.status]);

describe('get_history (slice Q)', { skip: SKIP }, () => {
  test('one row per person and day that has a record: the mark, the check-in times and an approved permission together', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.attendance (employee_id, att_date, status, note, marked_by) values ($1, '2026-12-14', 'P', 'Site visit', $2)`, [w.e1.id, w.sup.id]);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out, auto_out)
                    values ($1, '2026-12-14', '2026-12-14 03:40:00+00', '2026-12-14 07:30:00+00', '2026-12-14 08:15:00+00', '2026-12-14 12:30:00+00', true),
                           ($1, '2026-12-15', '2026-12-15 03:35:00+00', null, null, null, false)`, [w.e1.id]);
    await w.db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
                    values ($1, '2026-12-15', 600, 690, 'Bank', 'approved', $2, now()), ($1, '2026-12-11', 600, 660, 'No', 'rejected', $2, now())`, [w.e1.id, w.hr.id]);
    await w.db.sql(`insert into public.attendance (employee_id, att_date, status, note) values ($1, '2026-12-10', 'A', 'Marked automatically: no mark and no check-in')`, [w.e1.id]);
    const h = await history(w, w.hr, '2026-12-01', '2026-12-31', w.e1);
    assert.deepEqual(h.days.map((d) => [d.att_date, d.status]), [['2026-12-10', 'A'], ['2026-12-14', 'P'], ['2026-12-15', null]], 'the rejected permission day has no record');
    const [a, p, c] = h.days;
    assert.deepEqual([a.auto, a.marked_by_name, p.auto], [true, null, false]);
    assert.deepEqual([p.employee_id, p.note, p.marked_by_name, p.auto_out, p.perm_from, p.perm_to], [w.e1.id, 'Site visit', 'Sam Supervisor', true, null, null]);
    assert.deepEqual([p.check_in, p.lunch_start, p.lunch_end, p.check_out].map((x) => new Date(x).toISOString()),
      ['2026-12-14T03:40:00.000Z', '2026-12-14T07:30:00.000Z', '2026-12-14T08:15:00.000Z', '2026-12-14T12:30:00.000Z']);
    assert.deepEqual([c.check_out, c.perm_from, c.perm_to, c.note], [null, '10:00', '11:30', null]);
    assert.deepEqual(h.people.map((x) => [x.full_name, x.emp_code, x.worker_type, x.role, x.supervisor_name, x.wfh_eligible, x.active]),
      [['Eve One', 'E1', 'staff', 'employee', 'Sam Supervisor', false, true]]);
    assert.deepEqual(Object.keys(h.people[0]).sort(), ['active', 'date_of_leaving', 'department', 'doj', 'emp_code', 'full_name', 'id', 'phone',
      'role', 'supervisor_name', 'wfh_eligible', 'worker_type']);
  });

  test('who sees whom: HR everyone; a supervisor the team and themselves, with phone and doj; an employee only themselves; marked by is HR\'s', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set phone = '98765 43210', doj = '2024-01-10' where id = $1`, [w.e2.id]);
    for (const who of [w.e2, w.e4, w.sup]) await w.db.seedAttendance(who, '2026-12-14', 'P');
    await w.db.sql(`insert into public.attendance (employee_id, att_date, status, marked_by) values ($1, '2026-12-14', 'P', $2)`, [w.e1.id, w.hr.id]);
    const names = (h) => h.people.map((x) => x.full_name);
    assert.deepEqual(names(await history(w, w.e1, '2026-12-01', '2026-12-31')), ['Eve One']);
    assert.deepEqual(days(await history(w, w.e1, '2026-12-01', '2026-12-31')).length, 1);
    const sup = await history(w, w.sup, '2026-12-01', '2026-12-31');
    assert.deepEqual(names(sup), ['Eli Two', 'Eve One', 'Olly Off', 'Sam Supervisor', 'Wes Wfh']);
    assert.deepEqual(sup.people.filter((x) => x.full_name === 'Eli Two').map((x) => [x.phone, x.doj]), [['98765 43210', '2024-01-10']]);
    assert.equal(sup.days.length, 3);
    assert.ok(sup.days.every((d) => d.marked_by_name === null), 'only HR sees who marked');
    const all = (await history(w, w.hr, '2026-12-01', '2026-12-31')).days;
    assert.equal(all.length, 4);
    assert.equal(all.find((d) => d.employee_id === w.e1.id).marked_by_name, 'Hana HR');
    await rejectsWith(history(w, w.e1, '2026-12-01', '2026-12-31', w.e2), 'forbidden');
    await rejectsWith(history(w, w.sup, '2026-12-01', '2026-12-31', w.e4), 'forbidden');
    assert.deepEqual(names(await history(w, w.sup, '2026-12-01', '2026-12-31', w.e2)), ['Eli Two']);
  });

  test('limits: one person at most 366 days, everyone at most 31; a reversed range is range_too_large; a missing date invalid_input', async (t) => {
    const w = await world(t);
    assert.deepEqual((await history(w, w.hr, '2025-12-31', '2026-12-31', w.e1)).days, []); // 366 days
    await rejectsWith(history(w, w.hr, '2025-12-30', '2026-12-31', w.e1), 'range_too_large'); // 367 days
    assert.deepEqual((await history(w, w.hr, '2026-12-01', '2026-12-31')).days, []);
    await rejectsWith(history(w, w.hr, '2026-11-30', '2026-12-31'), 'range_too_large'); // 32 days, everyone
    await rejectsWith(history(w, w.hr, '2026-12-31', '2026-12-01', w.e1), 'range_too_large');
    await rejectsWith(at(w, () => w.db.rpc(w.hr, 'get_history', { p_from: null, p_to: '2026-12-31' })), 'invalid_input');
    await rejectsWith(at(w, () => w.db.rpc(w.off, 'get_history', { p_from: '2026-12-01', p_to: '2026-12-31' })), 'inactive');
  });
});
