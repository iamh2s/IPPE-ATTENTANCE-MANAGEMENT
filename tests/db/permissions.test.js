// Slice P (Friday): permissions (short time off in hours), the automatic Absent, the policies page. docs/orders/2026-12-17.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
const rpc = (w, who, name, args, iso) => at(w, () => w.db.rpc(who, name, args), iso);
const ask = (w, who, p, iso) => rpc(w, who, 'request_permission', { p: { att_date: '2026-12-17', from: '10:00', to: '11:30', reason: 'Bank', ...p } }, iso);
const decide = (w, who, id, ok, iso) => rpc(w, who, 'decide_permission', { p_id: id, p_approve: ok }, iso);
const statusOf = async (w, id) => (await w.db.sql('select status from public.permission_requests where id = $1', [id]))[0].status;

describe('permission requests (slice P)', { skip: SKIP }, () => {
  test('a person asks for up to 2 hours of one working day; HR approves; the empty or P day becomes PERM, by HR', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, {});
    assert.deepEqual([r.att_date, r.from, r.to, r.minutes, r.reason, r.status, r.full_name, r.can_decide],
      ['2026-12-17', '10:00', '11:30', 90, 'Bank', 'pending', 'Eve One', false]);
    const d = await decide(w, w.hr, r.id, true);
    assert.deepEqual([d.status, d.decided_by_name], ['approved', 'Hana HR']);
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => [m.att_date, m.status, m.marked_by]), [['2026-12-17', 'PERM', w.hr.id]]);
    await w.db.seedAttendance(w.e2, '2026-12-17', 'P');
    await decide(w, w.hr, (await ask(w, w.e2, { from: '16:00', to: '18:00' })).id, true);
    assert.equal((await w.db.attendanceOf(w.e2))[0].status, 'PERM');
  });

  test('another mark is day_marked and nothing changes; a reject writes nothing and may be asked again; approving needs an active person', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-17', 'CL');
    const r = await ask(w, w.e1, {});
    await rejectsWith(decide(w, w.hr, r.id, true), 'day_marked');
    assert.equal(await statusOf(w, r.id), 'pending');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => m.status), ['CL']);
    const r2 = await ask(w, w.e2, {});
    assert.equal((await decide(w, w.hr, r2.id, false)).status, 'rejected');
    assert.deepEqual(await w.db.attendanceOf(w.e2), []);
    assert.equal((await ask(w, w.e2, {})).status, 'pending');
    const r3 = await ask(w, w.wfh, {});
    await w.db.sql('update public.profiles set active = false where id = $1', [w.wfh.id]);
    await rejectsWith(decide(w, w.hr, r3.id, true), 'invalid_input');
  });

  test('who decides: HR only, never their own; a supervisor is forbidden even for the team; a supervisor sees only their own', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, {});
    for (const who of [w.sup, w.e2]) await rejectsWith(decide(w, who, r.id, true), 'forbidden');
    const own = await ask(w, w.hr, {});
    await rejectsWith(decide(w, w.hr, own.id, true), 'forbidden');
    assert.equal((await decide(w, w.hr2, own.id, false)).status, 'rejected');
    await decide(w, w.hr, r.id, true);
    await rejectsWith(decide(w, w.hr2, r.id, false), 'already_decided');
    await ask(w, w.e2, {});
    await ask(w, w.sup, {});
    const seen = async (who) => (await rpc(w, who, 'get_permissions', { p_status: 'all' })).map((x) => [x.full_name, x.can_decide]);
    assert.deepEqual(await seen(w.e2), [['Eli Two', false]]);
    assert.deepEqual(await seen(w.sup), [['Sam Supervisor', false]]);
    assert.deepEqual(await seen(w.hr2), [['Sam Supervisor', true], ['Eli Two', true], ['Hana HR', false], ['Eve One', false]]);
    assert.deepEqual((await rpc(w, w.hr2, 'get_permissions', {})).map((x) => x.full_name), ['Sam Supervisor', 'Eli Two']);
  });

  test('what can be asked: at most 2 hours, inside the work hours of a working day, the leave date range, plain text, one a day', async (t) => {
    const w = await world(t);
    await rejectsWith(ask(w, w.e1, { from: '10:00', to: '12:01' }), 'permission_too_long');
    assert.equal((await ask(w, w.e1, { from: '10:00', to: '12:00' })).minutes, 120);
    await rejectsWith(ask(w, w.e1, { from: '15:00', to: '16:00' }), 'overlap');
    await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-12-25', 'Christmas', $1)`, [w.hr.id]);
    for (const bad of [{ from: '08:59', to: '10:00' }, { from: '17:00', to: '18:01' }, { to: '10:00' }, { from: '9:00' }, { to: '24:00' },
      { att_date: '2026-12-20' }, { att_date: '2026-12-25' }, { att_date: '2026-12-08' }, { att_date: '2027-03-17' }, { att_date: '2026-13-01' },
      { reason: '' }, { reason: 'a\tb' }, { reason: 'x'.repeat(301) }]) {
      await rejectsWith(ask(w, w.e2, bad), 'invalid_input');
    }
    assert.equal((await ask(w, w.e2, { att_date: '2026-12-09' })).status, 'pending'); // 7 days back
  });

  test('the owner cancels a waiting request, nobody else; a cancelled day can be asked again', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, {});
    await rejectsWith(rpc(w, w.hr, 'cancel_permission', { p_id: r.id }), 'forbidden');
    assert.equal((await rpc(w, w.e1, 'cancel_permission', { p_id: r.id })).status, 'cancelled');
    await rejectsWith(rpc(w, w.e1, 'cancel_permission', { p_id: r.id }), 'already_decided');
    assert.equal((await ask(w, w.e1, {})).status, 'pending');
  });

  test('in an approved window check-in works outside every zone, and leaving the zone checks nobody out until the window ends', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'upsert_zone', { p: { name: 'Head office', lat: HQ.lat, lng: HQ.lng, radius_m: 200 } });
    const far = north(HQ, 5000);
    const pos = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20 });
    await decide(w, w.hr, (await ask(w, w.e1, { from: '09:00', to: '10:30' })).id, true);
    await decide(w, w.hr, (await ask(w, w.e2, { from: '12:00', to: '13:30' })).id, true);
    await rejectsWith(rpc(w, w.e4, 'check_in', pos(far), '2026-12-17T04:00:00Z'), 'out_of_zone'); // no permission
    assert.equal((await rpc(w, w.e1, 'check_in', pos(far), '2026-12-17T04:00:00Z')).in_zone_id, null); // 09:30 India
    await rpc(w, w.e2, 'check_in', pos(HQ), '2026-12-17T03:30:00Z'); // 09:00 India, inside
    const ping = (iso) => rpc(w, w.e2, 'ping_location', pos(far), iso);
    await ping('2026-12-17T06:35:00Z'); // 12:05 India: in the window
    assert.equal((await ping('2026-12-17T06:40:00Z')).check_out, null);
    await ping('2026-12-17T08:05:00Z'); // 13:35 India: the window is over, the normal rule applies
    assert.notEqual((await ping('2026-12-17T08:07:00Z')).check_out, null);
  });
});

describe('the automatic Absent (slice P)', { skip: SKIP }, () => {
  const run = async (w, iso) => (await at(w, () => w.db.sql('select private.auto_absent() as n'), iso))[0].n;
  const NOTE = 'Marked automatically: no mark and no check-in';

  test('at 00:10 India it marks yesterday A for every active person who has joined and not left, with no mark and no check-in', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-21', 'P');
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in) values ($1, '2026-12-21', '2026-12-21 04:00:00+00')`, [w.e2.id]);
    await w.db.sql(`update public.profiles set doj = '2026-12-22' where id = $1`, [w.e4.id]);
    await w.db.sql(`update public.profiles set doj = '2026-12-20', date_of_leaving = '2026-12-20' where id = $1`, [w.free.id]);
    await w.db.sql(`update public.profiles set doj = '2026-12-21', date_of_leaving = '2026-12-21' where id = $1`, [w.wfh.id]); // first and last day count
    const n = await run(w, '2026-12-21T18:40:00Z'); // Tuesday 00:10 India: marks Monday 2026-12-21
    const marked = (await w.db.sql(`select p.full_name, a.marked_by, a.note from public.attendance a join public.profiles p on p.id = a.employee_id
                                     where a.att_date = '2026-12-21' and a.status = 'A' order by p.full_name`));
    assert.deepEqual(marked.map((m) => m.full_name),
      ['Hana HR', 'Hari HR', 'Sam Supervisor', 'Sia Supervisor', 'Una Unlinked', 'Wes Wfh']); // not Eve, Eli, Eva, Finn, nor Olly (inactive)
    assert.equal(n, 6);
    assert.ok(marked.every((m) => m.marked_by === null && m.note === NOTE));
    const [a] = await w.db.auditFor(w.wfh);
    assert.deepEqual([a.action, a.changed_by, a.att_date, a.new_value], ['insert', null, '2026-12-21', `A: ${NOTE}`]);
    assert.equal(await run(w, '2026-12-21T18:50:00Z'), 0); // never overwrites: a second run marks nothing
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => m.status), ['P']);
  });

  test('it writes no A on Sundays and company holidays (HOL instead: auto_marks.test.js) and nothing before its go-live (2026-12-18)', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-12-25', 'Christmas', $1)`, [w.hr.id]);
    await run(w, '2026-12-20T18:40:00Z'); // Sunday 2026-12-20
    await run(w, '2026-12-25T18:40:00Z'); // Christmas
    assert.equal(await run(w, '2026-12-17T18:40:00Z'), 0); // Thursday 2026-12-17, before the go-live
    assert.ok(await run(w, '2026-12-18T18:40:00Z') > 0); // Friday 2026-12-18, the first day
    assert.deepEqual(await w.db.sql(`select att_date::text as d, status, count(*)::int as n from public.attendance group by 1, 2 order by 1`),
      [{ d: '2026-12-18', status: 'A', n: 10 }, { d: '2026-12-20', status: 'HOL', n: 10 }, { d: '2026-12-25', status: 'HOL', n: 10 }]);
  });
});

describe('the policies page (slice P)', { skip: SKIP }, () => {
  test('everyone reads the leave policy and the privacy notice; HR edits them as multi-line plain text, audited', async (t) => {
    const w = await world(t);
    assert.deepEqual((await w.db.rpc(w.e1, 'get_policies')).map((p) => [p.key, p.body]), [['leave', ''], ['privacy', '']]);
    const text = 'Leave year: 1 January to 31 December.\nCL 12, SL 9 (₹ none, "no money").';
    const r = await w.db.rpc(w.hr, 'save_policy', { p_key: 'leave', p_body: text });
    assert.deepEqual([r.key, r.body, r.updated_by_name], ['leave', text, 'Hana HR']);
    assert.equal((await w.db.rpc(w.e2, 'get_policies'))[0].body, text);
    const [a] = await w.db.sql(`select changed_by, old_value, new_value from public.attendance_audit where action = 'policy_edit'`);
    assert.deepEqual([a.changed_by, a.old_value, a.new_value], [w.hr.id, 'leave: ', `leave: ${text}`]);
    for (const who of [w.sup, w.e1]) await rejectsWith(w.db.rpc(who, 'save_policy', { p_key: 'leave', p_body: 'x' }), 'forbidden');
    for (const [k, b] of [['rules', 'x'], ['leave', 'a\tb'], ['leave', 'a\r\nb'], ['leave', 'x'.repeat(20001)], ['leave', null]]) {
      await rejectsWith(w.db.rpc(w.hr, 'save_policy', { p_key: k, p_body: b }), 'invalid_input');
    }
  });

  test('permission_requests and policies have RLS on, a backup_reader select grant and no direct access', async (t) => {
    const w = await world(t);
    const rows = await w.db.sql(`select c.relname, c.relrowsecurity, has_table_privilege('backup_reader', c.oid, 'SELECT') as backup,
        has_table_privilege('authenticated', c.oid, 'SELECT') as authd
      from pg_class c where c.oid in ('public.permission_requests'::regclass, 'public.policies'::regclass) order by 1`);
    assert.deepEqual(rows.map((r) => [r.relname, r.relrowsecurity, r.backup, r.authd]),
      [['permission_requests', true, true, false], ['policies', true, true, false]]);
  });
});
