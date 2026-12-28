// Holiday work requests and the closed Sunday for staff (docs/orders/2026-12-17.md, "Holiday work requests", the owner,
// 2026-12-16 20:15 and 20:20). A check-in on a Sunday or company holiday goes to HR; only HR's approval makes the day P.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP } from './harness.js';

const SUN = '2026-12-20';                  // a Sunday after the go-live
const XMAS = '2026-12-25';                 // a Friday, made a company holiday below
const NOW = '2026-12-28T06:00:00Z';        // Monday 11:30 India
const AUTO_HOL = 'Marked automatically: Sunday or company holiday';
const rpc = (w, who, name, args, iso = NOW) => w.db.withClock(iso, () => w.db.rpc(who, name, args));
const checkIn = (w, who, day) => w.db.withClock(`${day}T04:00:00Z`, () => w.db.rpc(who, 'check_in')); // 09:30 India
const labour = (w, ...who) => w.db.sql(`update public.profiles set worker_type = 'labour' where id = any($1::uuid[])`, [who.map((x) => x.id)]);
const holiday = (w, day, iso = '2026-12-14T06:00:00Z') => rpc(w, w.hr, 'upsert_holiday', { p: { holiday_date: day, name: 'Company holiday' } }, iso);
const list = (w, who, p_status = 'all', iso) => rpc(w, who, 'get_holiday_work_requests', { p_status }, iso);
const decide = (w, who, id, ok, reason = null, iso) => rpc(w, who, 'decide_holiday_work', { p_id: id, p_approve: ok, p_reason: reason }, iso);
const nightly = (w, day) => w.db.withClock(`${day}T18:40:00Z`, () => w.db.sql('select private.auto_absent() as n'));
const earned = async (w, who) => Number((await rpc(w, w.hr, 'get_comp_off', { p_employee: who.id }))[0].earned);
const markOf = async (w, who, day) => (await w.db.sql(
  `select a.status, a.note, m.full_name as by from public.attendance a left join public.profiles m on m.id = a.marked_by
    where a.employee_id = $1 and a.att_date = $2`, [who.id, day]))[0] ?? null;
const rowsOf = (w) => w.db.sql(`select p.full_name, h.att_date::text as d, h.status from public.holiday_work_requests h
                                  join public.profiles p on p.id = h.employee_id order by 2, 1`);

describe('staff cannot check in on a Sunday', { skip: SKIP }, () => {
  test('staff, supervisors included, get sunday_closed: no times, no mark, no request; HR can still mark them P', async (t) => {
    const w = await world(t);
    await rejectsWith(checkIn(w, w.e1, SUN), 'sunday_closed');
    await rejectsWith(checkIn(w, w.sup, SUN), 'sunday_closed');
    await rejectsWith(checkIn(w, w.hr, SUN), 'sunday_closed');
    assert.deepEqual(await w.db.sql('select count(*)::int as n from public.checkins'), [{ n: 0 }]);
    assert.deepEqual(await rowsOf(w), []);
    assert.equal((await rpc(w, w.hr, 'save_day', { p_date: SUN, p_rows: [{ employee_id: w.e1.id, status: 'P', note: null }] })).saved, 1);
    assert.deepEqual(await markOf(w, w.e1, SUN), { status: 'P', note: null, by: 'Hana HR' });
  });

  test('labourers, a labour supervisor included, check in on a Sunday; staff check in on a company holiday; a weekday is as before', async (t) => {
    const w = await world(t);
    await labour(w, w.e2, w.sup2);
    assert.equal((await checkIn(w, w.e2, SUN)).att_date, SUN);
    assert.equal((await checkIn(w, w.sup2, SUN)).att_date, SUN);
    await holiday(w, XMAS);
    assert.equal((await checkIn(w, w.e1, XMAS)).att_date, XMAS);
    await checkIn(w, w.e1, '2026-12-24');
    assert.deepEqual(await markOf(w, w.e1, '2026-12-24'), { status: 'P', note: null, by: 'Eve One' });
    for (const [who, day] of [[w.e2, SUN], [w.sup2, SUN], [w.e1, XMAS]]) assert.equal(await markOf(w, who, day), null, 'only the times are kept');
  });
});

describe('a check-in on a Sunday or company holiday creates a request for HR', { skip: SKIP }, () => {
  test('labourers on a Sunday or holiday and staff on a holiday get one waiting request; a weekday gets none', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await holiday(w, XMAS);
    await checkIn(w, w.e2, SUN);
    await checkIn(w, w.e2, XMAS);
    await checkIn(w, w.e1, XMAS);
    await checkIn(w, w.e1, '2026-12-24');
    assert.deepEqual(await rowsOf(w), [
      { full_name: 'Eli Two', d: SUN, status: 'pending' },
      { full_name: 'Eli Two', d: XMAS, status: 'pending' },
      { full_name: 'Eve One', d: XMAS, status: 'pending' }]);
  });

  test('one request per person and day: a second check-in is refused and adds none; the table refuses a second row', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    await rejectsWith(checkIn(w, w.e2, SUN), 'already_checked_in');
    assert.equal((await rowsOf(w)).length, 1);
    await assert.rejects(w.db.sql(`insert into public.holiday_work_requests (employee_id, att_date) values ($1, $2)`, [w.e2.id, SUN]));
  });

  test('a holiday HR adds for today or a past day creates requests for those who checked in, and their check-in P goes back to the automatic HOL; an HR mark stays; a future holiday creates none', async (t) => {
    const w = await world(t);
    await checkIn(w, w.e1, '2026-12-22');
    await checkIn(w, w.e4, '2026-12-22');
    await checkIn(w, w.e2, '2026-12-21');
    await checkIn(w, w.e1, '2026-12-17');                  // before the go-live (2026-12-18)
    await checkIn(w, w.wfh, '2026-12-22');
    await rpc(w, w.hr, 'save_day', { p_date: '2026-12-22', p_rows: [{ employee_id: w.wfh.id, status: 'OD', note: null }] }, '2026-12-22T05:00:00Z');
    await holiday(w, '2026-12-22', '2026-12-22T08:00:00Z'); // today
    await holiday(w, '2026-12-21', NOW);                   // a past day
    await holiday(w, '2026-12-31', NOW);                   // ahead
    await holiday(w, '2026-12-17', NOW);                   // before the go-live: nothing changes
    assert.deepEqual(await rowsOf(w), [
      { full_name: 'Eli Two', d: '2026-12-21', status: 'pending' },
      { full_name: 'Eva Four', d: '2026-12-22', status: 'pending' },
      { full_name: 'Eve One', d: '2026-12-22', status: 'pending' }]);
    for (const [who, day] of [[w.e1, '2026-12-22'], [w.e4, '2026-12-22'], [w.e2, '2026-12-21']]) {
      assert.deepEqual(await markOf(w, who, day), { status: 'HOL', note: AUTO_HOL, by: null });
    }
    assert.deepEqual(await markOf(w, w.e1, '2026-12-17'), { status: 'P', note: null, by: 'Eve One' });
    assert.deepEqual(await markOf(w, w.wfh, '2026-12-22'), { status: 'OD', note: null, by: 'Hana HR' }, "HR's mark stays and gets no request");
    const [log] = (await w.db.auditFor(w.e1, 'update')).filter((a) => a.att_date === '2026-12-22');
    assert.deepEqual([log.changed_by, log.old_value, log.new_value], [w.hr.id, 'P', `HOL: ${AUTO_HOL}`]);
    await holiday(w, '2026-12-22', NOW); // renaming adds nothing
    assert.equal((await rowsOf(w)).length, 3);
  });
});

describe('HR decides holiday work', { skip: SKIP }, () => {
  test('approve: the day becomes P by HR over the automatic HOL (audited) and comp-off follows the rules; approving before the nightly job also works', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await holiday(w, XMAS);
    await checkIn(w, w.e2, SUN);
    await checkIn(w, w.e1, XMAS);
    await nightly(w, SUN);
    const a = (await list(w, w.hr, 'pending', '2026-12-21T06:00:00Z')).find((r) => r.full_name === 'Eli Two');
    const d = await decide(w, w.hr, a.id, true, null, '2026-12-21T06:00:00Z');
    assert.deepEqual([d.status, d.decided_by_name, d.can_decide, d.reason], ['approved', 'Hana HR', false, null]);
    assert.deepEqual(await markOf(w, w.e2, SUN), { status: 'P', note: null, by: 'Hana HR' });
    const [log] = (await w.db.auditFor(w.e2, 'update')).filter((x) => x.att_date === SUN);
    assert.deepEqual([log.changed_by, log.old_value, log.new_value], [w.hr.id, `HOL: ${AUTO_HOL}`, 'P']);
    assert.equal(await earned(w, w.e2), 1, 'a labourer earns for a Sunday');

    const [b] = await list(w, w.hr, 'pending', '2026-12-25T10:00:00Z');
    await decide(w, w.hr, b.id, true, null, '2026-12-25T10:00:00Z'); // the same day, before the job
    assert.deepEqual(await nightly(w, XMAS), [{ n: 9 }], 'the job leaves the approved P');
    assert.deepEqual(await markOf(w, w.e1, XMAS), { status: 'P', note: null, by: 'Hana HR' });
    assert.equal(await earned(w, w.e1), 1, 'staff earn for a company holiday');
  });

  test('reject needs a plain reason: the day stays HOL and nothing is earned; without one nothing changes', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    await nightly(w, SUN);
    const [r] = await list(w, w.hr, 'pending');
    for (const bad of [null, '', '   ', 'two\nlines', 'x'.repeat(301)]) await rejectsWith(decide(w, w.hr, r.id, false, bad), 'invalid_input');
    assert.equal((await list(w, w.hr, 'pending')).length, 1);
    const d = await decide(w, w.hr, r.id, false, '  Not asked to work  ');
    assert.deepEqual([d.status, d.reason], ['rejected', 'Not asked to work']);
    assert.deepEqual(await markOf(w, w.e2, SUN), { status: 'HOL', note: AUTO_HOL, by: null });
    assert.equal(await earned(w, w.e2), 0);
  });

  test('only HR decides, never their own: supervisors and employees are forbidden; decided is already_decided; bad input is invalid_input', async (t) => {
    const w = await world(t);
    await labour(w, w.e2, w.hr);
    await checkIn(w, w.e2, SUN);
    await checkIn(w, w.hr, SUN);
    const rows = await list(w, w.hr2, 'pending');
    const mine = rows.find((r) => r.full_name === 'Hana HR');
    const eli = rows.find((r) => r.full_name === 'Eli Two');
    assert.equal(mine.can_decide, true, 'for another HR');
    await rejectsWith(decide(w, w.hr, mine.id, true), 'forbidden');
    for (const who of [w.sup, w.e1, w.e2]) await rejectsWith(decide(w, who, eli.id, true), 'forbidden');
    await rejectsWith(decide(w, w.hr, eli.id, null), 'invalid_input');
    await rejectsWith(decide(w, w.hr, 999999, true), 'invalid_input');
    assert.equal((await list(w, w.hr, 'pending')).length, 2);
    await decide(w, w.hr2, mine.id, true);
    await rejectsWith(decide(w, w.hr2, mine.id, false, 'Late'), 'already_decided');
  });

  test('approving over a mark a person set is day_marked and nothing changes; approving for someone deactivated is invalid_input', async (t) => {
    const w = await world(t);
    await labour(w, w.e2, w.e1);
    await checkIn(w, w.e2, SUN);
    await checkIn(w, w.e1, SUN);
    await w.db.seedAttendance(w.e2, SUN, 'A');
    await w.db.sql('update public.profiles set active = false where id = $1', [w.e1.id]);
    const rows = await list(w, w.hr, 'pending');
    await rejectsWith(decide(w, w.hr, rows.find((r) => r.full_name === 'Eli Two').id, true), 'day_marked');
    await rejectsWith(decide(w, w.hr, rows.find((r) => r.full_name === 'Eve One').id, true), 'invalid_input');
    assert.equal((await list(w, w.hr, 'pending')).length, 2);
    assert.equal((await markOf(w, w.e2, SUN)).status, 'A');
  });

  test('HR marking the day by hand closes the waiting request; saving the day unchanged does not', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    await nightly(w, SUN);
    const save = (status, note) => rpc(w, w.hr, 'save_day', { p_date: SUN, p_rows: [{ employee_id: w.e2.id, status, note }] });
    assert.equal((await save('HOL', AUTO_HOL)).saved, 0);
    assert.equal((await list(w, w.hr, 'pending')).length, 1);
    await save('P', null);
    const [r] = await list(w, w.hr, 'closed');
    assert.deepEqual([r.status, r.decided_by_name, r.can_decide], ['closed', 'Hana HR', false]);
    await rejectsWith(decide(w, w.hr, r.id, true), 'already_decided');
    assert.equal(await earned(w, w.e2), 1);
  });
});

describe('who sees holiday work requests', { skip: SKIP }, () => {
  test('HR sees all; everyone else only their own (a supervisor never their team\'s); the times are read live from the check-ins', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    const [r] = await list(w, w.hr);
    assert.deepEqual(Object.keys(r).sort(), ['att_date', 'can_decide', 'check_in', 'check_out', 'created_at', 'decided_at',
      'decided_by_name', 'earns', 'employee_id', 'full_name', 'id', 'in_accuracy_m', 'in_lat', 'in_lng', 'lunch_end', 'lunch_start', 'reason', 'status']);  // spec N6: the position, HR only
    assert.deepEqual([r.full_name, r.att_date, r.status, r.can_decide, r.earns, r.check_out], ['Eli Two', SUN, 'pending', true, true, null]);
    assert.equal(Date.parse(r.check_in), Date.parse(`${SUN}T04:00:00Z`));
    await w.db.withClock(`${SUN}T12:30:00Z`, () => w.db.rpc(w.e2, 'check_out'));
    assert.equal(Date.parse((await list(w, w.hr))[0].check_out), Date.parse(`${SUN}T12:30:00Z`));
    const own = await list(w, w.e2);
    assert.deepEqual([own.length, own[0].can_decide, 'in_lat' in own[0], 'in_lng' in own[0], 'in_accuracy_m' in own[0]], [1, false, false, false, false]);
    for (const who of [w.sup, w.e1]) assert.deepEqual(await list(w, who), []);
  });

  test('the status filter: pending by default, each status or all; anything else is invalid_input', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    assert.equal((await rpc(w, w.hr, 'get_holiday_work_requests', {})).length, 1);
    for (const s of ['approved', 'rejected', 'closed']) assert.deepEqual(await list(w, w.hr, s), []);
    for (const bad of [null, 'bogus', 'cancelled']) await rejectsWith(list(w, w.hr, bad), 'invalid_input');
  });

  test('nobody reads or writes the table directly; anon cannot call the RPCs; the backup role reads it', async (t) => {
    const w = await world(t);
    for (const who of ['anon', w.hr, w.e1]) await denied(w.db.query(who, 'select * from public.holiday_work_requests'));
    await denied(w.db.query(w.hr, `insert into public.holiday_work_requests (employee_id, att_date) values ('${w.e1.id}', '${SUN}')`));
    await denied(w.db.rpc('anon', 'get_holiday_work_requests', { p_status: 'all' }));
    await denied(w.db.rpc('anon', 'decide_holiday_work', { p_id: 1, p_approve: true, p_reason: null }));
    assert.deepEqual(await w.db.sql(`select relrowsecurity as rls from pg_class where oid = 'public.holiday_work_requests'::regclass`), [{ rls: true }]);
  });
});

// The master's rulings (docs/orders/2026-12-17.md, "Master's rulings (21:30, after round 2)").
const del = (w, day, iso = NOW) => rpc(w, w.hr, 'delete_holiday', { p_date: day }, iso);
const AUTO_A = 'Marked automatically: no mark and no check-in';

describe('deleting a holiday for today or a past day undoes it', { skip: SKIP }, () => {
  test('a past day: the automatic HOL becomes the check-in\'s own P, or the nightly A where its rules hold, else no mark; waiting requests close; marks a person set stay', async (t) => {
    const w = await world(t);
    const D = '2026-12-22';                                // a Tuesday
    await checkIn(w, w.e1, D);
    await checkIn(w, w.e4, D);
    await nightly(w, D);                                   // A for everyone else
    await holiday(w, D, '2026-12-23T06:00:00Z');           // the A become HOL, e1's and e4's P wait for HR
    const e4 = (await list(w, w.hr, 'pending')).find((r) => r.full_name === 'Eva Four');
    await decide(w, w.hr, e4.id, true);
    await rpc(w, w.hr, 'save_day', { p_date: D, p_rows: [{ employee_id: w.wfh.id, status: 'OD', note: null }] });
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.free.id]);
    await del(w, D);
    assert.deepEqual(await markOf(w, w.e1, D), { status: 'P', note: null, by: 'Eve One' }, 'the check-in\'s own P');
    assert.deepEqual(await markOf(w, w.e4, D), { status: 'P', note: null, by: 'Hana HR' }, 'an approved request\'s P stays');
    assert.deepEqual(await markOf(w, w.wfh, D), { status: 'OD', note: null, by: 'Hana HR' }, 'HR\'s mark stays');
    assert.deepEqual(await markOf(w, w.e2, D), { status: 'A', note: AUTO_A, by: null }, 'the nightly A again');
    assert.equal(await markOf(w, w.free, D), null, 'deactivated: no mark');
    assert.deepEqual((await rowsOf(w)).map((r) => [r.full_name, r.status]), [['Eva Four', 'approved'], ['Eve One', 'closed']]);
    assert.deepEqual((await w.db.auditFor(w.e1)).filter((a) => a.att_date === D).map((a) => [a.old_value, a.new_value]).at(-1), [`HOL: ${AUTO_HOL}`, 'P']);
    assert.equal(await earned(w, w.e1), 0);
  });

  test('today: the automatic HOL becomes the check-in\'s P, and without a check-in no mark (the nightly job decides)', async (t) => {
    const w = await world(t);
    const D = '2026-12-23';
    await checkIn(w, w.e1, D);
    await holiday(w, D, `${D}T05:00:00Z`);
    await w.db.sql(`insert into public.attendance (employee_id, att_date, status, note) values ($1, $2, 'HOL', $3)`, [w.e2.id, D, AUTO_HOL]);
    await del(w, D, `${D}T06:00:00Z`);
    assert.deepEqual(await markOf(w, w.e1, D), { status: 'P', note: null, by: 'Eve One' });
    assert.equal(await markOf(w, w.e2, D), null);
    assert.deepEqual((await rowsOf(w)).map((r) => r.status), ['closed']);
  });

  test('a Sunday stays HOL: deleting a Sunday holiday changes no mark and no request; a future holiday has nothing to undo', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await checkIn(w, w.e2, SUN);
    await holiday(w, SUN, '2026-12-21T06:00:00Z');
    await nightly(w, SUN);
    await del(w, SUN);
    assert.deepEqual(await markOf(w, w.e1, SUN), { status: 'HOL', note: AUTO_HOL, by: null });
    assert.deepEqual(await markOf(w, w.e2, SUN), { status: 'HOL', note: AUTO_HOL, by: null });
    assert.deepEqual((await rowsOf(w)).map((r) => r.status), ['pending']);
    await holiday(w, '2026-12-31', NOW);
    await del(w, '2026-12-31');
    assert.deepEqual(await w.db.sql(`select count(*)::int as n from public.attendance where att_date = '2026-12-31'`), [{ n: 0 }]);
  });
});

describe('time fixes and permissions on a Sunday or company holiday', { skip: SKIP }, () => {
  const ask = (w, who, day, iso = NOW) => rpc(w, who, 'request_correction', { p: { att_date: day, field: 'check_in', time: '09:00', reason: 'Forgot' } }, iso);

  test('an approved fix that adds a check-in on a Sunday (labourers) or holiday (everyone) creates the request; the day stays as it is', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await holiday(w, XMAS);
    for (const [who, day] of [[w.e2, SUN], [w.e1, XMAS]]) {
      const r = await ask(w, who, day);
      await rpc(w, w.hr, 'decide_correction', { p_id: r.id, p_approve: true });
      assert.equal(await markOf(w, who, day), null, 'no P: the work waits for HR');
    }
    assert.deepEqual((await rowsOf(w)).map((r) => [r.full_name, r.d, r.status]), [['Eli Two', SUN, 'pending'], ['Eve One', XMAS, 'pending']]);
  });

  test('staff asking a fix that adds a check-in on a Sunday get sunday_closed; deciding one asked as a labourer is refused too', async (t) => {
    const w = await world(t);
    await rejectsWith(ask(w, w.e1, SUN), 'sunday_closed');
    assert.deepEqual(await w.db.sql('select count(*)::int as n from public.correction_requests'), [{ n: 0 }]);
    await labour(w, w.e1);
    const r = await ask(w, w.e1, SUN);
    await w.db.sql(`update public.profiles set worker_type = 'staff' where id = $1`, [w.e1.id]);
    await rejectsWith(rpc(w, w.hr, 'decide_correction', { p_id: r.id, p_approve: true }), 'sunday_closed');
    assert.deepEqual(await w.db.sql('select status, (select count(*)::int from public.checkins) as n from public.correction_requests'), [{ status: 'pending', n: 0 }]);
    assert.equal((await rpc(w, w.hr, 'decide_correction', { p_id: r.id, p_approve: false })).status, 'rejected');
  });

  test('decide_permission refuses off_day for a day that became a holiday after the request; rejecting still works', async (t) => {
    const w = await world(t);
    const D = '2026-12-24';
    const perm = (who) => rpc(w, who, 'request_permission', { p: { att_date: D, from: '10:00', to: '11:30', reason: 'Bank' } }, '2026-12-22T06:00:00Z');
    const a = await perm(w.e1);
    const b = await perm(w.e2);
    await holiday(w, D, '2026-12-22T07:00:00Z');
    await rejectsWith(rpc(w, w.hr, 'decide_permission', { p_id: a.id, p_approve: true }, '2026-12-22T08:00:00Z'), 'off_day');
    assert.equal(await markOf(w, w.e1, D), null);
    assert.equal((await rpc(w, w.hr, 'decide_permission', { p_id: b.id, p_approve: false }, '2026-12-22T08:00:00Z')).status, 'rejected');
  });
});
