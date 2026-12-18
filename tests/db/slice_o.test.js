// Slice O (docs/orders/2026-12-17.md): worker type, the new comp-off rule, overtime, OD requests, the 18:00 automatic check-out.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
const rpc = (w, who, name, args, iso) => at(w, () => w.db.rpc(who, name, args), iso);
const labour = (w, who) => w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [who.id]);
const earned = async (w, who) => (await w.db.rpc(w.hr, 'get_comp_off', { p_employee: who.id }))[0].earned;
/** A check-in on `day`, India HH:MM times; the check-out (optional) is automatic unless auto is false. */
const checkin = (w, who, day, from, to = null, auto = to !== null) => w.db.sql(
  `insert into public.checkins (employee_id, att_date, check_in, check_out, auto_out) values ($1, $2::date,
     ($2::date + $3::time) at time zone private.tz(), ($2::date + $4::time) at time zone private.tz(), $5)`, [who.id, day, from, to, auto]);
/** Overtime is a labourer's, after 18:00 on a day they checked in (T-117): in at 09:30, out automatically at 18:00 (today: still in). */
const worked = async (w, who, ...days) => { await labour(w, who); for (const d of days) await checkin(w, who, d, '09:30', d === '2026-12-16' ? null : '18:00'); };
const status = async (w, table, id) => (await w.db.sql(`select status from public.${table} where id = $1`, [id]))[0].status;

describe('worker type', { skip: SKIP }, () => {
  test('everyone starts as staff; HR sets labour through upsert_employee and the import, audited; other values are invalid_input', async (t) => {
    const w = await world(t);
    assert.equal((await w.db.sql(`select worker_type from public.profiles where id = $1`, [w.e1.id]))[0].worker_type, 'staff');
    assert.equal((await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e1.id, worker_type: 'labour' } })).worker_type, 'labour');
    const [a] = (await w.db.auditFor(w.e1, 'profile_change')).slice(-1);
    assert.deepEqual([JSON.parse(a.old_value).worker_type, JSON.parse(a.new_value).worker_type], ['staff', 'labour']);
    for (const v of ['Labour', 'boss', '']) await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e1.id, worker_type: v } }), 'invalid_input');
    await w.db.rpc(w.hr, 'import_employees', { p: [{ row: 2, emp_code: 'E2', full_name: 'Eli Two', email: 'eli.two@example.com', worker_type: 'labour' }] });
    assert.equal((await w.db.sql(`select worker_type from public.profiles where id = $1`, [w.e2.id]))[0].worker_type, 'labour');
  });
});

describe('comp-off earned (the owner, 2026-12-16)', { skip: SKIP }, () => {
  test('a holiday worked earns for everyone; a Sunday worked earns for everyone before the O go-live and for labourers only after', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await w.db.sql(`insert into public.holidays (holiday_date, name) values ('2026-12-25', 'Christmas'), ('2026-12-27', 'Sunday holiday')`);
    for (const who of [w.e1, w.e2]) {
      for (const d of ['2026-12-13', '2026-12-20', '2026-12-25', '2026-12-27']) await w.db.seedAttendance(who, d, 'P');
      await w.db.seedAttendance(who, '2026-12-06', 'A'); // a Sunday not worked earns nothing
    }
    // staff: Sunday 13th (before the go-live), the holiday 25th and the Sunday holiday 27th; not Sunday 20th
    assert.equal(Number(await earned(w, w.e1)), 3);
    assert.equal(Number(await earned(w, w.e2)), 4);
    assert.equal(Number(await w.db.sql(`select private.comp_off_left($1) as n`, [w.e1.id]).then((r) => r[0].n)), 3);
  });

  test('a labourer earns one day for every 8 hours of approved overtime, all time; staff, pending and rejected earn nothing', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    const ot = (who, day, from, to, st) => w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, status, decided_by, decided_at)
      values ($1, $2, $3, $4, 'late pour', $5, case when $5 <> 'pending' then $6::uuid end, case when $5 <> 'pending' then now() end)`, [who.id, day, from, to, st, w.hr.id]);
    for (const who of [w.e1, w.e2]) {
      for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) await ot(who, d, 1080, 1440, 'approved'); // 6 h each: 18 h
      await ot(who, '2026-12-04', 1080, 1440, 'pending');
      await ot(who, '2026-12-05', 1080, 1440, 'rejected');
    }
    assert.equal(Number(await earned(w, w.e2)), 2);
    assert.equal(Number(await earned(w, w.e1)), 0);
    await ot(w.e2, '2026-12-07', 1080, 1440, 'approved'); // 24 h
    assert.equal(Number(await earned(w, w.e2)), 3);
  });
});

describe('overtime requests (HR adds them since spec M)', { skip: SKIP }, () => {
  const ask = (w, who, p, iso) => rpc(w, who === w.hr ? w.hr2 : w.hr, 'request_overtime', { p: { employee_id: who.id, att_date: '2026-12-15', from: '18:30', to: '21:30', note: 'Slab casting', ...p } }, iso);  // R18: not HR's own
  const decide = (w, who, id, approve, iso) => rpc(w, who, 'decide_overtime', { p_id: id, p_approve: approve }, iso);

  test('HR adds a labourer\'s day; the team supervisor or HR decides; nobody their own; other teams forbidden', async (t) => {
    const w = await world(t);
    for (const who of [w.e1, w.sup]) await worked(w, who, '2026-12-15');
    const r = await ask(w, w.e1, {});
    assert.deepEqual([r.employee_id, r.att_date, r.from, r.to, r.minutes, r.note, r.status, r.can_decide],
      [w.e1.id, '2026-12-15', '18:30', '21:30', 180, 'Slab casting', 'pending', true]);
    for (const who of [w.e1, w.e2, w.sup2, w.free]) await rejectsWith(decide(w, who, r.id, true), 'forbidden');
    const d = await decide(w, w.sup, r.id, true);
    assert.deepEqual([d.status, d.decided_by_name], ['approved', 'Sam Supervisor']);
    await rejectsWith(decide(w, w.hr, r.id, false), 'already_decided');
    const mine = await ask(w, w.sup, {});
    await rejectsWith(decide(w, w.sup, mine.id, true), 'forbidden');
    assert.equal((await decide(w, w.hr, mine.id, false)).status, 'rejected');
  });

  test('a supervisor decides only today back to 7 days (date_locked); HR any day', async (t) => {
    const w = await world(t);
    await worked(w, w.e1, '2026-12-09');
    await worked(w, w.e2, '2026-12-08');
    const edge = await ask(w, w.e1, { att_date: '2026-12-09' });
    const old = await ask(w, w.e2, { att_date: '2026-12-08' });
    await rejectsWith(decide(w, w.sup, old.id, true), 'date_locked');
    assert.equal((await decide(w, w.sup, edge.id, true)).status, 'approved');
    assert.equal((await decide(w, w.hr, old.id, true)).status, 'approved');
  });

  test('what can be asked: HH:MM times, to after from, the last 31 days, not ahead of now; plain-text note; one per day (overlap)', async (t) => {
    const w = await world(t);
    await worked(w, w.e1, '2026-12-15', '2026-12-16');
    for (const bad of [{ from: '6pm' }, { to: '24:00' }, { from: '21:30', to: '18:30' }, { to: '18:30' }, { att_date: '2026-11-14' },
      { att_date: '2026-12-17' }, { att_date: '2026-12-16', to: '19:00' }, { note: 'two\nlines' }, { note: ' ' }, { note: 'x'.repeat(301) }, { att_date: 'today' }]) {
      await rejectsWith(ask(w, w.e1, bad), 'invalid_input');
    }
    assert.equal((await ask(w, w.e1, { att_date: '2026-12-16', to: '19:00' }, '2026-12-16T13:45:00Z')).minutes, 30);
    const r = await ask(w, w.e1, {});
    await rejectsWith(ask(w, w.e1, { from: '22:00', to: '23:00' }), 'overlap');
    assert.equal((await rpc(w, w.e1, 'cancel_overtime', { p_id: r.id })).status, 'cancelled');
    await rejectsWith(rpc(w, w.e2, 'cancel_overtime', { p_id: r.id }), 'forbidden');
    assert.equal((await ask(w, w.e1, { from: '22:00', to: '23:00' })).status, 'pending');
  });

  test('get_overtime: own; a supervisor also the team; HR all; can_decide matches who may decide', async (t) => {
    const w = await world(t);
    const ids = {};
    for (const who of ['e1', 'e4', 'sup', 'hr']) await worked(w, w[who], '2026-12-15');
    for (const who of ['e1', 'e4', 'sup', 'hr']) ids[who] = (await ask(w, w[who], {})).id;
    const seen = async (who) => Object.fromEntries((await rpc(w, w[who], 'get_overtime', { p_status: 'all' })).map((r) => [r.id, r.can_decide]));
    assert.deepEqual(await seen('e1'), { [ids.e1]: false });
    assert.deepEqual(await seen('sup'), { [ids.e1]: true, [ids.sup]: false });
    assert.deepEqual(await seen('hr'), { [ids.e1]: true, [ids.e4]: true, [ids.sup]: true, [ids.hr]: false });
    await rejectsWith(rpc(w, w.e1, 'get_overtime', { p_status: 'done' }), 'invalid_input');
  });
});

// Spec M replaced T-117: an entry needs no check-in (HR adds what the switch missed); it is a labourer's, on a working day, from 18:30.
describe('what an overtime entry must be (spec M)', { skip: SKIP }, () => {
  const ask = (w, who, day, from, to) => rpc(w, w.hr, 'request_overtime', { p: { employee_id: who.id, att_date: day, from, to, note: 'Slab casting' } });
  const decide = (w, who, id, approve = true) => rpc(w, who, 'decide_overtime', { p_id: id, p_approve: approve });

  test('labourers only (staff forbidden); a Sunday or holiday is off_day; before 18:30 is overtime_outside; approval checks again', async (t) => {
    const w = await world(t);
    await rejectsWith(ask(w, w.e1, '2026-12-15', '18:30', '20:00'), 'forbidden');
    await labour(w, w.e2);
    await rpc(w, w.hr, 'upsert_holiday', { p: { holiday_date: '2026-12-11', name: 'Company holiday' } });
    await rejectsWith(ask(w, w.e2, '2026-12-13', '18:30', '20:00'), 'off_day');
    await rejectsWith(ask(w, w.e2, '2026-12-11', '18:30', '20:00'), 'off_day');
    await rejectsWith(ask(w, w.e2, '2026-12-14', '18:29', '20:00'), 'overtime_outside');
    const b = await ask(w, w.e2, '2026-12-15', '18:30', '21:00');
    const c = await ask(w, w.e2, '2026-12-10', '18:30', '21:00');
    await rpc(w, w.hr, 'upsert_holiday', { p: { holiday_date: '2026-12-15', name: 'Company holiday' } });
    await rejectsWith(decide(w, w.sup, b.id), 'off_day');
    await w.db.sql(`update public.profiles set worker_type = 'staff' where id = $1`, [w.e2.id]);
    await rejectsWith(decide(w, w.sup, c.id), 'forbidden');
    assert.deepEqual((await w.db.sql('select status from public.overtime_requests order by id')).map((x) => x.status), ['pending', 'pending']);
    assert.equal((await decide(w, w.sup, c.id, false)).status, 'rejected', 'rejecting still works');
  });
});

describe('OD requests', { skip: SKIP }, () => {
  const ask = (w, who, p, iso) => rpc(w, who, 'request_od', { p: { att_date: '2026-12-17', place: 'Site B, Hosur', reason: 'Pour supervision', ...p } }, iso);
  const decide = (w, who, id, approve, iso) => rpc(w, who, 'decide_od', { p_id: id, p_approve: approve }, iso);

  test('the employee, or their supervisor, asks; the team supervisor or HR approves; the empty or P day becomes OD', async (t) => {
    const w = await world(t);
    const own = await ask(w, w.e1, {});
    const forE2 = await ask(w, w.sup, { employee_id: w.e2.id, att_date: '2026-12-16' });
    assert.deepEqual([forE2.employee_id, forE2.requested_by_name, forE2.place, forE2.status], [w.e2.id, 'Sam Supervisor', 'Site B, Hosur', 'pending']);
    for (const [who, emp] of [[w.sup, w.e4], [w.e1, w.e2], [w.sup2, w.e1]]) await rejectsWith(ask(w, who, { employee_id: emp.id }), 'forbidden');
    await w.db.seedAttendance(w.e2, '2026-12-16', 'P');
    for (const who of [w.e1, w.sup2]) await rejectsWith(decide(w, who, own.id, true), 'forbidden');
    assert.equal((await decide(w, w.sup, own.id, true)).status, 'approved');
    assert.equal((await decide(w, w.hr, forE2.id, true)).status, 'approved');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => [m.att_date, m.status, m.marked_by]), [['2026-12-17', 'OD', w.sup.id]]);
    assert.deepEqual((await w.db.attendanceOf(w.e2)).map((m) => [m.att_date, m.status, m.marked_by]), [['2026-12-16', 'OD', w.hr.id]]);
  });

  test('a day with another mark is refused (day_marked) and nothing changes; a supervisor only back to 7 days; nobody their own', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-17', 'CL');
    const r = await ask(w, w.e1, {});
    await rejectsWith(decide(w, w.hr, r.id, true), 'day_marked');
    assert.equal(await status(w, 'od_requests', r.id), 'pending');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => m.status), ['CL']);
    const old = await ask(w, w.e2, { att_date: '2026-12-08' }, '2026-12-15T13:00:00Z'); // asked in time, decided a day too late
    await rejectsWith(decide(w, w.sup, old.id, true), 'date_locked');
    const mine = await ask(w, w.sup, {});
    await rejectsWith(decide(w, w.sup, mine.id, true), 'forbidden');
    assert.equal((await decide(w, w.hr, mine.id, false)).status, 'rejected');
  });

  test('what can be asked: today back to 7 days and up to 90 ahead; place and reason plain text; one per person and day', async (t) => {
    const w = await world(t);
    for (const bad of [{ att_date: '2026-12-08' }, { att_date: '2027-03-17' }, { place: '' }, { place: 'Site‮B' }, { reason: 'a\tb' },
      { place: 'x'.repeat(101) }, { att_date: '17-12-2026' }]) {
      await rejectsWith(ask(w, w.e1, bad), 'invalid_input');
    }
    await rejectsWith(ask(w, w.sup, { employee_id: w.off.id }), 'invalid_input');
    const r = await ask(w, w.e1, {});
    await rejectsWith(ask(w, w.sup, { employee_id: w.e1.id }), 'overlap');
    await rejectsWith(rpc(w, w.e2, 'cancel_od', { p_id: r.id }), 'forbidden');
    assert.equal((await rpc(w, w.e1, 'cancel_od', { p_id: r.id })).status, 'cancelled');
  });

  test('on an approved OD day check-in works outside every zone and the mark stays OD', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'upsert_zone', { p: { name: 'Head office', lat: HQ.lat, lng: HQ.lng, radius_m: 200 } });
    const far = north(HQ, 5000);
    const checkIn = (who) => rpc(w, who, 'check_in', { p_lat: far.lat, p_lng: far.lng, p_accuracy: 20 }, '2026-12-17T04:00:00Z');
    await rejectsWith(checkIn(w.e2), 'out_of_zone');
    const r = await ask(w, w.e1, {});
    await decide(w, w.sup, r.id, true);
    const c = await checkIn(w.e1);
    assert.equal(c.in_zone_id, null);
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => m.status), ['OD']);
  });

  test('get_od_requests: own (asked for them or by them); a supervisor also the team; HR all', async (t) => {
    const w = await world(t);
    const a = await ask(w, w.sup, { employee_id: w.e1.id });
    const b = await ask(w, w.e4, {});
    const seen = async (who) => (await rpc(w, who, 'get_od_requests', { p_status: 'all' })).map((r) => r.id).sort((x, y) => x - y);
    assert.deepEqual(await seen(w.e1), [a.id]);
    assert.deepEqual(await seen(w.sup), [a.id]);
    assert.deepEqual(await seen(w.e4), [b.id]);
    assert.deepEqual(await seen(w.hr), [a.id, b.id]);
  });
});

describe('the 18:30 automatic check-out (spec M)', { skip: SKIP }, () => {
  test('everyone still ON today is switched OFF at 18:30 India, a lunch begun before spec M ends then; other rows stay', async (t) => {
    const w = await world(t);
    const ins = (who, day, ci, ls, le, co) => w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out)
      values ($1, $2, $3, $4, $5, $6)`, [who.id, day, ci, ls, le, co]);
    await ins(w.e1, '2026-12-16', '2026-12-16T03:30:00Z', null, null, null);
    await ins(w.e2, '2026-12-16', '2026-12-16T03:30:00Z', '2026-12-16T12:00:00Z', null, null);
    await ins(w.e4, '2026-12-16', '2026-12-16T03:30:00Z', null, null, '2026-12-16T11:00:00Z');
    await ins(w.free, '2026-12-15', '2026-12-15T03:30:00Z', null, null, null);
    const n = await at(w, () => w.db.sql('select private.auto_checkout() as n'), '2026-12-16T13:00:05Z');
    assert.equal(n[0].n, 2);
    const rows = await w.db.sql(`select employee_id, lunch_end, check_out, auto_out from public.checkins order by id`);
    const ms = (x) => (x ? new Date(x).toISOString() : null);
    assert.deepEqual(rows.map((r) => [ms(r.lunch_end), ms(r.check_out), r.auto_out]), [
      [null, '2026-12-16T13:00:00.000Z', true],
      ['2026-12-16T13:00:00.000Z', '2026-12-16T13:00:00.000Z', true],
      [null, '2026-12-16T11:00:00.000Z', false],
      [null, null, false],
    ]);
  });
});

describe('backup and export cover the new tables', { skip: SKIP }, () => {
  test('RLS on, no direct access, a select grant to backup_reader', async (t) => {
    const w = await world(t);
    for (const tb of ['overtime_requests', 'od_requests']) {
      const [r] = await w.db.sql(`select c.relrowsecurity as rls, has_table_privilege('backup_reader', c.oid, 'select') as backup,
        has_table_privilege('authenticated', c.oid, 'select') as auth from pg_class c where c.oid = $1::regclass`, [`public.${tb}`]);
      assert.deepEqual(r, { rls: true, backup: true, auth: false }, tb);
    }
  });
});
