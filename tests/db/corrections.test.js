// "Fix my times": correction_requests, request_correction, get_corrections, decide_correction (docs/CONTRACT.md sections 6 to 8).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, SCHEMA_FILE, addDays } from './harness.js';

// 2026-12-16 is a Wednesday. 04:00 UTC is 09:30 in India. Requests are made at 13:00 UTC (18:30 IST) unless said otherwise.
const DAY = '2026-12-16';
const Z = (hm, day = DAY) => `${day}T${hm}:00Z`;
const NOW = Z('13:00');
const ms = (x) => (x == null ? null : new Date(x).getTime());
const at = (w, iso, fn) => w.db.withClock(iso, fn);
const req = (w, who, p, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'request_correction', { p }));
const list = (w, who, status, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'get_corrections', status === undefined ? {} : { p_status: status }));
const decide = (w, who, id, approve, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'decide_correction', { p_id: id, p_approve: approve }));
/** A checkins row as the check-in RPCs would leave it (inserted from the SQL editor). */
const dayRow = (w, emp, { day = DAY, ci = Z('04:00', day), ls = null, le = null, co = null, auto = false } = {}) =>
  w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out, auto_out) values ($1,$2,$3,$4,$5,$6,$7)`, [emp.id, day, ci, ls, le, co, auto]);
const row = async (w, emp, day = DAY) => (await w.db.sql(`select * from public.checkins where employee_id = $1 and att_date = $2`, [emp.id, day]))[0];
const times = (r) => [r.check_in, r.lunch_start, r.lunch_end, r.check_out].map(ms);
const audit = (w) => w.db.sql(`select changed_by, action, employee_id, att_date::text, old_value, new_value from public.attendance_audit where action = 'checkin_change' order by id`);
const labour = (w, ...who) => w.db.sql(`update public.profiles set worker_type = 'labour' where id = any($1::uuid[])`, [who.map((x) => x.id)]);
const ask = (field, time, extra = {}) => ({ att_date: DAY, field, time, reason: 'Forgot to press the button', ...extra });

describe('request_correction: who may ask, and for what', { skip: SKIP }, () => {
  test('anyone asks for their own day; the reply has the agreed shape and the India time is stored as UTC', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:00', { reason: '  Phone died  ' }));
    assert.deepEqual(Object.keys(r).sort(), ['att_date', 'can_decide', 'created_at', 'decided_at', 'decided_by_name', 'employee_id', 'field', 'full_name', 'id', 'new_time', 'reason', 'status']);
    assert.deepEqual([r.employee_id, r.full_name, r.att_date, r.field, r.reason, r.status, r.decided_by_name, r.decided_at, r.can_decide],
      [w.e1.id, 'Eve One', DAY, 'check_in', 'Phone died', 'pending', null, null, false]);
    assert.equal(ms(r.new_time), ms(Z('03:30')), '09:00 IST is 03:30 UTC');
    for (const who of [w.hr, w.sup]) assert.equal((await req(w, who, ask('check_out', '17:30'))).status, 'pending');
  });

  test('the request is always for the caller: an employee_id in the payload changes nothing', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:00', { employee_id: w.e2.id }));
    assert.equal(r.employee_id, w.e1.id);
    assert.equal((await w.db.sql(`select count(*)::int as n from public.correction_requests where employee_id = $1`, [w.e2.id]))[0].n, 0);
  });

  test('from today back to 31 days ago; a 32-day-old day, tomorrow and a time in the future are invalid_input', async (t) => {
    const w = await world(t);
    await labour(w, w.e1); // staff can't add a Sunday check-in (sunday_closed), and these days include one
    for (const d of [DAY, addDays(DAY, -31)]) assert.equal((await req(w, w.e1, ask('check_in', '09:00', { att_date: d }))).att_date, d);
    for (const d of [addDays(DAY, -32), addDays(DAY, 1), '2020-01-01']) await rejectsWith(req(w, w.e1, ask('check_in', '09:00', { att_date: d })), 'invalid_input');
    await rejectsWith(req(w, w.e1, ask('check_out', '23:00'), Z('04:00')), 'invalid_input'); // 23:00 IST has not happened at 09:30 IST
    assert.equal((await w.db.sql(`select count(*)::int as n from public.correction_requests`))[0].n, 2);
  });

  test('a day with no check-in row can be asked for (a forgotten check-in), for check_in or any field', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql(`select 1 from public.checkins`), []);
    assert.equal((await req(w, w.e1, ask('check_in', '09:15'))).status, 'pending');
  });

  test('invalid input: unknown field, bad times and dates, missing or blank or over-long reason, not an object', async (t) => {
    const w = await world(t);
    const bad = [
      ask('lunch', '09:00'), ask(null, '09:00'), ask('check_in', '9:00'), ask('check_in', '24:00'), ask('check_in', '09:60'), ask('check_in', '09:00:00'), ask('check_in', null),
      ask('check_in', '09:00', { att_date: 'Dec 16 2026' }), ask('check_in', '09:00', { att_date: '2026-02-30' }), ask('check_in', '09:00', { att_date: null }),
      ask('check_in', '09:00', { reason: '' }), ask('check_in', '09:00', { reason: '   ' }), ask('check_in', '09:00', { reason: null }), ask('check_in', '09:00', { reason: 'x'.repeat(301) }),
      {}, { field: 'check_in' },
    ];
    for (const p of bad) await rejectsWith(req(w, w.e1, p), 'invalid_input');
    await rejectsWith(w.db.rpc(w.e1, 'request_correction', { p: [1] }), 'invalid_input');
    assert.equal((await req(w, w.e1, ask('check_in', '09:00', { reason: 'x'.repeat(300) }))).reason.length, 300);
    assert.equal((await w.db.sql(`select count(*)::int as n from public.correction_requests`))[0].n, 1);
  });

  test('one pending request per person, day and field: a second gets duplicate; other fields, days and people are fine', async (t) => {
    const w = await world(t);
    await req(w, w.e1, ask('check_in', '09:00'));
    await rejectsWith(req(w, w.e1, ask('check_in', '09:10')), 'duplicate');
    await req(w, w.e1, ask('check_out', '17:00'));
    await req(w, w.e1, ask('check_in', '09:00', { att_date: addDays(DAY, -1) }));
    await req(w, w.e2, ask('check_in', '09:00'));
    assert.equal((await w.db.sql(`select count(*)::int as n from public.correction_requests`))[0].n, 4);
  });

  test('once a request is decided the same day and field can be asked for again', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:00'));
    await decide(w, w.hr, r.id, false);
    assert.equal((await req(w, w.e1, ask('check_in', '09:05'))).status, 'pending');
  });

  test('not registered and deactivated people are refused', async (t) => {
    const w = await world(t);
    await rejectsWith(req(w, w.stranger, ask('check_in', '09:00')), 'not_registered');
    await rejectsWith(req(w, w.off, ask('check_in', '09:00')), 'inactive');
  });

  test('it uses the write budget: the 31st write in a minute is rate_limited', async (t) => {
    const w = await world(t);
    await labour(w, w.e1); // staff can't add a Sunday check-in (sunday_closed), and these days include one
    let n = 0;
    for (let d = 0; d < 8 && n < 30; d++) for (const f of ['check_in', 'lunch_start', 'lunch_end', 'check_out']) {
      if (n < 30) { await req(w, w.e1, ask(f, '09:00', { att_date: addDays(DAY, -d) })); n++; }
    }
    await rejectsWith(req(w, w.e1, ask('check_in', '09:00', { att_date: addDays(DAY, -20) })), 'rate_limited');
  });
});

describe('get_corrections', { skip: SKIP }, () => {
  const seed = async (w) => ({
    e1: await req(w, w.e1, ask('check_in', '09:00')),
    e2: await req(w, w.e2, ask('check_in', '09:05')),
    e4: await req(w, w.e4, ask('check_in', '09:10')),
    sup: await req(w, w.sup, ask('check_in', '09:15')),
    hr: await req(w, w.hr, ask('check_in', '09:20')),
  });
  const ids = (rows) => rows.map((r) => r.id).sort((a, b) => a - b);

  test('an employee and a supervisor see only their own (fix-my-times are HR only since 2026-12-16); HR everyone', async (t) => {
    const w = await world(t);
    const q = await seed(w);
    assert.deepEqual(ids(await list(w, w.e1)), [q.e1.id]);
    assert.deepEqual(ids(await list(w, w.sup)), [q.sup.id]);
    assert.deepEqual(ids(await list(w, w.sup2)), []);
    assert.deepEqual(ids(await list(w, w.hr)), Object.values(q).map((r) => r.id).sort((a, b) => a - b));
  });

  test('the default is pending; the status filter works; "all" shows everything; anything else is invalid_input', async (t) => {
    const w = await world(t);
    const q = await seed(w);
    await decide(w, w.hr, q.e1.id, true);
    await decide(w, w.hr, q.e2.id, false);
    assert.equal((await list(w, w.hr)).length, 3);
    assert.deepEqual((await list(w, w.hr, 'approved')).map((r) => r.id), [q.e1.id]);
    assert.deepEqual((await list(w, w.hr, 'rejected')).map((r) => r.id), [q.e2.id]);
    assert.equal((await list(w, w.hr, 'all')).length, 5);
    await rejectsWith(list(w, w.hr, 'done'), 'invalid_input');
    await rejectsWith(list(w, w.hr, null), 'invalid_input');
  });

  test('newest first; decided rows carry who decided and when', async (t) => {
    const w = await world(t);
    const q = await seed(w);
    assert.deepEqual((await list(w, w.hr)).map((r) => r.id), Object.values(q).map((r) => r.id).sort((a, b) => b - a));
    await decide(w, w.hr, q.e1.id, true, Z('13:30'));
    const [d] = await list(w, w.hr, 'approved');
    assert.deepEqual([d.status, d.decided_by_name, ms(d.decided_at)], ['approved', 'Hana HR', ms(Z('13:30'))]);
  });

  test('can_decide: HR any pending but their own, a supervisor and an employee never (they see only their own), nothing once decided', async (t) => {
    const w = await world(t);
    const q = await seed(w);
    const flags = (rows) => Object.fromEntries(rows.map((r) => [r.full_name, r.can_decide]));
    assert.deepEqual(flags(await list(w, w.hr)), { 'Eve One': true, 'Eli Two': true, 'Eva Four': true, 'Sam Supervisor': true, 'Hana HR': false });
    assert.deepEqual(flags(await list(w, w.sup)), { 'Sam Supervisor': false });
    assert.deepEqual(flags(await list(w, w.e1)), { 'Eve One': false });
    await decide(w, w.hr, q.e1.id, true);
    assert.equal((await list(w, w.hr, 'approved'))[0].can_decide, false);
  });

  test('unregistered, deactivated and over the read budget', async (t) => {
    const w = await world(t);
    await rejectsWith(list(w, w.stranger), 'not_registered');
    await rejectsWith(list(w, w.off), 'inactive');
    for (let i = 0; i < 60; i++) await list(w, w.e1);
    await rejectsWith(list(w, w.e1), 'rate_limited');
  });
});

describe('decide_correction: who may decide', { skip: SKIP }, () => {
  test('HR only (2026-12-16): a supervisor is forbidden even for their own team, HR decides for anyone', async (t) => {
    const w = await world(t);
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    const b = await req(w, w.e4, ask('check_in', '09:00'));
    const c = await req(w, w.sup, ask('check_in', '09:00'));
    for (const approve of [true, false]) await rejectsWith(decide(w, w.sup, a.id, approve), 'forbidden');
    assert.equal((await decide(w, w.hr, a.id, true)).status, 'approved');
    assert.equal((await decide(w, w.hr, b.id, false)).status, 'rejected');
    assert.equal((await decide(w, w.hr, c.id, true)).status, 'approved');
  });

  test('a supervisor cannot decide for another team, for themselves, or for HR; employees cannot decide at all', async (t) => {
    const w = await world(t);
    const other = await req(w, w.e4, ask('check_in', '09:00'));
    const mine = await req(w, w.sup, ask('check_in', '09:00'));
    const boss = await req(w, w.hr, ask('check_in', '09:00'));
    const e = await req(w, w.e1, ask('check_in', '09:00'));
    for (const id of [other.id, mine.id, boss.id]) await rejectsWith(decide(w, w.sup, id, true), 'forbidden');
    for (const who of [w.e1, w.e2, w.free]) await rejectsWith(decide(w, who, e.id, true), 'forbidden');
    assert.deepEqual((await w.db.sql(`select status from public.correction_requests`)).map((r) => r.status), ['pending', 'pending', 'pending', 'pending']);
  });

  test('nobody decides their own request, HR included; another HR can', async (t) => {
    const w = await world(t);
    const r = await req(w, w.hr, ask('check_in', '09:00'));
    await rejectsWith(decide(w, w.hr, r.id, true), 'forbidden');
    assert.equal((await decide(w, w.hr2, r.id, true)).status, 'approved');
  });

  test('a team move gives no supervisor the decision: the old and the new one are both forbidden', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:00'));
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup2.id });
    await rejectsWith(decide(w, w.sup, r.id, true), 'forbidden');
    await rejectsWith(decide(w, w.sup2, r.id, true), 'forbidden');
  });

  test('a demoted supervisor keeps their old team links but can no longer decide or see their requests', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:00'));
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
    await rejectsWith(decide(w, w.sup, r.id, true), 'forbidden');
    assert.deepEqual((await list(w, w.sup)).map((x) => x.id), []);
    assert.equal((await w.db.sql(`select status from public.correction_requests where id = $1`, [r.id]))[0].status, 'pending');
  });

  describe('HR decides any day in the last 31; a supervisor no day at all, not even inside their 7-day marking window (2026-12-16)', () => {
    const EDGE = '2026-12-09';  // today - 7: the oldest day a supervisor may touch
    const OLD = '2026-12-08';   // today - 8: HR only
    const snap = async (w) => ({
      checkins: await w.db.sql(`select * from public.checkins order by id`),
      attendance: await w.db.sql(`select * from public.attendance order by id`),
      audit: await w.db.sql(`select * from public.attendance_audit order by id`),
      requests: await w.db.sql(`select * from public.correction_requests order by id`),
    });

    test('the oldest day a supervisor may mark: approve and reject are both forbidden and change nothing', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00', { att_date: EDGE }));
      const b = await req(w, w.e2, ask('check_in', '09:00', { att_date: EDGE }));
      const before = await snap(w);
      for (const r of [a, b]) for (const approve of [true, false]) await rejectsWith(decide(w, w.sup, r.id, approve), 'forbidden');
      assert.deepEqual(await snap(w), before);
    });

    test('one day older: forbidden too (the role check comes before the window) and nothing changes', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00', { att_date: OLD }));
      const before = await snap(w);
      await rejectsWith(decide(w, w.sup, a.id, true), 'forbidden');
      await rejectsWith(decide(w, w.sup, a.id, false), 'forbidden');
      assert.deepEqual(await snap(w), before);
    });

    test('every field follows the same rule', async (t) => {
      const w = await world(t);
      await dayRow(w, w.e1, { day: OLD, ci: Z('04:00', OLD) });
      for (const [field, hm] of [['check_in', '09:00'], ['lunch_start', '13:00'], ['lunch_end', '13:45'], ['check_out', '17:00']]) {
        const r = await req(w, w.e1, ask(field, hm, { att_date: OLD }));
        await rejectsWith(decide(w, w.sup, r.id, true), 'forbidden');
      }
      assert.deepEqual((await w.db.sql(`select status from public.correction_requests`)).map((r) => r.status), ['pending', 'pending', 'pending', 'pending']);
    });

    test('HR approves the older day', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00', { att_date: OLD }));
      assert.equal((await decide(w, w.hr, a.id, true)).status, 'approved');
      assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => [m.att_date, m.status, m.marked_by]), [[OLD, 'P', w.hr.id]]);
    });

    test('can_decide: a supervisor does not even see their team\'s requests; HR true on both days', async (t) => {
      const w = await world(t);
      const edge = await req(w, w.e1, ask('check_in', '09:00', { att_date: EDGE }));
      const old = await req(w, w.e1, ask('check_in', '09:00', { att_date: OLD }));
      const flags = async (who) => Object.fromEntries((await list(w, who)).map((r) => [r.id, r.can_decide]));
      assert.deepEqual(await flags(w.sup), {});
      assert.deepEqual(await flags(w.hr), { [edge.id]: true, [old.id]: true });
    });

    test('forbidden comes first for every supervisor, before date_locked and already_decided', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00', { att_date: OLD }));
      await rejectsWith(decide(w, w.sup2, a.id, true), 'forbidden');
      await decide(w, w.hr, a.id, true);
      await rejectsWith(decide(w, w.sup, a.id, true), 'forbidden');
    });

    test('a day later a supervisor is still forbidden and HR approves', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00', { att_date: EDGE }));
      await rejectsWith(decide(w, w.sup, a.id, true, '2026-12-17T13:00:00Z'), 'forbidden');
      assert.equal((await decide(w, w.hr, a.id, true, '2026-12-17T13:00:00Z')).status, 'approved');
    });
  });

  test('a request that is no longer pending gives already_decided, whatever the second answer is, and nothing changes', async (t) => {
    const w = await world(t);
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    await decide(w, w.hr, a.id, true);
    const snap = await row(w, w.e1);
    await rejectsWith(decide(w, w.hr2, a.id, true), 'already_decided');
    await rejectsWith(decide(w, w.hr, a.id, false), 'already_decided');
    assert.deepEqual(await row(w, w.e1), snap);
    assert.equal((await audit(w)).length, 1);
    const b = await req(w, w.e2, ask('check_in', '09:00'));
    await decide(w, w.hr, b.id, false);
    await rejectsWith(decide(w, w.hr2, b.id, true), 'already_decided');
    assert.equal(await row(w, w.e2), undefined);
  });

  test('forbidden comes before already_decided: someone not allowed to decide learns nothing about the state', async (t) => {
    const w = await world(t);
    const a = await req(w, w.e4, ask('check_in', '09:00'));
    await decide(w, w.hr, a.id, true);
    await rejectsWith(decide(w, w.sup, a.id, true), 'forbidden');
  });

  test('an unknown id or a missing answer is invalid_input; unregistered and deactivated are refused; employees are forbidden before anything else', async (t) => {
    const w = await world(t);
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    await rejectsWith(decide(w, w.hr, 99999, true), 'invalid_input');
    await rejectsWith(decide(w, w.hr, a.id, null), 'invalid_input');
    await rejectsWith(decide(w, w.stranger, a.id, true), 'not_registered');
    await rejectsWith(decide(w, w.off, a.id, true), 'inactive');
    await rejectsWith(decide(w, w.e2, 99999, true), 'forbidden');
  });

  test('it uses the write budget: the 31st decision in a minute is rate_limited', async (t) => {
    const w = await world(t);
    await labour(w, w.e1); // staff can't add a Sunday check-in (sunday_closed), and these days include one
    const made = [];
    for (let d = 0; made.length < 31; d++) for (const f of ['check_in', 'check_out']) {
      if (made.length < 31) made.push(await req(w, w.e1, ask(f, '09:00', { att_date: addDays(DAY, -d) })));
      if (made.length % 20 === 0) await w.db.ageRateLog('2 minutes'); // requests are writes too
    }
    await w.db.ageRateLog('2 minutes');
    for (let i = 0; i < 30; i++) await decide(w, w.hr, made[i].id, false);
    await rejectsWith(decide(w, w.hr, made[30].id, false), 'rate_limited');
  });
});

describe('decide_correction: approving and rejecting', { skip: SKIP }, () => {
  test('approving check_in changes the row and marks the request; nothing else in the row moves', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00'), ls: Z('07:00'), le: Z('07:45'), co: Z('12:30') });
    const r = await req(w, w.e1, ask('check_in', '09:00')); // 03:30 UTC
    const d = await decide(w, w.hr, r.id, true, Z('13:10'));
    assert.deepEqual([d.status, d.decided_by_name, ms(d.decided_at)], ['approved', 'Hana HR', ms(Z('13:10'))]);
    assert.deepEqual(times(await row(w, w.e1)), [Z('03:30'), Z('07:00'), Z('07:45'), Z('12:30')].map(ms));
  });

  test('each field: lunch_start, lunch_end and check_out are written into the row', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00'), ls: Z('07:00'), le: Z('07:45'), co: Z('12:30') });
    for (const [field, hm, want] of [['lunch_start', '12:45', [Z('04:00'), Z('07:15'), Z('07:45'), Z('12:30')]],
                                     ['lunch_end', '13:30', [Z('04:00'), Z('07:15'), Z('08:00'), Z('12:30')]],
                                     ['check_out', '18:15', [Z('04:00'), Z('07:15'), Z('08:00'), Z('12:45')]]]) {
      const r = await req(w, w.e1, ask(field, hm));
      await decide(w, w.hr, r.id, true);
      assert.deepEqual(times(await row(w, w.e1)), want.map(ms), field);
    }
  });

  test('check_in on a day with no row creates the row (no other time, auto_out false)', async (t) => {
    const w = await world(t);
    const day = '2026-12-15';
    const r = await req(w, w.e1, ask('check_in', '09:30', { att_date: day }));
    await decide(w, w.hr, r.id, true);
    const c = await row(w, w.e1, day);
    assert.deepEqual([ms(c.check_in), c.lunch_start, c.lunch_end, c.check_out, c.auto_out, c.in_zone_id], [ms(Z('04:00', day)), null, null, null, false, null]);
    assert.equal((await w.db.rpc(w.e1, 'get_checkins', { p_from: day, p_to: day })).length, 1);
  });

  test('any other field on a day with no row cannot be approved: invalid_input, still pending', async (t) => {
    const w = await world(t);
    for (const f of ['lunch_start', 'lunch_end', 'check_out']) {
      const r = await req(w, w.e1, ask(f, '12:00'));
      await rejectsWith(decide(w, w.hr, r.id, true), 'invalid_input');
      assert.equal((await list(w, w.hr, 'pending')).some((x) => x.id === r.id), true);
    }
    assert.equal(await row(w, w.e1), undefined);
  });

  test('times out of order are invalid_input and change nothing: the request stays pending', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00'), ls: Z('07:00'), le: Z('07:45'), co: Z('12:30') });
    const cases = [
      ['check_in', '14:00'],    // 08:30 UTC, after lunch_start
      ['lunch_start', '09:00'], // before check_in
      ['lunch_start', '14:00'], // 08:30 UTC, after lunch_end
      ['lunch_end', '12:00'],   // 06:30 UTC, before lunch_start
      ['lunch_end', '18:30'],   // 13:00 UTC, after check_out
      ['check_out', '12:00'],   // 06:30 UTC, before lunch_end
    ];
    const before = await row(w, w.e1);
    for (const [f, hm] of cases) {
      const r = await req(w, w.e1, ask(f, hm));
      await rejectsWith(decide(w, w.hr, r.id, true), 'invalid_input');
      assert.deepEqual(await row(w, w.e1), before, f);
      assert.equal((await w.db.sql(`select status, decided_by from public.correction_requests where id = $1`, [r.id]))[0].status, 'pending');
      await decide(w, w.hr, r.id, false); // frees the field for the next case
    }
    assert.deepEqual(await audit(w), []);
  });

  test('lunch rules: lunch_end needs a lunch_start; check_out is refused while lunch is running', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00') });
    const a = await req(w, w.e1, ask('lunch_end', '13:00'));
    await rejectsWith(decide(w, w.hr, a.id, true), 'invalid_input');
    await dayRow(w, w.e2, { ci: Z('04:00'), ls: Z('07:00') });
    const b = await req(w, w.e2, ask('check_out', '18:00'));
    await rejectsWith(decide(w, w.hr, b.id, true), 'invalid_input');
  });

  test('an approved check_out clears auto_out (a person confirmed it); other fields leave it alone', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00'), co: Z('08:00'), auto: true });
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    await decide(w, w.hr, a.id, true);
    assert.equal((await row(w, w.e1)).auto_out, true);
    const b = await req(w, w.e1, ask('check_out', '17:30')); // 12:00 UTC
    await decide(w, w.hr, b.id, true);
    const c = await row(w, w.e1);
    assert.deepEqual([c.auto_out, ms(c.check_out)], [false, ms(Z('12:00'))]);
  });

  test('a rejected request changes no time, no audit row, and leaves auto_out alone', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00'), co: Z('08:00'), auto: true });
    const before = await row(w, w.e1);
    for (const f of ['check_in', 'check_out']) await decide(w, w.hr, (await req(w, w.e1, ask(f, '10:00'))).id, false);
    assert.deepEqual(await row(w, w.e1), before);
    assert.deepEqual(await audit(w), []);
    assert.deepEqual((await list(w, w.hr, 'rejected')).map((r) => r.status), ['rejected', 'rejected']);
  });

  test('approving writes one checkin_change audit row by the decider with the old and the new time', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1, { ci: Z('04:00') });
    const r = await req(w, w.e1, ask('check_in', '09:00'));
    await decide(w, w.hr, r.id, true);
    const [a, ...rest] = await audit(w);
    assert.equal(rest.length, 0);
    assert.deepEqual([a.changed_by, a.employee_id, a.att_date], [w.hr.id, w.e1.id, DAY]);
    assert.deepEqual(JSON.parse(a.old_value), { field: 'check_in', time: '2026-12-16T04:00:00Z' });
    assert.deepEqual(JSON.parse(a.new_value), { field: 'check_in', time: '2026-12-16T03:30:00Z', request: r.id });
  });

  test('a created check-in is audited with no old time; HR sees the rows in get_audit', async (t) => {
    const w = await world(t);
    const r = await req(w, w.e1, ask('check_in', '09:30', { att_date: '2026-12-15' }));
    await decide(w, w.hr, r.id, true);
    const [a] = await audit(w);
    assert.deepEqual(JSON.parse(a.old_value), { field: 'check_in', time: null });
    const rows = await w.db.rpc(w.hr, 'get_audit', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e1.id });
    assert.deepEqual(rows.map((x) => x.action).sort(), ['checkin_change', 'insert']); // the change itself, and the P mark it brings
  });

  const marks = (w, emp) => w.db.sql(`select att_date::text, status, marked_by from public.attendance where employee_id = $1 order by att_date`, [emp.id]);

  test('an approved forgotten check-in on a weekday with no mark marks P, by the decider, with an audit row', async (t) => {
    const w = await world(t);
    const day = '2026-12-15'; // a Tuesday
    const r = await req(w, w.e1, ask('check_in', '09:30', { att_date: day }));
    await decide(w, w.hr, r.id, true);
    assert.deepEqual(await marks(w, w.e1), [{ att_date: day, status: 'P', marked_by: w.hr.id }]);
    assert.deepEqual((await w.db.auditFor(w.e1, 'insert')).map((x) => [x.changed_by, x.new_value]), [[w.hr.id, 'P']]);
  });

  test('an approved check_in on a weekday that already has a mark leaves that mark alone', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, DAY, 'A');
    const before = await marks(w, w.e1);
    await decide(w, w.hr, (await req(w, w.e1, ask('check_in', '09:30'))).id, true);
    assert.deepEqual(await marks(w, w.e1), before);
  });

  test('a Sunday check-in marks nothing and the comp-off balance does not move', async (t) => {
    const w = await world(t);
    const sunday = '2026-12-13';
    await labour(w, w.e1, w.e2); // staff can't add a Sunday check-in (sunday_closed); a labourer's goes to HR as a request
    const before = await w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id });
    await decide(w, w.hr, (await req(w, w.e1, ask('check_in', '09:30', { att_date: sunday }))).id, true);
    assert.deepEqual(await marks(w, w.e1), []);
    assert.deepEqual(await w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }), before);
    await w.db.seedAttendance(w.e2, sunday, 'A');
    await decide(w, w.hr, (await req(w, w.e2, ask('check_in', '09:30', { att_date: sunday }))).id, true);
    assert.deepEqual((await marks(w, w.e2)).map((m) => m.status), ['A']);
  });

  test('a rejected request marks nothing, and approving another field than check_in marks nothing', async (t) => {
    const w = await world(t);
    await decide(w, w.hr, (await req(w, w.e1, ask('check_in', '09:30'))).id, false);
    assert.deepEqual(await marks(w, w.e1), []);
    await dayRow(w, w.e2, { ci: Z('04:00') });
    for (const [field, hm] of [['lunch_start', '13:00'], ['lunch_end', '13:45'], ['check_out', '17:00']]) await decide(w, w.hr, (await req(w, w.e2, ask(field, hm))).id, true);
    assert.deepEqual(await marks(w, w.e2), []);
  });
});

describe('correction_requests table, grants and re-running', { skip: SKIP }, () => {
  test('nobody reads or writes the table directly, anon cannot call anything', async (t) => {
    const w = await world(t);
    await req(w, w.e1, ask('check_in', '09:00'));
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      await denied(w.db.query(who, `select * from public.correction_requests`));
      for (const sql of [`insert into public.correction_requests (employee_id, att_date, field, new_time, reason) values ($1, '2026-12-16', 'check_in', now(), 'x')`, `update public.correction_requests set status = 'approved'`, `delete from public.correction_requests`]) {
        let touched = 0;
        try { touched = (await w.db.query(who, sql + ' returning id', sql.includes('$1') ? [w.e1.id] : [])).length; } catch (e) { assert.equal(e.code, '42501'); }
        assert.equal(touched, 0);
      }
    }
    assert.equal((await w.db.sql(`select count(*)::int as n from public.correction_requests where status = 'pending'`))[0].n, 1);
    await denied(w.db.rpc('anon', 'request_correction', { p: ask('check_in', '09:00') }));
    await denied(w.db.rpc('anon', 'get_corrections'));
    await denied(w.db.rpc('anon', 'decide_correction', { p_id: 1, p_approve: true }));
  });

  test('the table refuses bad rows even from the SQL editor, and a decided row must say who decided', async (t) => {
    const w = await world(t);
    const ins = (over) => {
      const r = { employee_id: w.e1.id, att_date: DAY, field: 'check_in', new_time: Z('03:30'), reason: 'ok', status: 'pending', decided_by: null, decided_at: null, ...over };
      return w.db.sql(`insert into public.correction_requests (employee_id, att_date, field, new_time, reason, status, decided_by, decided_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [r.employee_id, r.att_date, r.field, r.new_time, r.reason, r.status, r.decided_by, r.decided_at]);
    };
    for (const over of [{ field: 'lunch' }, { reason: '' }, { reason: ' x' }, { reason: 'x'.repeat(301) }, { status: 'done' }, { status: 'approved' }, { decided_by: w.hr.id }]) {
      await assert.rejects(ins(over), { code: '23514' }, JSON.stringify(over));
    }
    await ins({});
    await assert.rejects(ins({ new_time: Z('03:40') }), { code: '23505' }); // a second pending one for the same day and field
    await ins({ status: 'approved', decided_by: w.hr.id, decided_at: Z('13:00') });
    await ins({ status: 'approved', decided_by: w.hr.id, decided_at: Z('13:00') }); // decided ones may repeat
  });

  test('correction_requests is in the backup role\'s read grant', async (t) => {
    const w = await world(t);
    const [r] = await w.db.sql(`select has_table_privilege('backup_reader', 'public.correction_requests', 'select') as s, has_table_privilege('backup_reader', 'public.correction_requests', 'insert') as i`);
    assert.deepEqual(r, { s: true, i: false });
  });

  test('re-running schema.sql twice keeps requests, rows and audit; both new audit actions are allowed once', async (t) => {
    const w = await world(t);
    await dayRow(w, w.e1);
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    await decide(w, w.hr, a.id, true);
    await req(w, w.e2, ask('check_in', '09:00'));
    const snap = async () => ({
      requests: await w.db.sql(`select * from public.correction_requests order by id`),
      checkins: await w.db.sql(`select * from public.checkins order by id`),
      audit: await w.db.sql(`select * from public.attendance_audit order by id`),
    });
    const before = await snap();
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.deepEqual(await snap(), before);
    const defs = await w.db.sql(`select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.attendance_audit'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%code_change%'`);
    assert.equal(defs.length, 1);
    assert.match(defs[0].d, /zone_change/);
    assert.match(defs[0].d, /checkin_change/);
    assert.equal((await decide(w, w.hr, (await list(w, w.hr))[0].id, true)).status, 'approved');
  });

  test('a database from before this feature (audit list without checkin_change, no table) upgrades in place', async (t) => {
    const w = await world(t);
    await w.db.exec(`drop function public.request_correction(jsonb); drop function public.get_corrections(text, boolean); drop function public.decide_correction(bigint, boolean);
                     drop table public.correction_requests cascade;
                     alter table public.attendance_audit drop constraint attendance_audit_action_check;
                     alter table public.attendance_audit add constraint attendance_audit_action_check check (action in ('insert','update','delete','role_change','team_change','profile_change','active_change','code_change','link','zone_change'));`);
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    const r = await req(w, w.e1, ask('check_in', '09:00'));
    assert.equal((await decide(w, w.hr, r.id, true)).status, 'approved');
    assert.equal((await audit(w)).length, 1);
  });
});

describe('review fixes: p_mine, HR window, promoted supervisor, deactivated person', { skip: SKIP }, () => {
  const status = async (w, id) => (await w.db.sql(`select status from public.correction_requests where id = $1`, [id]))[0].status;
  const marks = (w) => w.db.sql(`select count(*)::int as n from public.attendance`).then((r) => r[0].n);

  test('get_corrections p_mine = true returns only the caller\'s own, filtered by p_status; old calls still work; one function', async (t) => {
    const w = await world(t);
    const a = await req(w, w.e1, ask('check_in', '09:00'));
    const b = await req(w, w.sup, ask('check_in', '09:05'));
    const c = await req(w, w.sup, ask('check_out', '17:00'));
    await decide(w, w.hr, c.id, false);
    const mine = (who, p) => at(w, NOW, () => w.db.rpc(who, 'get_corrections', p));
    assert.deepEqual((await mine(w.sup, { p_status: 'all' })).map((r) => r.id).sort(), [b.id, c.id].sort());
    assert.deepEqual((await mine(w.sup, { p_status: 'all', p_mine: true })).map((r) => r.id).sort(), [b.id, c.id].sort());
    assert.deepEqual((await mine(w.sup, { p_status: 'pending', p_mine: true })).map((r) => r.id), [b.id]);
    assert.deepEqual((await mine(w.hr, { p_mine: true })), []);
    assert.deepEqual((await mine(w.hr, { p_status: 'all', p_mine: false })).length, 3);
    assert.equal((await w.db.sql(`select count(*)::int as n from pg_proc where proname = 'get_corrections'`))[0].n, 1);
  });

  describe('HR decides only within 31 days', () => {
    const D31 = '2026-11-15', D32 = '2026-11-14';
    const askOld = (w, d) => req(w, w.e1, ask('check_in', '09:00', { att_date: d }), '2026-12-15T13:00:00Z');

    test('today - 31 works', async (t) => {
      const w = await world(t);
      await labour(w, w.e1); // staff can't add a Sunday check-in (sunday_closed), and these days include one
      const a = await askOld(w, D31);
      assert.equal((await decide(w, w.hr, a.id, true)).status, 'approved');
    });

    test('today - 32 gives date_locked for approve and reject, and changes nothing', async (t) => {
      const w = await world(t);
      const a = await askOld(w, D32);
      await rejectsWith(decide(w, w.hr, a.id, true), 'date_locked');
      await rejectsWith(decide(w, w.hr, a.id, false), 'date_locked');
      assert.equal(await status(w, a.id), 'pending');
      assert.equal(await marks(w), 0);
      assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins`))[0].n, 0);
    });

    test('can_decide for HR follows the window; forbidden still comes first and date_locked before already_decided', async (t) => {
      const w = await world(t);
      await labour(w, w.e1); // staff can't add a Sunday check-in (sunday_closed), and these days include one
      const a = await askOld(w, D31);
      const b = await askOld(w, D32);
      const flags = Object.fromEntries((await list(w, w.hr)).map((r) => [r.id, r.can_decide]));
      assert.deepEqual(flags, { [a.id]: true, [b.id]: false });
      await rejectsWith(decide(w, w.sup2, b.id, true), 'forbidden');
      await w.db.sql(`update public.correction_requests set status = 'rejected', decided_by = $2, decided_at = now() where id = $1`, [b.id, w.hr.id]);
      await rejectsWith(decide(w, w.hr, b.id, true), 'date_locked');
    });
  });

  describe('a former supervisor does not decide for someone promoted to HR', () => {
    test('set_role to hr clears supervisor_id and writes a team_change audit row', async (t) => {
      const w = await world(t);
      await w.db.rpc(w.hr, 'set_role', { p_profile: w.e1.id, p_role: 'hr' });
      assert.equal((await w.db.sql(`select supervisor_id from public.profiles where id = $1`, [w.e1.id]))[0].supervisor_id, null);
      const a = await w.db.sql(`select changed_by, old_value, new_value from public.attendance_audit where action = 'team_change' and employee_id = $1`, [w.e1.id]);
      assert.deepEqual(a, [{ changed_by: w.hr.id, old_value: w.sup.id, new_value: null }]);
    });

    test('rows that already have the link (role changed outside set_role): decide is forbidden and can_decide false', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00'));
      await w.db.sql(`update public.profiles set role = 'hr' where id = $1`, [w.e1.id]);
      await rejectsWith(decide(w, w.sup, a.id, true), 'forbidden');
      assert.equal((await list(w, w.sup)).find((r) => r.id === a.id)?.can_decide ?? false, false);
      assert.equal(await status(w, a.id), 'pending');
    });
  });

  describe('deactivated people', () => {
    test('approving for a deactivated person is invalid_input and changes nothing; rejecting still works', async (t) => {
      const w = await world(t);
      const a = await req(w, w.e1, ask('check_in', '09:00'));
      const b = await req(w, w.e1, ask('check_out', '17:00'));
      await w.db.sql(`update public.profiles set active = false where id = $1`, [w.e1.id]);
      await rejectsWith(decide(w, w.hr, a.id, true), 'invalid_input');
      assert.equal(await status(w, a.id), 'pending');
      assert.equal(await marks(w), 0);
      assert.equal((await decide(w, w.hr, b.id, false)).status, 'rejected');
    });
  });
});
