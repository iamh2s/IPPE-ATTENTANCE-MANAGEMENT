// Pre-release functional checks (tester, 2026-12-17): the rules most likely to be wrong, checked against an independent
// calculation in this file (not copied from schema.sql): leave allowance, EL lock, HL, leave over off days, permissions,
// the three comp-off sources, and the two nightly jobs.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP } from './harness.js';
import { historyRows, monthSummary } from '../../js/history-rules.js';

const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
const set = (w, who, cols) => w.db.sql(`update public.profiles set ${Object.keys(cols).map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`,
  [who.id, ...Object.values(cols)]);
const bal = async (w, who, year = 2026, iso = NOW) => (await at(w, () => w.db.rpc(w.hr, 'get_leave_balance', { p_employee: who.id, p_year: year }), iso))[0];
const ask = (w, who, p, iso = NOW) => at(w, () => w.db.rpc(who, 'request_leave', { p: { reason: 'Family', ...p } }), iso);
const decide = (w, id, approve = true, iso = NOW) => at(w, () => w.db.rpc(w.hr, 'decide_leave', { p_id: id, p_approve: approve }), iso);
const holiday = (w, date, name = 'Holiday') => at(w, () => w.db.rpc(w.hr, 'upsert_holiday', { p: { holiday_date: date, name } }));
const marks = async (w, who) => Object.fromEntries((await w.db.attendanceOf(who)).map((r) => [r.att_date, r.status]));

describe('leave allowance and EL (pre-release)', { skip: SKIP }, () => {
  test('a joiner after the P go-live: every day-of-month and month against an independent calculation, halves rounded up', async (t) => {
    const w = await world(t);
    const half = (x) => Math.floor(x * 2 + 0.5) / 2; // nearest half day, a half goes up
    let n = 0;
    for (let m = 1; m <= 12; m++) {
      for (const d of [1, 2, 3, 4, 5, 28]) {
        const doj = `2027-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const months = 12 - m + (d <= 3 ? 1 : 0); // the joining month counts on the 1st to 3rd only
        const [r] = await w.db.sql(`select private.leave_allowance($1::date, 2027, 'CL') as cl, private.leave_allowance($1::date, 2027, 'SL') as sl`, [doj]); // a direct call: 72 RPC reads would hit the read limit
        assert.deepEqual([Number(r.cl), Number(r.sl)], [half(months), half(months * 0.75)], doj);
        n++;
      }
    }
    assert.equal(n, 72);
    // and through the RPC once, for one joiner, so the public path agrees with the function
    await set(w, w.e1, { doj: '2027-03-04' });
    assert.deepEqual([Number((await bal(w, w.e1, 2027)).cl.allowance), Number((await bal(w, w.e1, 2027)).sl.allowance)], [9, 7]);
  });

  test('around the go-live (2026-12-18): joined before it gets the full year, on it a December joiner gets nothing for 2026 and the full 2027', async (t) => {
    const w = await world(t);
    for (const [doj, year, cl, sl] of [['2026-12-17', 2026, 12, 9], ['2026-12-18', 2026, 0, 0], ['2026-12-18', 2027, 12, 9], ['2026-12-01', 2026, 12, 9],
      ['2027-01-01', 2027, 12, 9], ['2027-01-02', 2027, 12, 9], ['2027-01-04', 2027, 11, 8.5], ['2027-12-03', 2027, 1, 1], ['2027-12-04', 2027, 0, 0]]) {
      await set(w, w.e1, { doj });
      const b = await bal(w, w.e1, year);
      assert.deepEqual([Number(b.cl.allowance), Number(b.sl.allowance)], [cl, sl], `${doj} in ${year}`);
    }
  });

  test('EL: asking for a date on the first anniversary is el_locked, the day after is allowed; a labourer never; a labour-type supervisor can', async (t) => {
    const w = await world(t);
    await set(w, w.e1, { doj: '2025-12-16' }); // first anniversary is today
    assert.equal((await bal(w, w.e1)).el.unlocks_on, '2026-12-17');
    await rejectsWith(ask(w, w.e1, { code: 'EL', from_date: '2026-12-16', to_date: '2026-12-16' }), 'el_locked');
    assert.equal((await ask(w, w.e1, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' })).status, 'pending');
    await set(w, w.e2, { worker_type: 'labour', doj: '2020-01-01' });
    await rejectsWith(ask(w, w.e2, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' }), 'el_not_allowed');
    await set(w, w.sup, { worker_type: 'labour', doj: '2020-01-01' });
    assert.equal((await ask(w, w.sup, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' })).status, 'pending');
    await set(w, w.free, { doj: null }); // no joining date: nothing to wait for
    assert.equal((await ask(w, w.free, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' })).status, 'pending');
  });

  test('HL is half a day of CL, never of SL; a waiting HL counts against the balance; a second one over it is no_balance', async (t) => {
    const w = await world(t);
    await at(w, () => w.db.rpc(w.hr, 'adjust_leave', { p: { employee_id: w.e1.id, code: 'CL', days: -11.5, reason: 'Used earlier' } }));
    assert.equal(Number((await bal(w, w.e1)).cl.balance), 0.5);
    const first = await ask(w, w.e1, { code: 'HL', from_date: '2026-12-17', to_date: '2026-12-17' });
    await rejectsWith(ask(w, w.e1, { code: 'HL', from_date: '2026-12-18', to_date: '2026-12-18' }), 'no_balance');
    await rejectsWith(ask(w, w.e1, { code: 'CL', from_date: '2026-12-18', to_date: '2026-12-18' }), 'no_balance');
    await decide(w, first.id);
    const b = await bal(w, w.e1);
    assert.deepEqual([Number(b.cl.used), Number(b.cl.balance), Number(b.sl.used), Number(b.sl.balance)], [0.5, 0, 0, 9]);
    await rejectsWith(ask(w, w.e1, { code: 'HL', from_date: '2026-12-18', to_date: '2026-12-18' }), 'no_balance');
    await rejectsWith(ask(w, w.e1, { code: 'HL', from_date: '2026-12-18', to_date: '2026-12-19' }), 'invalid_input'); // one day only
  });

  test('Sundays and holidays inside a leave cost nothing: no mark is written on them and the balance counts the working days only', async (t) => {
    const w = await world(t);
    await holiday(w, '2026-12-21'); // a Monday
    // Fri 18, Sat 19 (a working day), Sun 20, Mon 21 (holiday), Tue 22
    const r = await ask(w, w.e1, { code: 'CL', from_date: '2026-12-18', to_date: '2026-12-22' });
    const done = await decide(w, r.id);
    assert.equal(done.written, 3);
    assert.deepEqual(done.skipped.map((s) => [s.date, s.why]), [['2026-12-20', 'off_day'], ['2026-12-21', 'off_day']]);
    assert.deepEqual(await marks(w, w.e1), { '2026-12-18': 'CL', '2026-12-19': 'CL', '2026-12-22': 'CL' });
    assert.equal(Number((await bal(w, w.e1)).cl.used), 3);
    // a range of only Sundays and holidays is refused when asked
    await rejectsWith(ask(w, w.e2, { code: 'SL', from_date: '2026-12-20', to_date: '2026-12-21' }), 'invalid_input');
  });
});

describe('permissions: the 3rd in a calendar month (pre-release)', { skip: SKIP }, () => {
  test('server marks through get_history into the monthly summary: 2 free a month, the 3rd and later deduct half a day each, the next month starts again', async (t) => {
    const w = await world(t);
    for (const d of ['2026-11-02', '2026-11-03', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']) await w.db.seedAttendance(w.e1, d, 'PERM');
    await w.db.seedAttendance(w.e1, '2026-12-11', 'A'); // 1 day deducted
    const h = await at(w, () => w.db.rpc(w.hr, 'get_history', { p_from: '2026-11-01', p_to: '2026-12-16', p_person: w.e1.id }));
    const codeOf = new Map((await w.db.sql('select * from public.status_codes')).map((c) => [c.code, c]));
    const rows = historyRows({ people: h.people, days: h.days, from: '2026-11-01', to: '2026-12-16', today: '2026-12-16' });
    const { months } = monthSummary(rows, codeOf);
    const by = Object.fromEntries(months.map((m) => [m.ym, m]));
    assert.deepEqual([by['2026-11'].perm, by['2026-11'].deducted], [2, 0]);
    assert.deepEqual([by['2026-12'].perm, by['2026-12'].absent, by['2026-12'].deducted], [4, 1, 1 + 0.5 * 2]);
  });
});

describe('comp-off: exactly the three sources (pre-release)', { skip: SKIP }, () => {
  test('a company holiday (everyone), a Sunday from 2026-12-18 (labourers; before it everyone), 8 approved overtime hours (labourers); nothing else earns', async (t) => {
    const w = await world(t);
    await set(w, w.e2, { worker_type: 'labour' });
    await holiday(w, '2026-12-24'); // a Thursday
    await holiday(w, '2026-12-27'); // a Sunday that is also a holiday
    const both = async (d, s) => { await w.db.seedAttendance(w.e1, d, s); await w.db.seedAttendance(w.e2, d, s); };
    await both('2026-12-13', 'P');  // a Sunday before the go-live: everyone earns (the old rule stays)
    await both('2026-12-20', 'P');  // a Sunday after it: labourers only
    await both('2026-12-24', 'OD'); // a holiday, on duty: everyone
    await both('2026-12-27', 'P');  // holiday on a Sunday: once, everyone
    await both('2026-12-14', 'P');  // an ordinary Monday: nothing
    await both('2026-12-15', 'WFH'); // nothing
    await both('2026-12-28', 'HOL'); // not worked: nothing (a Monday here)
    await both('2027-01-03', 'A');  // an absent Sunday: nothing
    await both('2027-01-10', 'CL'); // a leave Sunday: nothing
    const co = async (who) => (await at(w, () => w.db.rpc(who, 'get_comp_off', {})))[0];
    assert.deepEqual([Number((await co(w.e1)).earned), Number((await co(w.e2)).earned)], [3, 4]);
    // labourers: one day per 8 approved hours, summed over all requests; waiting, rejected and short totals earn nothing
    const ot = (day, from, to, status) => w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, status, decided_by, decided_at)
      values ($1, $2, $3, $4, 'Extra', $5, $6, case when $5 = 'pending' then null else now() end)`, [w.e2.id, day, from, to, status, status === 'pending' ? null : w.hr.id]);
    await ot('2026-12-14', 1080, 1260, 'approved'); // 3 h
    await ot('2026-12-15', 1080, 1260, 'approved'); // 3 h
    await ot('2026-12-16', 1080, 1199, 'approved'); // 1 h 59: 479 minutes in all
    await ot('2026-12-17', 1080, 1440, 'pending');
    await ot('2026-12-18', 1080, 1440, 'rejected');
    assert.equal(Number((await co(w.e2)).earned), 4);
    await ot('2026-12-19', 1080, 1081, 'approved'); // one more minute: 480
    assert.equal(Number((await co(w.e2)).earned), 5);
    assert.equal(Number((await co(w.e1)).earned), 3); // staff never earn from overtime
    // used: a CO day takes one
    await w.db.seedAttendance(w.e2, '2026-12-29', 'CO');
    assert.deepEqual([Number((await co(w.e2)).used), Number((await co(w.e2)).balance)], [1, 4]);
  });
});

describe('the nightly jobs (pre-release)', { skip: SKIP }, () => {
  const run = async (w, iso, fn = 'auto_absent') => (await at(w, () => w.db.sql(`select private.${fn}() as n`), iso))[0].n;
  const markOf = async (w, who, day) => (await w.db.sql('select status, note, marked_by from public.attendance where employee_id = $1 and att_date = $2', [who.id, day]))[0];

  test('automatic A: nothing before the go-live; then only active people who joined and have not left, with no mark and no check-in; twice is the same as once', async (t) => {
    const w = await world(t);
    assert.equal(await run(w, '2026-12-17T18:40:00Z'), 0); // 00:10 on the 18th covers the 17th, before the go-live
    assert.equal(await run(w, '2026-12-16T18:40:00Z'), 0);
    assert.equal((await w.db.sql('select count(*)::int as n from public.attendance'))[0].n, 0);
    await set(w, w.e2, { doj: '2026-12-18' });       // joined on the day: counts
    await set(w, w.wfh, { doj: '2026-12-19' });      // joins the day after: not yet
    await set(w, w.free, { date_of_leaving: '2026-12-17' }); // left the day before
    await set(w, w.e4, { date_of_leaving: '2026-12-18' });   // last day is that day: counts
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in) values ($1, '2026-12-18', '2026-12-18T04:00:00Z')`, [w.hr2.id]);
    const n = await run(w, '2026-12-18T18:40:00Z'); // 00:10 on the 19th covers Friday the 18th
    const got = await w.db.sql(`select a.employee_id, a.status, a.note, a.marked_by from public.attendance a where a.att_date = '2026-12-18'`);
    const ids = new Set(got.map((r) => r.employee_id));
    for (const p of [w.hr, w.sup, w.sup2, w.e1, w.e2, w.e4, w.unlinked]) assert.ok(ids.has(p.id), `${p.full_name} is marked A`);
    for (const [p, why] of [[w.wfh, 'not joined yet'], [w.free, 'already left'], [w.off, 'deactivated'], [w.hr2, 'checked in']]) assert.ok(!ids.has(p.id), `${p.full_name}: ${why}`);
    assert.equal(n, got.length);
    assert.ok(got.every((r) => r.status === 'A' && r.marked_by === null && /^Marked automatically/.test(r.note)));
    const audit = await w.db.sql(`select changed_by, action, new_value from public.attendance_audit where employee_id = $1 and att_date = '2026-12-18'`, [w.e1.id]);
    assert.deepEqual(audit.map((a) => [a.changed_by, a.action, a.new_value.split(':')[0]]), [[null, 'insert', 'A']]);
    assert.equal(await run(w, '2026-12-18T18:40:00Z'), 0);
    assert.equal((await w.db.sql('select count(*)::int as n from public.attendance'))[0].n, got.length);
  });

  test('it never overwrites a mark: P, CL, HL, an HR-set A, HOL and a note all stay exactly as they were', async (t) => {
    const w = await world(t);
    for (const [p, s, note] of [[w.e1, 'P', null], [w.e2, 'CL', null], [w.wfh, 'HL', 'half'], [w.e4, 'A', 'Not told'], [w.free, 'HOL', 'Company event'], [w.sup, 'PERM', null]]) {
      await w.db.sql('insert into public.attendance (employee_id, att_date, status, note, marked_by) values ($1, $2, $3, $4, $5)', [p.id, '2026-12-18', s, note, w.hr.id]);
    }
    const before = await w.db.sql(`select employee_id, status, note, marked_by, updated_at from public.attendance order by employee_id`);
    await run(w, '2026-12-18T18:40:00Z');
    const after = (await w.db.sql(`select employee_id, status, note, marked_by, updated_at from public.attendance order by employee_id`)).filter((r) => before.some((b) => b.employee_id === r.employee_id));
    assert.deepEqual(after, before);
    assert.equal((await markOf(w, w.e4, '2026-12-18')).marked_by, w.hr.id); // an HR-set A is not an automatic one
  });

  test('Sundays and company holidays get an automatic HOL (check-in or not), never an A, with the same joining and leaving rules', async (t) => {
    const w = await world(t);
    await holiday(w, '2026-12-24');
    await set(w, w.wfh, { doj: '2026-12-25' });
    await set(w, w.free, { date_of_leaving: '2026-12-19' });
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in) values ($1, '2026-12-20', '2026-12-20T04:00:00Z')`, [w.e1.id]);
    await w.db.seedAttendance(w.e2, '2026-12-20', 'P'); // HR marked P already
    await run(w, '2026-12-20T18:40:00Z'); // covers Sunday the 20th
    await run(w, '2026-12-24T18:40:00Z'); // covers the holiday, Thursday the 24th
    assert.deepEqual([(await markOf(w, w.e1, '2026-12-20')).status, (await markOf(w, w.e2, '2026-12-20')).status, (await markOf(w, w.sup, '2026-12-20')).status], ['HOL', 'P', 'HOL']);
    assert.equal(await markOf(w, w.free, '2026-12-20'), undefined);  // left on the 19th
    assert.equal((await markOf(w, w.e1, '2026-12-24')).status, 'HOL');
    assert.equal(await markOf(w, w.wfh, '2026-12-24'), undefined);   // joins on the 25th
    assert.equal(await markOf(w, w.off, '2026-12-20'), undefined);    // deactivated
    assert.equal((await w.db.sql(`select count(*)::int as n from public.attendance where status = 'A'`))[0].n, 0);
  });

  test('18:30 automatic check-out (spec M) closes open days of today only: a closed day, an earlier day and a later check-in stay; twice is the same as once', async (t) => {
    const w = await world(t);
    const ins = (who, day, ci, ls, le, co) => w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out) values ($1, $2, $3, $4, $5, $6)`,
      [who.id, day, ci, ls, le, co]);
    await ins(w.e1, '2026-12-18', '2026-12-18T03:30:00Z', null, null, null);                                   // open: closed at 18:30
    await ins(w.e2, '2026-12-18', '2026-12-18T03:30:00Z', '2026-12-18T07:30:00Z', '2026-12-18T08:30:00Z', null); // lunch finished, still open: closed
    await ins(w.wfh, '2026-12-18', '2026-12-18T03:30:00Z', null, null, '2026-12-18T10:00:00Z');                 // left himself at 3:30 PM: unchanged
    await ins(w.e4, '2026-12-17', '2026-12-17T03:30:00Z', null, null, null);                                    // yesterday, still open: not today's job
    await ins(w.free, '2026-12-18', '2026-12-18T13:15:00Z', null, null, null);                                  // came at 6:45 PM: after 18:30, stays open
    const n = await run(w, '2026-12-18T13:00:05Z', 'auto_checkout');
    assert.equal(n, 2);
    const rows = Object.fromEntries((await w.db.sql('select employee_id, check_out, auto_out from public.checkins')).map((r) => [r.employee_id, [r.check_out && new Date(r.check_out).toISOString(), r.auto_out]]));
    assert.deepEqual(rows[w.e1.id], ['2026-12-18T13:00:00.000Z', true]);
    assert.deepEqual(rows[w.e2.id], ['2026-12-18T13:00:00.000Z', true]);
    assert.deepEqual(rows[w.wfh.id], ['2026-12-18T10:00:00.000Z', false]);
    assert.deepEqual(rows[w.e4.id], [null, false]);
    assert.deepEqual(rows[w.free.id], [null, false]);
    assert.equal(await run(w, '2026-12-18T13:00:10Z', 'auto_checkout'), 0);
  });
});
