// Deploy safety: schema.sql is re-run on every change (docs/CONTRACT.md section 12) and first_hr.sql starts the system.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createDb, world, rejectsWith, denied, SKIP, SCHEMA_FILE, FIRST_HR_FILE, row } from './harness.js';

describe('schema.sql can be re-run on a live database', { skip: SKIP }, () => {
  test('re-running keeps all data, edited status codes and still locks everything down', async (t) => {
    const w = await world(t);
    const today = await w.db.today();
    await w.db.rpc(w.hr, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P', 'kept')] });
    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'P', label: 'Present (edited)', sort: 7 } });
    const count = async (table) => (await w.db.sql(`select count(*)::int as n from ${table}`))[0].n;
    const before = { p: await count('public.profiles'), a: await count('public.attendance'), au: await count('public.attendance_audit'), c: await count('public.status_codes') };

    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8')); // second run
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8')); // and a third

    assert.deepEqual({ p: await count('public.profiles'), a: await count('public.attendance'), au: await count('public.attendance_audit'), c: await count('public.status_codes') }, before);
    assert.deepEqual((await w.db.sql(`select label, sort from public.status_codes where code = 'P'`))[0], { label: 'Present (edited)', sort: 7 });
    assert.equal((await w.db.attendanceOf(w.e1))[0].note, 'kept');

    // still works
    assert.equal((await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e2, 'A')] })).saved, 1);
    // still locked
    await denied(w.db.rpc('anon', 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] }));
    assert.equal(await w.db.rpc('anon', 'ping'), 'ok');
    await denied(w.db.query(w.hr, `select * from public.attendance`));
    await denied(w.db.query(w.hr, `delete from public.profiles`));
    const policies = await w.db.sql(`select tablename, policyname from pg_policies where schemaname = 'public' order by 1, 2`);
    assert.equal(policies.length, 2, `policies are replaced, not duplicated: ${JSON.stringify(policies)}`);
    const trig = await w.db.sql(`select count(*)::int as n from pg_trigger where tgrelid = 'public.attendance'::regclass and not tgisinternal`);
    assert.equal(trig[0].n, 1, 'one audit trigger, not one per run');
  });

  test('a re-run does not reset rate limits or touch the rate log', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.e1, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' });
    const before = (await w.db.sql(`select count(*)::int as n from private.rate_log`))[0].n;
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.equal((await w.db.sql(`select count(*)::int as n from private.rate_log`))[0].n, before);
  });
});

describe('first_hr.sql', { skip: SKIP || (!existsSync(FIRST_HR_FILE) && 'supabase/first_hr.sql does not exist') }, () => {
  const firstHr = () => readFileSync(FIRST_HR_FILE, 'utf8');

  test('creates an HR profile that links on the first Google login and can then run the whole app', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    await db.exec(firstHr());
    const [hr] = await db.sql(`select id, email, role, active, user_id from public.profiles`);
    assert.deepEqual({ role: hr.role, active: hr.active, user_id: hr.user_id }, { role: 'hr', active: true, user_id: null });

    const g = await db.addUser({ email: hr.email });
    const p = await db.rpc(g, 'link_profile');
    assert.equal(p.id, hr.id);
    assert.equal(p.role, 'hr');

    const emp = await db.rpc(g, 'upsert_employee', { p: { email: 'first.employee@example.com', full_name: 'First Employee', emp_code: 'F1' } });
    assert.equal(emp.role, 'employee');
    assert.equal((await db.rpc(g, 'get_audit', { p_from: '2026-01-01', p_to: '2026-12-31' })).length > 0, true);
  });

  test('running it again restores access if HR was lost (recovery), without duplicating the profile', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    await db.exec(firstHr());
    await db.sql(`update public.profiles set role = 'employee', active = false`);
    await db.exec(firstHr());
    const rows = await db.sql(`select role, active from public.profiles`);
    assert.deepEqual(rows, [{ role: 'hr', active: true }]);
  });

  test('before any HR exists, nobody can use the API: a Google user is not registered', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    const g = await db.addUser({ email: 'nobody@example.com' });
    await rejectsWith(db.rpc(g, 'link_profile'), 'not_registered');
    await rejectsWith(db.rpc(g, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }), 'not_registered');
  });
});
