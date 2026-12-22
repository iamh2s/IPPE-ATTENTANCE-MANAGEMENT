// Spec M (docs/specs/M-checkin-v2.md): one switch, ON again after OFF, 6:30 PM close, automatic evening overtime.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const D = '2026-12-16'; // a Wednesday
const T = (hhmm, day = D) => new Date(`${day}T${hhmm}:00+05:30`).toISOString(); // India time -> instant
const at = (w, hhmm, fn, day = D) => w.db.withClock(T(hhmm, day), fn);
const on = (w, who, hhmm, pos = {}, day = D) => at(w, hhmm, () => w.db.rpc(who, 'check_in', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.lat ? 20 : null }), day);
const off = (w, who, hhmm, day = D, pos) => at(w, hhmm, () => w.db.rpc(who, 'check_out', pos ? { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: pos.acc ?? 20 } : {}), day);
const ping = (w, who, hhmm, pos, secs = '00') => w.db.withClock(`${T(hhmm).slice(0, 17)}${secs}.000Z`, () => w.db.rpc(who, 'ping_location', { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: 20 }));
const labour = (w, ...who) => w.db.sql(`update public.profiles set worker_type = 'labour' where id = any($1)`, [who.map((p) => p.id)]);
const row = async (w, who, day = D) => (await w.db.sql(`select check_in, check_out, away_secs, auto_out from public.checkins where employee_id = $1 and att_date = $2`, [who.id, day]))[0];
const iso = (x) => (x ? new Date(x).toISOString() : null);
const entries = (w, who) => w.db.sql(`select att_date::text, from_min, to_min, minutes, minutes_by, status, note = private.auto_ot_note() as auto
  from public.overtime_requests where employee_id = $1 order by id`, [who.id]);
const AUTO = { att_date: D, minutes_by: null, status: 'pending', auto: true };

describe('the switch: ON again after OFF (R2, R3)', { skip: SKIP }, () => {
  test('ON after a manual OFF: the position check runs again, the off time adds up, one mark only', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', HQ);
    await rejectsWith(on(w, w.e1, '09:30', HQ), 'already_checked_in');
    await off(w, w.e1, '12:00');
    await rejectsWith(off(w, w.e1, '12:10'), 'already_checked_out');
    const back = await on(w, w.e1, '12:30', HQ);
    assert.deepEqual([back.check_out, back.away_secs, back.auto_out], [null, 1800, false]);
    await off(w, w.e1, '14:00');
    await rejectsWith(on(w, w.e1, '14:10', north(HQ, 2000)), 'out_of_zone');
    assert.equal(iso((await row(w, w.e1)).check_out), T('14:00'), 'a refused ON changes nothing');
    await on(w, w.e1, '14:20', HQ);
    await off(w, w.e1, '17:00');
    const r = await row(w, w.e1);
    assert.deepEqual([iso(r.check_in), iso(r.check_out), r.away_secs], [T('09:00'), T('17:00'), 3000]);
    assert.equal((await w.db.attendanceOf(w.e1)).length, 1, 'the first ON marks P; later ONs mark nothing');
  });

  test('ON after a zone OFF: the automatic check-out is lifted and the time outside counts as off', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e2, '09:00', HQ);
    await ping(w, w.e2, '10:00', HQ);
    await ping(w, w.e2, '10:05', north(HQ, 2000));
    const out = await ping(w, w.e2, '10:06', north(HQ, 2000), '30');
    assert.deepEqual([iso(out.check_out), out.auto_out], [T('10:00'), true]);
    const back = await on(w, w.e2, '11:00', HQ);
    assert.deepEqual([back.check_out, back.auto_out, back.away_secs], [null, false, 3600]);
  });

  test('an OFF position is a sighting only when clear and inside a zone, stamped with server time (R18)', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', HQ);
    assert.equal(iso((await off(w, w.e1, '10:00', D, { ...HQ, acc: 999 })).last_inside_at), T('09:00'), 'unclear');
    await on(w, w.e1, '10:30', HQ);
    assert.equal(iso((await off(w, w.e1, '11:00', D, north(HQ, 2000))).last_inside_at), T('10:30'), 'outside');
    await on(w, w.e1, '11:30', HQ);
    assert.equal(iso((await off(w, w.e1, '12:00')).last_inside_at), T('11:30'), 'no position');
    await on(w, w.e1, '12:30', HQ);
    assert.equal(iso((await off(w, w.e1, '13:00', D, HQ)).last_inside_at), T('13:00'), 'inside');
  });

  test('an ON after midnight India starts a new day (M2)', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '20:00', HQ);
    await off(w, w.e1, '23:00', D, HQ);
    const r = await on(w, w.e1, '00:01', HQ, '2026-12-17');
    assert.deepEqual([r.att_date, r.away_secs, r.check_out], ['2026-12-17', 0, null]);
  });
});

describe('6:30 PM (R4, R5)', { skip: SKIP }, () => {
  test('from 6:30 PM only labourers switch ON, and only inside a zone (H1); staff, HR and the owner get checkin_closed', async (t) => {
    const w = await world(t);
    await labour(w, w.e2, w.wfh);
    await rejectsWith(on(w, w.e2, '18:30', HQ), 'checkin_closed'); // no zone at all
    await w.db.addZone({ by: w.hr });
    await on(w, w.e4, '09:00', HQ);
    await off(w, w.e4, '17:00');
    await on(w, w.free, '18:29', HQ);
    for (const who of [w.e1, w.hr, w.hr2, w.e4]) await rejectsWith(on(w, who, '18:30', HQ), 'checkin_closed');
    await rejectsWith(on(w, w.e1, '23:59', HQ), 'checkin_closed');
    for (const pos of [{}, north(HQ, 2000)]) await rejectsWith(on(w, w.e2, '18:30', pos), 'checkin_closed');
    await rejectsWith(on(w, w.wfh, '19:00'), 'checkin_closed'); // WFH does not exempt it
    assert.equal((await on(w, w.e2, '18:30', HQ)).check_out, null);
  });

  test('the evening job checks out everyone still ON at 6:30 PM, stamped then', async (t) => {
    const w = await world(t);
    await on(w, w.e1, '09:00');
    await on(w, w.e4, '09:00');
    await off(w, w.e4, '17:00');
    assert.equal((await at(w, '18:30', () => w.db.sql('select private.auto_checkout() as n')))[0].n, 1);
    assert.deepEqual([iso((await row(w, w.e1)).check_out), (await row(w, w.e1)).auto_out], [T('18:30'), true]);
    assert.equal(iso((await row(w, w.e4)).check_out), T('17:00'));
  });
});

describe('automatic evening overtime (R6)', { skip: SKIP }, () => {
  test('a labourer\'s ON time after 6:30 PM becomes one waiting entry per day, updated at each OFF, up to the last sighting (H1)', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', HQ);
    await at(w, '18:30', () => w.db.sql('select private.auto_checkout()'));
    assert.deepEqual(await entries(w, w.e1), [], 'nothing after 6:30 PM yet');
    await on(w, w.e1, '19:00', HQ);
    await off(w, w.e1, '20:00', D, HQ);
    assert.deepEqual(await entries(w, w.e1), [{ ...AUTO, from_min: 1140, to_min: 1200, minutes: 60 }]);
    await on(w, w.e1, '20:30', HQ);
    await off(w, w.e1, '21:00', D, HQ);
    assert.deepEqual(await entries(w, w.e1), [{ ...AUTO, from_min: 1140, to_min: 1260, minutes: 90 }]);
    await on(w, w.e1, '21:30', HQ);
    await ping(w, w.e1, '22:00', HQ);
    await off(w, w.e1, '22:30'); // no position at the OFF: the time counts to the last sighting, 22:00
    assert.deepEqual(await entries(w, w.e1), [{ ...AUTO, from_min: 1140, to_min: 1320, minutes: 120 }]);
    const [e] = await w.db.rpc(w.e1, 'get_overtime');
    assert.deepEqual([e.minutes, e.auto, e.hr_set], [120, true, false]);
  });

  test('only an ON at or after 6:30 PM counts (R18); staff, Sundays and holidays make no entry', async (t) => {
    const w = await world(t);
    await labour(w, w.e1, w.e2);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '18:00', HQ);
    await off(w, w.e1, '19:00', D, HQ);
    assert.deepEqual(await entries(w, w.e1), [], 'switched ON at 6:00 PM: nothing, even past 6:30 PM');
    await on(w, w.e1, '19:10', HQ);
    await off(w, w.e1, '19:40', D, HQ);
    assert.deepEqual(await entries(w, w.e1), [{ ...AUTO, from_min: 1150, to_min: 1180, minutes: 30 }]);
    await on(w, w.e4, '18:00', HQ);
    await off(w, w.e4, '19:00', D, HQ);
    assert.deepEqual(await entries(w, w.e4), [], 'staff');
    await w.db.sql(`insert into public.holidays (holiday_date, name) values ('2026-12-17', 'A holiday')`);
    await on(w, w.e2, '19:00', HQ, '2026-12-17');
    await off(w, w.e2, '20:00', '2026-12-17', HQ);
    assert.deepEqual(await entries(w, w.e2), [], 'holiday');
  });

  test('once decided, or once HR set the hours, later OFFs leave the entry alone', async (t) => {
    const w = await world(t);
    await labour(w, w.e1, w.e2);
    await w.db.addZone({ by: w.hr });
    for (const who of [w.e1, w.e2]) { await on(w, who, '19:00', HQ); await off(w, who, '20:00', D, HQ); }
    const [a] = await w.db.sql(`select id from public.overtime_requests where employee_id = $1`, [w.e1.id]);
    const [b] = await w.db.sql(`select id from public.overtime_requests where employee_id = $1`, [w.e2.id]);
    await at(w, '20:05', () => w.db.rpc(w.sup, 'decide_overtime', { p_id: a.id, p_approve: true }));
    await w.db.rpc(w.hr, 'set_overtime_minutes', { p_id: b.id, p_minutes: 45, p_reason: 'Left early' });
    for (const who of [w.e1, w.e2]) { await on(w, who, '20:30', HQ); await off(w, who, '21:30', D, HQ); }
    assert.deepEqual((await entries(w, w.e1)).map((e) => [e.minutes, e.status]), [[60, 'approved']]);
    assert.deepEqual((await entries(w, w.e2)).map((e) => [e.minutes, e.minutes_by, e.status]), [[45, w.hr.id, 'pending']]);
  });

  test('a rejected or cancelled day stays closed: later OFFs make no new entry', async (t) => {
    const w = await world(t);
    await labour(w, w.e1, w.e2);
    await w.db.addZone({ by: w.hr });
    for (const who of [w.e1, w.e2]) { await on(w, who, '19:00', HQ); await off(w, who, '20:00', D, HQ); }
    const [a] = await w.db.sql(`select id from public.overtime_requests where employee_id = $1`, [w.e1.id]);
    await at(w, '20:05', () => w.db.rpc(w.sup, 'decide_overtime', { p_id: a.id, p_approve: false }));
    await w.db.sql(`update public.overtime_requests set status = 'cancelled', decided_by = $1, decided_at = now() where employee_id = $1`, [w.e2.id]);  // as cancel_overtime does
    for (const who of [w.e1, w.e2]) { await on(w, who, '20:30', HQ); await off(w, who, '21:30', D, HQ); }
    assert.deepEqual((await entries(w, w.e1)).map((e) => [e.minutes, e.status]), [[60, 'rejected']]);
    assert.deepEqual((await entries(w, w.e2)).map((e) => [e.minutes, e.status]), [[60, 'cancelled']]);
  });

  test('each ON interval counts in whole minutes, rounded down: toggling every 30 seconds earns nothing', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    await w.db.addZone({ by: w.hr });
    const pos = { p_lat: HQ.lat, p_lng: HQ.lng, p_accuracy: 20 };
    const S = (hhmmss) => new Date(`${D}T${hhmmss}+05:30`).toISOString();
    const cycle = async (from, to) => {
      await w.db.withClock(S(from), () => w.db.rpc(w.e1, 'check_in', pos));
      await w.db.withClock(S(to), () => w.db.rpc(w.e1, 'check_out', pos));
    };
    for (let k = 0; k < 10; k++) await cycle(`19:0${k}:00`, `19:0${k}:30`);
    const sum = (await entries(w, w.e1)).reduce((n, e) => n + e.minutes, 0);
    assert.ok(sum <= 5, `10 cycles of 30 seconds gave ${sum} minutes`);
    await cycle('19:20:00', '19:21:30');
    assert.deepEqual((await entries(w, w.e1)).map((e) => e.minutes), [1], '90 seconds count as 1 minute, not 2');
  });

  test('a zone OFF counts up to the last time inside; the approver sees the ON, OFF and last-sighting times (R18)', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '19:00', HQ);
    await ping(w, w.e1, '19:30', HQ);
    await ping(w, w.e1, '19:40', north(HQ, 2000));
    await ping(w, w.e1, '19:41', north(HQ, 2000), '30');
    assert.deepEqual((await entries(w, w.e1)).map((e) => [e.to_min, e.minutes]), [[1170, 30]]);
    const [e] = await at(w, '19:45', () => w.db.rpc(w.sup, 'get_overtime'));
    assert.deepEqual([e.on_at, e.check_out, e.last_inside_at, e.auto_out, e.can_decide].map((x) => (typeof x === 'string' ? iso(x) : x)),
      [T('19:00'), T('19:30'), T('19:30'), true, true]);
  });
});

describe('the night close (R8)', { skip: SKIP }, () => {
  test('a switch still ON at midnight: one ON before 6:30 PM closes at 6:30 PM, an evening one at the last time inside, else at its ON time; automatic; today is left alone', async (t) => {
    const w = await world(t);
    await labour(w, w.e2);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e2, '19:00', HQ);
    await ping(w, w.e2, '21:00', HQ);
    await on(w, w.e1, '18:00', HQ);
    await on(w, w.e4, '00:01', HQ, '2026-12-17');
    assert.equal((await at(w, '00:05', () => w.db.sql('select private.night_close() as n'), '2026-12-17'))[0].n, 2);
    assert.deepEqual([iso((await row(w, w.e2)).check_out), (await row(w, w.e2)).auto_out], [T('21:00'), true]);
    assert.deepEqual([iso((await row(w, w.e1)).check_out), (await row(w, w.e1)).auto_out], [T('18:30'), true]);  // the 6:30 PM job did not run
    assert.equal((await row(w, w.e4, '2026-12-17')).check_out, null);
    assert.deepEqual((await entries(w, w.e2)).map((e) => [e.from_min, e.to_min, e.minutes]), [[1140, 1260, 120]]);
  });
});

describe('the night close after a missed 6:30 PM job (audit b)', { skip: SKIP }, () => {
  test('a switch ON before 6:30 PM gets 6:30 PM of its own day, as the job sets it: no hours after it, no overtime, a lunch closed', async (t) => {
    const w = await world(t);
    await labour(w, w.e1, w.e2);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', HQ);
    await on(w, w.e2, '09:00', HQ, '2026-12-15');  // and a missed night before that
    await w.db.sql(`update public.checkins set last_inside_at = $1, lunch_start = $2 where employee_id = $3`, [T('21:00'), T('13:00'), w.e1.id]);
    await w.db.sql(`update public.checkins set check_out = null where employee_id = $1`, [w.e2.id]);
    const n = (await at(w, '00:05', () => w.db.sql('select private.night_close() as n'), '2026-12-17'))[0].n;
    assert.equal(n, 2);
    const [e1] = await w.db.sql(`select check_out, auto_out, lunch_end from public.checkins where employee_id = $1`, [w.e1.id]);
    assert.deepEqual([iso(e1.check_out), e1.auto_out, iso(e1.lunch_end)], [T('18:30'), true, T('18:30')]);
    assert.deepEqual([iso((await row(w, w.e2, '2026-12-15')).check_out), (await row(w, w.e2, '2026-12-15')).auto_out], [T('18:30', '2026-12-15'), true]);
    assert.deepEqual([...await entries(w, w.e1), ...await entries(w, w.e2)], []);
  });

  test('the same row closed by the 6:30 PM job and by the night close ends the same', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    for (const who of [w.e1, w.e2]) await on(w, who, '09:15', HQ);
    await at(w, '18:30', () => w.db.sql('select private.auto_checkout()'));
    await w.db.sql(`update public.checkins set check_out = null, auto_out = false where employee_id = $1`, [w.e2.id]);  // as if the job had missed e2
    await at(w, '00:05', () => w.db.sql('select private.night_close()'), '2026-12-17');
    const pick = async (who) => { const r = await row(w, who); return [iso(r.check_out), r.auto_out, r.away_secs]; };
    assert.deepEqual(await pick(w.e2), await pick(w.e1));
  });
});

describe('HR adds and changes overtime (R6, R7)', { skip: SKIP }, () => {
  const add = (w, who, p) => at(w, '12:00', () => w.db.rpc(who, 'request_overtime', { p: { att_date: '2026-12-15', from: '19:00', to: '21:00', note: 'Phone was dead', ...p } }));
  test('only HR adds an entry, for a labourer, from 6:30 PM, with no check-in needed; audited', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    for (const who of [w.e1, w.sup]) await rejectsWith(add(w, who, { employee_id: w.e1.id }), 'forbidden');
    await rejectsWith(add(w, w.hr, { employee_id: w.e4.id }), 'forbidden');
    await rejectsWith(add(w, w.hr, { employee_id: w.e1.id, from: '18:00' }), 'overtime_outside');
    await rejectsWith(add(w, w.hr, {}), 'invalid_input');
    const e = await add(w, w.hr, { employee_id: w.e1.id });
    assert.deepEqual([e.employee_id, e.minutes, e.status, e.auto], [w.e1.id, 120, 'pending', false]);
    await rejectsWith(add(w, w.hr, { employee_id: w.e1.id }), 'overlap');
    const [a] = await w.db.auditFor(w.e1, 'overtime_change');
    assert.deepEqual([a.changed_by, a.old_value, JSON.parse(a.new_value)], [w.hr.id, null, { id: e.id, from: '19:00', to: '21:00', minutes: 120, note: 'Phone was dead' }]);
  });

  test('set_overtime_minutes: HR only, 0 to 480 with a plain reason (M3), waiting or approved; audited with the id; comp-off counts HR\'s minutes', async (t) => {
    const w = await world(t);
    await labour(w, w.e1);
    const e = await add(w, w.hr, { employee_id: w.e1.id });
    const set = (who, m, id = e.id, p_reason = 'Worked past midnight') => w.db.rpc(who, 'set_overtime_minutes', { p_id: id, p_minutes: m, p_reason });
    for (const who of [w.e1, w.sup]) await rejectsWith(set(who, 45), 'forbidden');
    for (const m of [-1, 481, null]) await rejectsWith(set(w.hr, m), 'invalid_input');
    for (const why of [null, ' ', 'two\nlines', 'x'.repeat(301)]) await rejectsWith(set(w.hr, 45, e.id, why), 'invalid_input');
    await rejectsWith(set(w.hr, 45, 999999), 'invalid_input');
    const r = await set(w.hr, 45);
    assert.deepEqual([r.minutes, r.hr_set], [45, true]);
    const [a] = await w.db.auditFor(w.e1, 'overtime_change').then((x) => x.slice(-1));
    assert.deepEqual([a.changed_by, JSON.parse(a.old_value), JSON.parse(a.new_value)],
      [w.hr.id, { id: e.id, minutes: 120 }, { id: e.id, minutes: 45, reason: 'Worked past midnight' }]);
    await w.db.rpc(w.hr, 'decide_overtime', { p_id: e.id, p_approve: true });
    await set(w.hr, 480);
    assert.equal((await w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }))[0].earned, 1, '8 approved hours = 1 day');
    const e2 = await add(w, w.hr, { employee_id: w.e1.id, att_date: '2026-12-14' });
    await w.db.rpc(w.hr, 'decide_overtime', { p_id: e2.id, p_approve: false });
    await rejectsWith(set(w.hr, 60, e2.id), 'already_decided');
  });

  test('HR never adds or changes their own entry; another HR may (R18)', async (t) => {
    const w = await world(t);
    await labour(w, w.hr);
    await rejectsWith(add(w, w.hr, { employee_id: w.hr.id }), 'forbidden');
    const e = await add(w, w.hr2, { employee_id: w.hr.id });
    await rejectsWith(w.db.rpc(w.hr, 'set_overtime_minutes', { p_id: e.id, p_minutes: 60, p_reason: 'Mine' }), 'forbidden');
    assert.equal((await w.db.rpc(w.hr2, 'set_overtime_minutes', { p_id: e.id, p_minutes: 60, p_reason: 'Checked' })).minutes, 60);
  });
});

describe('lunch is gone (R9, R12)', { skip: SKIP }, () => {
  test('no lunch RPCs; a correction takes check_in or check_out only', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql(`select proname from pg_proc where proname in ('start_lunch', 'end_lunch')`), []);
    await on(w, w.e1, '09:00');
    const ask = (field) => at(w, '12:00', () => w.db.rpc(w.e1, 'request_correction', { p: { att_date: D, field, time: '09:05', reason: 'Late scan' } }));
    for (const f of ['lunch_start', 'lunch_end']) await rejectsWith(ask(f), 'invalid_input');
    assert.equal((await ask('check_in')).field, 'check_in');
  });
});

describe('check-in only while employed', { skip: SKIP }, () => {
  test('before the joining date or after the leaving date the switch is refused with not_employed; on those days it works', async (t) => {
    const w = await world(t);
    const dates = (doj, left) => w.db.sql(`update public.profiles set doj = $2, date_of_leaving = $3 where id = $1`, [w.e1.id, doj, left]);
    await dates('2026-12-17', null);
    await rejectsWith(on(w, w.e1, '09:00'), 'not_employed');
    await dates('2026-11-01', '2026-12-15');
    await rejectsWith(on(w, w.e1, '09:00'), 'not_employed');
    assert.equal(await row(w, w.e1), undefined, 'nothing written');
    await dates('2026-12-16', '2026-12-16');
    assert.equal((await on(w, w.e1, '09:00')).check_out, null);
  });
});
