// Spec S4 (B3): check-in only in the app (check_in p_app = true) once the owner turns on private.app_only(), unless HR ticked
// the person (profiles.web_checkin). While the switch is off (as shipped) the website works as before. checkins.by_app
// records where each ON came from.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, SKIP, SCHEMA_FILE, HQ, north } from './harness.js';

const D = '2026-12-16';  // a Wednesday
const T = (hm) => new Date(`${D}T${hm}:00+05:30`).toISOString();
const rpc = (w, who, name, args, hm = '09:00') => w.db.withClock(T(hm), () => w.db.rpc(who, name, args));
const pos = (p, extra = {}) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20, ...extra });
/** The owner's one line in the SQL Editor. */
const appOnly = (w, on) => w.db.sql(`create or replace function private.app_only() returns boolean language sql stable set search_path = '' as 'select ${on}'`);
const tick = (w, who) => w.db.sql('update public.profiles set web_checkin = true where id = $1', [who.id]);
const rows = (w) => w.db.sql('select employee_id, by_app from public.checkins order by id');

describe('S4: check-in in the app, the website for ticked people once the switch is on', { skip: SKIP }, () => {
  test('the switch ships off; re-running the schema keeps what the owner set', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql('select private.app_only() as on'), [{ on: false }]);
    await appOnly(w, true);
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.deepEqual(await w.db.sql('select private.app_only() as on'), [{ on: true }], 'a new release pasted over keeps the switch on');
  });

  test('switch off: the website checks in as before (by_app false) and the app too (by_app true)', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
    assert.equal((await rpc(w, w.e1, 'check_in', pos(HQ))).by_app, false);
    assert.equal((await rpc(w, w.e2, 'check_in', pos(HQ, { p_app: true }))).by_app, true);
    assert.equal((await rpc(w, w.free, 'check_in', pos(HQ, { p_app: null }))).by_app, false);
    assert.deepEqual((await rows(w)).map((x) => [x.employee_id, x.by_app]), [[w.e1.id, false], [w.e2.id, true], [w.free.id, false]]);
  });

  test('switch on: without p_app = true an unticked person gets use_app before any other check, and nothing is written', async (t) => {
    const w = await world(t);
    await appOnly(w, true);
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
    for (const extra of [{}, { p_app: false }, { p_app: null }]) await rejectsWith(rpc(w, w.e1, 'check_in', pos(HQ, extra)), 'use_app', JSON.stringify(extra));
    await rejectsWith(rpc(w, w.e2, 'check_in', pos(north(HQ, 5000))), 'use_app', 'before the zone check');
    await rejectsWith(rpc(w, w.hr, 'check_in', {}), 'use_app', 'HR checks in on the app like everyone else');
    assert.deepEqual(await rows(w), []);
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    const r = await rpc(w, w.e1, 'check_in', pos(HQ, { p_app: true }));
    assert.deepEqual([r.by_app, r.zone_name], [true, 'Head office']);
    await rejectsWith(rpc(w, w.e2, 'check_in', pos(north(HQ, 5000), { p_app: true })), 'out_of_zone', 'the app gets the zone rules as before');
  });

  test('switch on: a ticked person checks in on the website (by_app false) or in the app; by_app follows each ON', async (t) => {
    const w = await world(t);
    await appOnly(w, true);
    await tick(w, w.e1);
    assert.equal((await rpc(w, w.e1, 'check_in', {}, '09:00')).by_app, false);
    await rpc(w, w.e1, 'check_out', {}, '12:00');
    assert.equal((await rpc(w, w.e1, 'check_in', { p_app: true }, '13:00')).by_app, true);
    await rpc(w, w.e1, 'check_out', {}, '14:00');
    assert.equal((await rpc(w, w.e1, 'check_in', {}, '15:00')).by_app, false);
    await rpc(w, w.e2, 'check_in', { p_app: true }, '09:00');
    await rpc(w, w.e2, 'check_out', {}, '12:00');
    await rejectsWith(rpc(w, w.e2, 'check_in', {}, '13:00'), 'use_app', 'an unticked person turns ON again only in the app');
    const [e2] = await w.db.sql('select by_app, check_out from public.checkins where employee_id = $1', [w.e2.id]);
    assert.deepEqual([e2.by_app, e2.check_out !== null], [true, true], 'unchanged, still OFF');
  });

  test('web_checkin: false for a new profile; HR sets it with upsert_employee, it is returned, audited and read with the profile', async (t) => {
    const w = await world(t);
    const [col] = await w.db.sql(`select is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'profiles' and column_name = 'web_checkin'`);
    assert.deepEqual(col, { is_nullable: 'NO', column_default: 'false' });
    const made = await w.db.rpc(w.hr, 'upsert_employee', { p: { email: 'new.one@example.com', full_name: 'New One', emp_code: 'N1' } });
    assert.equal(made.web_checkin, false);
    assert.equal((await w.db.rpc(w.hr, 'upsert_employee', { p: { id: made.id, web_checkin: true } })).web_checkin, true);
    const [a] = await w.db.sql(`select old_value::jsonb ->> 'web_checkin' as was, new_value::jsonb ->> 'web_checkin' as now
      from public.attendance_audit where action = 'profile_change' and employee_id = $1 order by id desc limit 1`, [made.id]);
    assert.deepEqual(a, { was: 'false', now: 'true' });
    assert.equal((await w.db.rpc(w.hr, 'upsert_employee', { p: { id: made.id, web_checkin: false } })).web_checkin, false);
    await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: made.id, web_checkin: 'maybe' } }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.sup, 'upsert_employee', { p: { id: w.e1.id, web_checkin: true } }), 'forbidden');
    assert.deepEqual(await w.db.query(w.hr, 'select web_checkin from public.profiles where id = $1', [made.id]), [{ web_checkin: false }]);
  });

  test('check_in has one signature, (p_lat, p_lng, p_accuracy, p_app), all with defaults', async (t) => {
    const w = await world(t);
    const r = await w.db.sql(`select pg_get_function_identity_arguments(p.oid) as args from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_in'`);
    assert.deepEqual(r, [{ args: 'p_lat double precision, p_lng double precision, p_accuracy double precision, p_app boolean' }]);
  });
});
