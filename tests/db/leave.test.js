// Slice G, leave requests: leave_requests, request_leave, get_leave_requests, decide_leave, cancel_leave (docs/CONTRACT.md 4, 6 to 8).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, addDays } from './harness.js';

// 2026-12-16 is a Wednesday; 06:00 UTC is 11:30 in India. 2026-12-13 and 2026-12-20 are Sundays.
const DAY = '2026-12-16';
const NOW = `${DAY}T06:00:00Z`;
const at = (w, iso, fn) => w.db.withClock(iso, fn);
const ask = (w, who, p, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'request_leave', { p }));
const list = (w, who, status, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'get_leave_requests', status === undefined ? {} : { p_status: status }));
const decide = (w, who, id, approve, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'decide_leave', { p_id: id, p_approve: approve }));
const cancel = (w, who, id, iso = NOW) => at(w, iso, () => w.db.rpc(who, 'cancel_leave', { p_id: id }));
const leave = (code, from, to = from, reason = 'Family function') => ({ code, from_date: from, to_date: to, reason });
const count = async (w, table) => (await w.db.sql(`select count(*)::int as n from public.${table}`))[0].n;

describe('request_leave: who asks, for which days', { skip: SKIP }, () => {
  test('anyone asks for their own leave; the reply has the agreed shape and counts working days', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, { ...leave('CL', '2026-12-18', '2026-12-21', '  Wedding  '), employee_id: w.e2.id });
    assert.deepEqual(Object.keys(r).sort(), ['can_decide', 'code', 'created_at', 'days', 'decided_at', 'decided_by_name', 'employee_id',
      'from_date', 'full_name', 'id', 'reason', 'status', 'to_date']);
    assert.deepEqual([r.employee_id, r.full_name, r.code, r.from_date, r.to_date, r.days, r.reason, r.status, r.decided_by_name, r.can_decide],
      [w.e1.id, 'Eve One', 'CL', '2026-12-18', '2026-12-21', 3, 'Wedding', 'pending', null, false], 'Fri, Sat and Mon: the Sunday is not counted');
    for (const who of [w.hr, w.sup]) assert.equal((await ask(w, who, leave('SL', '2026-12-17'))).status, 'pending');
    assert.equal((await ask(w, w.e2, leave('HL', '2026-12-17'))).days, 0.5, 'a half day counts 0.5');
  });

  test('from 7 days back to 90 days ahead, at most 31 days; HL is one day; a range of only Sundays is refused', async (t) => {
    const w = await world(t);
    assert.equal((await ask(w, w.e1, leave('CL', addDays(DAY, -7)))).from_date, addDays(DAY, -7));
    assert.equal((await ask(w, w.e1, leave('CL', addDays(DAY, 90)))).to_date, addDays(DAY, 90));
    assert.equal((await ask(w, w.e2, leave('LOP', '2027-01-04', addDays('2027-01-04', 30)))).to_date, '2027-02-03', '31 days');
    for (const p of [leave('CL', addDays(DAY, -8)), leave('CL', addDays(DAY, 91)), leave('LOP', '2027-02-08', addDays('2027-02-08', 31)),
      leave('CL', '2026-12-18', '2026-12-17'), leave('HL', '2026-12-17', '2026-12-18'), leave('CL', '2026-12-20')]) {
      await rejectsWith(ask(w, w.e2, p), 'invalid_input');
    }
    assert.equal(await count(w, 'leave_requests'), 3);
  });

  test('invalid input: not a leave code, bad dates, a blank, long or control-character reason, not an object', async (t) => {
    const w = await world(t);
    const bad = [leave('P', '2026-12-17'), leave('HOL', '2026-12-17'), leave(null, '2026-12-17'), leave('cl', '2026-12-17'),
      leave('CL', '17-12-2026'), leave('CL', '2026-02-30'), leave('CL', null), { ...leave('CL', '2026-12-17'), to_date: undefined },
      leave('CL', '2026-12-17', '2026-12-17', '   '), leave('CL', '2026-12-17', '2026-12-17', 'x'.repeat(301)),
      leave('CL', '2026-12-17', '2026-12-17', 'line\nbreak'), leave('CL', '2026-12-17', '2026-12-17', 'rtl ‮')];
    for (const p of bad) await rejectsWith(ask(w, w.e1, p), 'invalid_input');
    await rejectsWith(at(w, NOW, () => w.db.rpc(w.e1, 'request_leave', { p: [] })), 'invalid_input');
    assert.equal((await ask(w, w.e1, leave('CL', '2026-12-17', '2026-12-17', 'x'.repeat(300)))).status, 'pending');
  });

  test('an inactive code is unknown_code; signed-out, unregistered and inactive callers are refused', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.status_codes set active = false where code = 'SL'`);
    await rejectsWith(ask(w, w.e1, leave('SL', '2026-12-17')), 'unknown_code');
    await rejectsWith(ask(w, w.stranger, leave('CL', '2026-12-17')), 'not_registered');
    await rejectsWith(ask(w, w.off, leave('CL', '2026-12-17')), 'inactive');
  });

  test('overlap: a waiting or approved request covering any of the days is refused; rejected and cancelled ones are not', async (t) => {
    const w = await world(t);
    const a = await ask(w, w.e1, leave('CL', '2026-12-17', '2026-12-18'));
    await rejectsWith(ask(w, w.e1, leave('SL', '2026-12-18', '2026-12-22')), 'overlap');
    assert.equal((await ask(w, w.e1, leave('SL', '2026-12-21'))).status, 'pending', 'the next working day is fine');
    assert.equal((await ask(w, w.e2, leave('CL', '2026-12-17'))).status, 'pending', 'someone else on the same day is fine');
    await decide(w, w.hr, a.id, true);
    await rejectsWith(ask(w, w.e1, leave('CL', '2026-12-17')), 'overlap');
    const b = await ask(w, w.e2, leave('CL', '2026-12-28'));
    await decide(w, w.hr, b.id, false);
    const c = await ask(w, w.e2, leave('CL', '2026-12-29'));
    await cancel(w, w.e2, c.id);
    for (const d of ['2026-12-28', '2026-12-29']) assert.equal((await ask(w, w.e2, leave('SL', d))).status, 'pending');
  });

  test('CO needs comp-off left: each Sunday worked earns one, CO marks and waiting CO requests use it', async (t) => {
    const w = await world(t);
    await rejectsWith(ask(w, w.e1, leave('CO', '2026-12-17')), 'no_comp_off');
    await w.db.seedAttendance(w.e1, '2026-12-13', 'P'); // a Sunday worked
    const r = await ask(w, w.e1, leave('CO', '2026-12-17'));
    await rejectsWith(ask(w, w.e1, leave('CO', '2026-12-22')), 'no_comp_off', 'the waiting request already uses it');
    await cancel(w, w.e1, r.id);
    await w.db.seedAttendance(w.e1, '2026-12-11', 'CO'); // HR marked a comp-off day by hand
    await rejectsWith(ask(w, w.e1, leave('CO', '2026-12-22')), 'no_comp_off');
  });
});

describe('get_leave_requests: what each role sees, and can_decide', { skip: SKIP }, () => {
  test('own for an employee and a supervisor (HR decides leave since 2026-12-16); everyone for HR; newest first; filtered by status', async (t) => {
    const w = await world(t);
    const ids = {};
    for (const [k, who] of Object.entries({ e1: w.e1, e2: w.e2, e4: w.e4, sup: w.sup, hr: w.hr, free: w.free })) {
      ids[k] = (await ask(w, who, leave('CL', '2026-12-17'))).id;
    }
    await decide(w, w.hr2, ids.free, false);
    const seen = async (who, status) => (await list(w, who, status)).map((r) => r.id);
    assert.deepEqual(await seen(w.e1), [ids.e1]);
    assert.deepEqual(await seen(w.sup), [ids.sup]);
    assert.deepEqual(await seen(w.hr), [ids.hr, ids.sup, ids.e4, ids.e2, ids.e1], 'pending is the default');
    assert.deepEqual(await seen(w.hr, 'rejected'), [ids.free]);
    assert.equal((await seen(w.hr, 'all')).length, 6);
    for (const s of ['done', null, '']) await rejectsWith(list(w, w.hr, s), 'invalid_input');
  });

  test('can_decide: HR for anyone, never for yourself; a supervisor sees and decides none of the team\'s (HR only since 2026-12-16)', async (t) => {
    const w = await world(t);
    const mine = await ask(w, w.sup, leave('CL', '2026-12-17'));
    const team = await ask(w, w.e1, leave('CL', '2026-12-17'));
    const old = await ask(w, w.e2, leave('CL', addDays(DAY, -7)));
    const other = await ask(w, w.e4, leave('CL', '2026-12-17'));
    const hrs = await ask(w, w.hr, leave('CL', '2026-12-17'));
    const can = async (who, iso = NOW) => Object.fromEntries((await list(w, who, 'pending', iso)).map((r) => [r.id, r.can_decide]));
    assert.deepEqual(await can(w.sup), { [mine.id]: false });
    assert.deepEqual(await can(w.sup, `${addDays(DAY, 1)}T06:00:00Z`), { [mine.id]: false });
    assert.deepEqual(await can(w.hr), { [mine.id]: true, [team.id]: true, [old.id]: true, [other.id]: true, [hrs.id]: false });
    assert.deepEqual(await can(w.e1), { [team.id]: false });
  });

  test('the table itself is closed: no direct read for any signed-in role', async (t) => {
    const w = await world(t);
    for (const who of [w.hr, w.sup, w.e1]) await denied(w.db.query(who, 'select * from public.leave_requests'));
  });
});

describe('decide_leave: approving writes the marks', { skip: SKIP }, () => {
  test('approval writes the code on each working day, skipping Sundays and marked days, as the approver, with audit rows', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-21', 'P');
    const r = await ask(w, w.e1, leave('CL', '2026-12-18', '2026-12-21'));
    const d = await decide(w, w.hr, r.id, true);
    assert.deepEqual([d.status, d.decided_by_name, d.can_decide, d.written], ['approved', 'Hana HR', false, 2]);
    assert.deepEqual(d.skipped, [{ date: '2026-12-20', why: 'off_day' }, { date: '2026-12-21', why: 'marked' }]);
    assert.deepEqual(await w.db.attendanceOf(w.e1), [
      { att_date: '2026-12-18', status: 'CL', note: null, marked_by: w.hr.id },
      { att_date: '2026-12-19', status: 'CL', note: null, marked_by: w.hr.id },
      { att_date: '2026-12-21', status: 'P', note: null, marked_by: null },
    ], 'the existing mark stays');
    const audit = (await w.db.auditFor(w.e1, 'insert')).filter((a) => a.changed_by === w.hr.id);
    assert.deepEqual(audit.map((a) => [a.att_date, a.new_value]), [['2026-12-18', 'CL'], ['2026-12-19', 'CL']]);
  });

  test('HL writes one half-day mark; rejecting writes nothing; a second decision is already_decided', async (t) => {
    const w = await world(t);
    const h = await ask(w, w.e1, leave('HL', '2026-12-17'));
    assert.equal((await decide(w, w.hr, h.id, true)).written, 1);
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((a) => [a.att_date, a.status]), [['2026-12-17', 'HL']]);
    const r = await ask(w, w.e2, leave('SL', '2026-12-17', '2026-12-18'));
    const d = await decide(w, w.hr, r.id, false);
    assert.deepEqual([d.status, d.written, d.skipped], ['rejected', 0, []]);
    assert.deepEqual(await w.db.attendanceOf(w.e2), []);
    for (const [id, who] of [[h.id, w.hr2], [r.id, w.hr]]) {
      for (const approve of [true, false]) await rejectsWith(decide(w, who, id, approve), 'already_decided');
    }
  });

  test('who decides: HR only (no supervisor, not even for their team, since 2026-12-16); nobody for themselves', async (t) => {
    const w = await world(t);
    const e1 = await ask(w, w.e1, leave('CL', '2026-12-17'));
    const sup = await ask(w, w.sup, leave('CL', '2026-12-17'));
    const hr = await ask(w, w.hr, leave('CL', '2026-12-17'));
    const free = await ask(w, w.free, leave('CL', '2026-12-17'));
    for (const [who, id] of [[w.e2, e1.id], [w.sup, e1.id], [w.sup2, e1.id], [w.e1, e1.id], [w.sup, sup.id], [w.hr, hr.id], [w.sup, free.id]]) {
      await rejectsWith(decide(w, who, id, true), 'forbidden');
    }
    for (const [who, id] of [[w.hr, e1.id], [w.hr, sup.id], [w.hr2, hr.id], [w.hr, free.id]]) assert.equal((await decide(w, who, id, true)).status, 'approved');
    await rejectsWith(decide(w, w.hr, 999999, true), 'invalid_input');
    const e2 = await ask(w, w.e2, leave('CL', '2026-12-18'));
    await rejectsWith(decide(w, w.hr, e2.id, null), 'invalid_input');
  });

  test('a supervisor decides no day, past or future (forbidden: HR only since 2026-12-16); HR decides both', async (t) => {
    const w = await world(t);
    const old = await ask(w, w.e1, leave('CL', addDays(DAY, -7), addDays(DAY, -6)));
    const later = `${addDays(DAY, 2)}T06:00:00Z`;
    await rejectsWith(decide(w, w.sup, old.id, true, later), 'forbidden');
    await rejectsWith(decide(w, w.sup, old.id, false, later), 'forbidden');
    const ahead = await ask(w, w.e2, leave('CL', addDays(DAY, 80)));
    await rejectsWith(decide(w, w.sup, ahead.id, true), 'forbidden');
    assert.equal((await decide(w, w.hr, ahead.id, true)).written, 1);
    assert.equal((await decide(w, w.hr, old.id, true, later)).written, 2);
  });

  test('CO approval re-checks the balance and writes nothing when it is gone; an inactive person or code is refused', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-13', 'P');
    const r = await ask(w, w.e1, leave('CO', '2026-12-17'));
    await w.db.seedAttendance(w.e1, '2026-12-11', 'CO'); // used by hand meanwhile
    await rejectsWith(decide(w, w.hr, r.id, true), 'no_comp_off');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((a) => a.att_date), ['2026-12-11', '2026-12-13']);
    assert.equal((await list(w, w.e1))[0].status, 'pending', 'still waiting: nothing changed');
    await w.db.seedAttendance(w.e1, '2026-12-06', 'P'); // another Sunday worked
    assert.equal((await decide(w, w.hr, r.id, true)).written, 1);

    const s = await ask(w, w.e2, leave('SL', '2026-12-17'));
    await w.db.sql(`update public.status_codes set active = false where code = 'SL'`);
    await rejectsWith(decide(w, w.hr, s.id, true), 'unknown_code');
    const c = await ask(w, w.wfh, leave('CL', '2026-12-17'));
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.wfh.id]);
    await rejectsWith(decide(w, w.hr, c.id, true), 'invalid_input');
    assert.equal((await decide(w, w.hr, c.id, false)).status, 'rejected', 'a request of someone who left can still be rejected');
  });

  test('a holiday is skipped like a Sunday', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-12-25', 'Christmas', $1)`, [w.hr.id]);
    const r = await ask(w, w.e1, leave('CL', '2026-12-24', '2026-12-26'));
    assert.equal(r.days, 2);
    assert.deepEqual((await decide(w, w.hr, r.id, true)).skipped, [{ date: '2026-12-25', why: 'off_day' }]);
  });
});

describe('cancel_leave', { skip: SKIP }, () => {
  test('only your own waiting request; after a decision it is already_decided', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, leave('CL', '2026-12-17'));
    for (const who of [w.e2, w.sup, w.hr]) await rejectsWith(cancel(w, who, r.id), 'forbidden');
    const c = await cancel(w, w.e1, r.id);
    assert.deepEqual([c.status, c.decided_by_name, c.can_decide], ['cancelled', 'Eve One', false]);
    await rejectsWith(cancel(w, w.e1, r.id), 'already_decided');
    await rejectsWith(decide(w, w.hr, r.id, true), 'already_decided');
    await rejectsWith(cancel(w, w.e1, 999999), 'invalid_input');
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
  });
});
