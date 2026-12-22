// Release readiness: today's supabase/schema.sql applied over the live database (slices A to E, an exact copy in
// fixtures/live-schema-a330a29.sql) that already holds rows made by the live RPCs. Run twice, like a re-deploy.
// Catches `create or replace` failures (changed signatures or return types), new constraints old rows break, and
// lost rows or grants. Plain PGlite here, not the harness: the harness always starts from today's schema.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCHEMA_FILE, SKIP, HQ, rejectsWith } from './harness.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const OLD_TABLES = ['public.profiles', 'public.status_codes', 'public.attendance', 'public.attendance_audit', 'public.checkins',
  'public.zones', 'public.correction_requests', 'private.rate_log'];

// Every row of the live tables, as JSON objects sorted the same way each time.
async function snapshot(pg) {
  const out = {};
  for (const t of OLD_TABLES) out[t] = (await pg.query(`select to_jsonb(t) as r from ${t} t`)).rows.map((x) => x.r);
  return out;
}
// The database's shape: functions (signature, result, grants, security definer), columns, constraints, RLS, table grants,
// triggers, policies. An upgraded database must match a fresh build: create or replace with new arguments adds a second
// function and leaves the old one (and its old rules) callable.
const SHAPE = `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') -> ' || pg_get_function_result(p.oid)
  || ' anon=' || has_function_privilege('anon', p.oid, 'execute') || ' auth=' || has_function_privilege('authenticated', p.oid, 'execute') || ' def=' || p.prosecdef as f
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
  union all select c.relnamespace::regnamespace || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' nn=' || a.attnotnull || ' def=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-')
  from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
  where c.relnamespace::regnamespace::text in ('public', 'private') and c.relkind = 'r'
  union all select conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace::regnamespace::text in ('public', 'private')
  union all select c.relnamespace::regnamespace || '.' || c.relname || ' rls=' || c.relrowsecurity || ' anon=' || has_table_privilege('anon', c.oid, 'select') || ' auth=' || has_table_privilege('authenticated', c.oid, 'select')
  from pg_class c where c.relnamespace::regnamespace::text in ('public', 'private') and c.relkind = 'r'
  union all select tgrelid::regclass || ' trigger ' || tgname from pg_trigger where not tgisinternal
  union all select schemaname || '.' || tablename || ' policy ' || policyname || ' ' || coalesce(qual, '') from pg_policies
  order by 1`;
const shape = async (pg) => (await pg.query(SHAPE)).rows.map((r) => r.f);

const keep = (rows, keys) => rows.map((r) => JSON.stringify(Object.fromEntries(keys.map((k) => [k, r[k]])))).sort();

test('the live A-E database upgrades in place, twice: every old row stays, and the new rules work on it', { skip: SKIP }, async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const sql = async (text, params = []) => (await pg.query(text, params)).rows;
  const clock = async (iso, fn) => { const real = Date.now; Date.now = () => Date.parse(iso); try { return await fn(); } finally { Date.now = real; } };
  const rpc = (who, name, args = {}, iso = '2026-12-15T06:00:00Z') => clock(iso, () => pg.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ aud: 'authenticated', role: 'authenticated', sub: who.user_id, email: who.email })]);
    await tx.exec('set local role authenticated');
    const keys = Object.keys(args);
    const r = await tx.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
    return r.rows[0].r;
  }));

  await pg.exec(read('./supabase-shim.sql'));
  await pg.exec(read('./fixtures/live-schema-a330a29.sql'));

  // The live cast: HR, a supervisor with a team of two, someone without a supervisor, someone who left.
  const person = async (p) => {
    const [u] = await sql(`insert into auth.users (email) values ($1) returning id`, [p.email]);
    await sql(`insert into auth.identities (user_id, provider, identity_data) values ($1, 'google', $2)`, [u.id, { email: p.email, email_verified: true }]);
    const [r] = await sql(`insert into public.profiles (email, full_name, emp_code, role, supervisor_id, active, doj, phone, user_id)
                           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
      [p.email, p.full_name, p.emp_code, p.role ?? 'employee', p.supervisor_id ?? null, p.active ?? true, p.doj ?? null, p.phone ?? null, u.id]);
    return r;
  };
  const hr = await person({ email: 'hana.hr@example.com', full_name: 'Hana HR', emp_code: 'HR1', role: 'hr' });
  const sup = await person({ email: 'sam.sup@example.com', full_name: 'Sam Supervisor', emp_code: 'S1', role: 'supervisor' });
  const e1 = await person({ email: 'eve.one@example.com', full_name: 'Eve One', emp_code: 'E1', supervisor_id: sup.id, doj: '2025-03-01', phone: '98765 43210' });
  const e2 = await person({ email: 'eli.two@example.com', full_name: 'Eli Two', emp_code: 'E2', supervisor_id: sup.id });
  const e3 = await person({ email: 'finn.free@example.com', full_name: 'Finn Free', emp_code: 'E3' });
  await person({ email: 'olly.off@example.com', full_name: 'Olly Off', emp_code: 'E4', supervisor_id: sup.id, active: false });
  await sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by) values ('Office', $1, $2, 150, 'everyone', $3)`, [HQ.lat, HQ.lng, hr.id]);

  // What live users did with the live RPCs: marks (a supervisor's CL too, allowed then), check-ins, fix requests.
  await rpc(hr, 'save_day', { p_date: '2026-12-13', p_rows: [{ employee_id: e1.id, status: 'P', note: 'Stock count' }] });
  await rpc(sup, 'save_day', { p_date: '2026-12-14', p_rows: [{ employee_id: e1.id, status: 'P' }, { employee_id: e2.id, status: 'CL', note: null }] });
  const at = { p_lat: HQ.lat, p_lng: HQ.lng, p_accuracy: 20 };
  await rpc(e1, 'check_in', at, '2026-12-15T03:40:00Z');
  await rpc(e1, 'start_lunch', {}, '2026-12-15T07:30:00Z');
  await rpc(e1, 'end_lunch', {}, '2026-12-15T08:10:00Z');
  await rpc(e1, 'check_out', {}, '2026-12-15T12:35:00Z');
  await rpc(e2, 'check_in', at, '2026-12-15T03:50:00Z');
  const pending = await rpc(e1, 'request_correction', { p: { att_date: '2026-12-15', field: 'check_in', time: '09:00', reason: 'Phone was off' } }, '2026-12-15T13:00:00Z');
  const done = await rpc(e2, 'request_correction', { p: { att_date: '2026-12-15', field: 'check_in', time: '09:05', reason: 'Late sync' } }, '2026-12-15T13:00:00Z');
  await rpc(sup, 'decide_correction', { p_id: done.id, p_approve: true }, '2026-12-15T13:05:00Z');

  const before = await snapshot(pg);
  assert.ok(before['public.attendance'].length >= 3 && before['public.attendance_audit'].length >= 4 && before['public.correction_requests'].length === 2);

  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  await pg.exec(schema); // the deploy
  await pg.exec(schema); // a re-run of the same file

  const after = await snapshot(pg);
  for (const tname of OLD_TABLES) {
    const keys = Object.keys(before[tname][0] ?? {});
    const now = new Set(keep(after[tname], keys));
    assert.deepEqual(keep(before[tname], keys).filter((r) => !now.has(r)), [], `${tname}: these old rows changed or went missing`);
  }
  const fresh = await PGlite.create();
  await fresh.exec(read('./supabase-shim.sql'));
  await fresh.exec(schema);
  const [want, got] = [await shape(fresh), await shape(pg)];
  await fresh.close();
  assert.ok(want.length > 400);
  assert.deepEqual(got.filter((x) => !want.includes(x)), [], 'left over from the live schema (a fresh build has none of these)');
  assert.deepEqual(want.filter((x) => !got.includes(x)), [], 'missing after the upgrade');
  assert.equal(after['public.status_codes'].length, 12, 'the 11 live codes and EL');
  assert.deepEqual((await sql(`select distinct worker_type, date_of_leaving from public.profiles`)), [{ worker_type: 'staff', date_of_leaving: null }]);

  // The rules that change for live users the moment the schema is deployed.
  await rejectsWith(rpc(sup, 'save_day', { p_date: '2026-12-15', p_rows: [{ employee_id: e2.id, status: 'CL', note: null }] }), 'code_not_allowed');
  await rejectsWith(rpc(sup, 'decide_correction', { p_id: pending.id, p_approve: true }), 'forbidden');
  assert.equal((await rpc(hr, 'decide_correction', { p_id: pending.id, p_approve: true })).status, 'approved');
  assert.deepEqual(await sql(`select check_in from public.checkins where employee_id = $1`, [e1.id]), [{ check_in: new Date('2026-12-15T03:30:00Z') }]);
  await rpc(e2, 'check_in', at, '2026-12-16T03:45:00Z');
  assert.equal((await sql(`select count(*)::int as n from public.checkins where employee_id = $1 and att_date = '2026-12-16'`, [e2.id]))[0].n, 1, 'check-in from the live zone still works');

  const history = await rpc(hr, 'get_history', { p_from: '2026-12-01', p_to: '2026-12-31', p_person: e1.id }, '2026-12-16T06:00:00Z');
  assert.deepEqual(history.days.map((d) => [d.att_date, d.status, d.marked_by_name]), [['2026-12-13', 'P', 'Hana HR'], ['2026-12-14', 'P', 'Sam Supervisor'], ['2026-12-15', 'P', 'Eve One']], 'a check-in marks P as the person');
  assert.equal(Number((await rpc(e1, 'get_leave_balance', {}, '2026-12-16T06:00:00Z'))[0].cl.allowance), 12);

  // The automatic Absent on the first working day after the go-live: active people with no mark and no check-in.
  const [{ n }] = await clock('2026-12-22T18:40:00Z', () => sql(`select private.auto_absent() as n`));
  assert.equal(n, 5, 'Hana, Sam, Eve, Eli and Finn; not Olly, who left');

  // The old backup role: live has it with its grants; schema.sql leaves it with no login, no password and no grants.
  assert.deepEqual(await sql(`select r.rolcanlogin as login, r.rolbypassrls as bypassrls, (select a.rolpassword is null from pg_authid a where a.oid = r.oid) as no_password,
        (select count(*)::int from pg_class c, aclexplode(c.relacl) x where x.grantee = r.oid) as table_grants,
        (select count(*)::int from pg_namespace n, aclexplode(n.nspacl) x where x.grantee = r.oid) as schema_grants
      from pg_roles r where r.rolname = 'backup_reader'`),
    [{ login: false, bypassrls: true, no_password: true, table_grants: 0, schema_grants: 0 }]);
});

// pg_cron: the owner enables it only when the automatic check-out and Absent go live. PGlite has no pg_cron, so the second
// database gets a stand-in: a `cron.schedule(name, schedule, command)` that records the job (same name = replace, as
// pg_cron does) and a pg_extension row saying pg_cron is installed.
test('pg_cron: without it the schema applies and schedules nothing; with it, exactly the three jobs, still three after a re-run', { skip: SKIP }, async (t) => {
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const without = await PGlite.create();
  t.after(() => without.close());
  await without.exec(read('./supabase-shim.sql'));
  await without.exec(schema);
  await without.exec(schema);
  assert.deepEqual((await without.query(`select to_regnamespace('cron') as s`)).rows, [{ s: null }], 'nothing pg_cron-shaped was created');

  const pg = await PGlite.create();
  t.after(() => pg.close());
  await pg.exec(read('./supabase-shim.sql'));
  await pg.exec(`create schema cron;
    create table cron.job (jobname text primary key, schedule text not null, command text not null);
    create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as
      $$ insert into cron.job values (job_name, schedule, command)
         on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning 1::bigint $$;
    insert into pg_catalog.pg_extension (oid, extname, extowner, extnamespace, extrelocatable, extversion)
      values (999001, 'pg_cron', 10, 'cron'::regnamespace, false, '1.6');`);
  await pg.exec(schema);
  await pg.exec(schema);
  const jobs = (await pg.query(`select jobname, schedule, command from cron.job order by jobname`)).rows;
  assert.deepEqual(jobs, [
    { jobname: 'auto-absent', schedule: '40 18 * * *', command: 'select private.auto_absent()' },     // 00:10 India
    { jobname: 'auto-checkout', schedule: '0 13 * * *', command: 'select private.auto_checkout()' },  // 18:30 India (spec M)
    { jobname: 'night-close', schedule: '35 18 * * *', command: 'select private.night_close()' },    // 00:05 India (spec M)
  ]);
  for (const j of jobs) await pg.exec(j.command); // what pg_cron will run, as the owner
});
