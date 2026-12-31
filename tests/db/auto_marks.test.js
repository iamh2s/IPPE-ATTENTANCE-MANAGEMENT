// The nightly job's automatic marks and what may replace them (docs/orders/2026-12-17.md, "Automatic Absent" and
// "Sundays and company holidays are HOL by default"). An automatic A is replaced by a later approval: leave, OD, permission,
// or a fix that adds a check-in (then P). A mark a person set, an HR-set A included, is never replaced.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP } from './harness.js';

const D = '2026-12-22';                    // a Tuesday after the go-live (2026-12-18)
const NIGHT = '2026-12-22T18:40:00Z';      // 00:10 India on the 23rd: the job marks the 22nd
const NOW = '2026-12-23T06:00:00Z';        // 11:30 India on the 23rd
const AUTO_A = 'Marked automatically: no mark and no check-in';
const rpc = (w, who, name, args, iso = NOW) => w.db.withClock(iso, () => w.db.rpc(who, name, args));
const nightly = (w, iso = NIGHT) => w.db.withClock(iso, () => w.db.sql('select private.auto_absent() as n'));
const markOf = async (w, who, day = D) => (await w.db.sql(
  `select a.status, a.note, m.full_name as by from public.attendance a left join public.profiles m on m.id = a.marked_by
    where a.employee_id = $1 and a.att_date = $2`, [who.id, day]))[0] ?? null;
// e2's A on D is HR's own mark, made before the job runs: the job leaves it, and no approval may replace it.
const hrSetsA = (w, who = w.e2) => rpc(w, w.hr, 'save_day', { p_date: D, p_rows: [{ employee_id: who.id, status: 'A', note: null }] }, '2026-12-22T12:00:00Z');

describe('an approval replaces an automatic A, never a person\'s mark', { skip: SKIP }, () => {
  test('leave: HR approves SL for an automatic-A day and it becomes SL, audited, and the balance counts it; an HR-set A is skipped as marked', async (t) => {
    const w = await world(t);
    await hrSetsA(w);
    await nightly(w);
    assert.deepEqual(await markOf(w, w.e1), { status: 'A', note: AUTO_A, by: null });
    const before = (await rpc(w, w.hr, 'get_leave_balance', { p_employee: w.e1.id, p_year: 2026 }))[0].sl;
    const r = await rpc(w, w.e1, 'request_leave', { p: { code: 'SL', from_date: D, to_date: D, reason: 'Fever' } });
    const d = await rpc(w, w.hr, 'decide_leave', { p_id: r.id, p_approve: true });
    assert.deepEqual([d.written, d.skipped], [1, []]);
    assert.deepEqual(await markOf(w, w.e1), { status: 'SL', note: null, by: 'Hana HR' });
    const after = (await rpc(w, w.hr, 'get_leave_balance', { p_employee: w.e1.id, p_year: 2026 }))[0].sl;
    assert.equal(Number(after.used), Number(before.used) + 1);
    const [log] = (await w.db.auditFor(w.e1, 'update')).filter((a) => a.att_date === D);
    assert.deepEqual([log.changed_by, log.old_value, log.new_value], [w.hr.id, `A: ${AUTO_A}`, 'SL']);

    const r2 = await rpc(w, w.e2, 'request_leave', { p: { code: 'SL', from_date: D, to_date: D, reason: 'Fever' } });
    const d2 = await rpc(w, w.hr2, 'decide_leave', { p_id: r2.id, p_approve: true });
    assert.deepEqual([d2.written, d2.skipped], [0, [{ date: D, why: 'marked' }]]);
    assert.deepEqual(await markOf(w, w.e2), { status: 'A', note: null, by: 'Hana HR' });
  });

  test('OD: an approved OD replaces an automatic A; an HR-set A is day_marked and stays', async (t) => {
    const w = await world(t);
    await hrSetsA(w);
    await nightly(w);
    const od = (who) => rpc(w, who, 'request_od', { p: { att_date: D, from: '10:00', to: '16:00', place: 'Site B', reason: 'Pour' } });
    const a = await od(w.e1);
    assert.equal((await rpc(w, w.hr, 'decide_od', { p_id: a.id, p_approve: true })).status, 'approved');
    assert.deepEqual(await markOf(w, w.e1), { status: 'OD', note: null, by: 'Hana HR' });
    const b = await od(w.e2);
    await rejectsWith(rpc(w, w.hr, 'decide_od', { p_id: b.id, p_approve: true }), 'day_marked');
    assert.deepEqual(await markOf(w, w.e2), { status: 'A', note: null, by: 'Hana HR' });
  });

  test('permission: an approved permission replaces an automatic A with PERM; an HR-set A is day_marked and stays', async (t) => {
    const w = await world(t);
    await hrSetsA(w);
    await nightly(w);
    const perm = (who) => rpc(w, who, 'request_permission', { p: { att_date: D, from: '10:00', to: '11:30', reason: 'Bank' } });
    const a = await perm(w.e1);
    assert.equal((await rpc(w, w.hr, 'decide_permission', { p_id: a.id, p_approve: true })).status, 'approved');
    assert.deepEqual(await markOf(w, w.e1), { status: 'PERM', note: null, by: 'Hana HR' });
    const b = await perm(w.e2);
    await rejectsWith(rpc(w, w.hr, 'decide_permission', { p_id: b.id, p_approve: true }), 'day_marked');
    assert.deepEqual(await markOf(w, w.e2), { status: 'A', note: null, by: 'Hana HR' });
  });

  test('a fix that adds the missing check-in turns an automatic A into P; an HR-set A stays A', async (t) => {
    const w = await world(t);
    await hrSetsA(w);
    await nightly(w);
    const fix = async (who) => {
      const r = await rpc(w, who, 'request_correction', { p: { att_date: D, field: 'check_in', time: '09:05', reason: 'Phone was off' } });
      return rpc(w, w.hr, 'decide_correction', { p_id: r.id, p_approve: true });
    };
    assert.equal((await fix(w.e1)).status, 'approved');
    assert.deepEqual(await markOf(w, w.e1), { status: 'P', note: null, by: 'Hana HR' });
    assert.equal((await fix(w.e2)).status, 'approved', 'the times are fixed');
    assert.deepEqual(await markOf(w, w.e2), { status: 'A', note: null, by: 'Hana HR' });
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins where att_date = $1`, [D]))[0].n, 2);
  });
});

describe('Sundays and company holidays are HOL by default', () => {
  const SUN = '2026-12-20';                          // a Sunday after the go-live
  const AUTO_HOL = 'Marked automatically: Sunday or company holiday';
  const night = (day) => `${day}T18:40:00Z`;          // 00:10 India the next day: the job marks `day`
  const earned = async (w, who) => Number((await rpc(w, w.hr, 'get_comp_off', { p_employee: who.id }))[0].earned);
  const holiday = (w, day, iso = NOW) => rpc(w, w.hr, 'upsert_holiday', { p: { holiday_date: day, name: 'Company holiday' } }, iso);
  const hrMarks = (w, day, rows, iso = NOW) => rpc(w, w.hr, 'save_day', { p_date: day, p_rows: rows.map(([who, status]) => ({ employee_id: who.id, status, note: null })) }, iso);

  test('the nightly job writes an automatic HOL on a Sunday and a company holiday for active people with no mark, check-in or not; the same joining, leaving and go-live rules', { skip: SKIP }, async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set doj = '2026-12-21' where id = $1`, [w.e4.id]);              // joined after
    await w.db.sql(`update public.profiles set date_of_leaving = '2026-12-19' where id = $1`, [w.free.id]); // left before
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out) values ($1, $2, '2026-12-20T03:30:00Z', '2026-12-20T12:30:00Z')`, [w.e1.id, SUN]);
    await hrMarks(w, SUN, [[w.e2, 'P']], '2026-12-20T12:00:00Z');
    assert.deepEqual(await nightly(w, night(SUN)), [{ n: 7 }], 'the 10 active people less e4, Finn and e2');
    assert.deepEqual(await markOf(w, w.e1, SUN), { status: 'HOL', note: AUTO_HOL, by: null }, 'a check-in alone changes nothing');
    assert.deepEqual(await markOf(w, w.e2, SUN), { status: 'P', note: null, by: 'Hana HR' });
    for (const who of [w.e4, w.free, w.off]) assert.equal(await markOf(w, who, SUN), null);
    const h = await rpc(w, w.hr, 'get_history', { p_from: SUN, p_to: SUN, p_person: w.e1.id });
    assert.deepEqual(h.days.map((d) => [d.status, d.auto]), [['HOL', true]]);

    await holiday(w, '2026-12-25', '2026-12-21T06:00:00Z');
    assert.deepEqual(await nightly(w, night('2026-12-25')), [{ n: 9 }], 'a weekday holiday: HOL, no A; e4 has joined by then');
    assert.deepEqual(await w.db.sql(`select distinct status, note from public.attendance where att_date = '2026-12-25'`), [{ status: 'HOL', note: AUTO_HOL }]);
    assert.deepEqual(await nightly(w, night('2026-12-13')), [{ n: 0 }], 'a Sunday before the go-live: nothing');
  });

  test('a company holiday added for a past date turns that day\'s automatic A marks into automatic HOL, audited; a person\'s marks stay', { skip: SKIP }, async (t) => {
    const w = await world(t);
    await hrSetsA(w);
    await hrMarks(w, D, [[w.wfh, 'P']], '2026-12-22T12:00:00Z');
    await nightly(w);
    await holiday(w, D);
    assert.deepEqual(await markOf(w, w.e1), { status: 'HOL', note: AUTO_HOL, by: null });
    assert.deepEqual(await markOf(w, w.e2), { status: 'A', note: null, by: 'Hana HR' }, 'an HR-set A stays');
    assert.deepEqual(await markOf(w, w.wfh), { status: 'P', note: null, by: 'Hana HR' });
    assert.equal(await earned(w, w.wfh), 1, 'the P on what is now a company holiday earns, for staff too');
    const [log] = (await w.db.auditFor(w.e1, 'update')).filter((a) => a.att_date === D);
    assert.deepEqual([log.changed_by, log.old_value, log.new_value], [w.hr.id, `A: ${AUTO_A}`, `HOL: ${AUTO_HOL}`]);
    await holiday(w, '2026-12-31');
    assert.equal(await markOf(w, w.e1, '2026-12-31'), null, 'a future holiday writes nothing: the nightly job does it');
  });

  test('a check-in or an approved fix on a Sunday or holiday keeps HOL and earns nothing; HR changing HOL to P or OD earns (holiday: everyone; Sunday: labourers only)', { skip: SKIP }, async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = any($1::uuid[])`, [[w.e2.id, w.e4.id]]); // staff can't work a Sunday
    await rpc(w, w.e2, 'check_in', {}, '2026-12-20T03:40:00Z');
    await nightly(w, night(SUN));
    const r = await rpc(w, w.e4, 'request_correction', { p: { att_date: SUN, field: 'check_in', time: '09:00', reason: 'Came for the pour' } });
    await rpc(w, w.hr, 'decide_correction', { p_id: r.id, p_approve: true });
    for (const who of [w.e1, w.e2, w.e4]) {
      assert.deepEqual(await markOf(w, who, SUN), { status: 'HOL', note: AUTO_HOL, by: null });
      assert.equal(await earned(w, who), 0);
    }
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins where att_date = $1`, [SUN]))[0].n, 2, 'the times are kept');
    await hrMarks(w, SUN, [[w.e1, 'P'], [w.e2, 'P']]);
    assert.deepEqual([await earned(w, w.e1), await earned(w, w.e2)], [0, 1], 'a Sunday: staff never, a labourer 1');
    await holiday(w, '2026-12-25');
    await hrMarks(w, '2026-12-25', [[w.e1, 'OD'], [w.e4, 'P']], '2026-12-26T06:00:00Z');
    assert.deepEqual([await earned(w, w.e1), await earned(w, w.e4)], [1, 1], 'a company holiday: everyone');
  });

  test('a supervisor cannot save a Sunday or company holiday (off_day, nothing saved); OD cannot be asked or approved for those days', { skip: SKIP }, async (t) => {
    const w = await world(t);
    await rejectsWith(rpc(w, w.sup, 'save_day', { p_date: SUN, p_rows: [{ employee_id: w.e1.id, status: 'P', note: null }] }), 'off_day');
    await holiday(w, D);
    await rejectsWith(rpc(w, w.sup, 'save_day', { p_date: D, p_rows: [{ employee_id: w.e1.id, status: 'A', note: null }] }), 'off_day');
    assert.deepEqual(await w.db.sql('select count(*)::int as n from public.attendance'), [{ n: 0 }]);
    assert.equal((await hrMarks(w, SUN, [[w.e1, 'P']])).saved, 1, 'HR still marks those days');

    const od = (who, p) => rpc(w, who, 'request_od', { p: { from: '10:00', to: '16:00', place: 'Site B', reason: 'Pour', ...p } });
    await rejectsWith(od(w.e1, { att_date: SUN }), 'off_day');
    await rejectsWith(od(w.sup, { att_date: D, employee_id: w.e2.id }), 'off_day');
    const later = await od(w.e2, { att_date: '2026-12-24' });
    await holiday(w, '2026-12-24');
    await rejectsWith(rpc(w, w.hr, 'decide_od', { p_id: later.id, p_approve: true }), 'off_day');
    assert.equal((await w.db.sql('select status from public.od_requests where id = $1', [later.id]))[0].status, 'pending');
    assert.equal((await rpc(w, w.hr, 'decide_od', { p_id: later.id, p_approve: false })).status, 'rejected', 'rejecting is still possible');
  });

  test('comp-off earned before the go-live is never taken away: a staff Sunday worked then still counts after the nightly HOL', { skip: SKIP }, async (t) => {
    const w = await world(t);
    await hrMarks(w, '2026-12-13', [[w.e1, 'P']], '2026-12-14T06:00:00Z');
    assert.equal(await earned(w, w.e1), 1);
    await nightly(w, night('2026-12-13'));
    await nightly(w, night(SUN));
    assert.deepEqual(await markOf(w, w.e1, '2026-12-13'), { status: 'P', note: null, by: 'Hana HR' });
    assert.deepEqual(await markOf(w, w.e1, SUN), { status: 'HOL', note: AUTO_HOL, by: null });
    assert.equal(await earned(w, w.e1), 1);
  });
});
