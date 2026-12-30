// Access control invariants of supabase/schema.sql (docs/CONTRACT.md sections 3, 5, 6).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row } from './harness.js';

const RPCS = [
  'ping', 'link_profile', 'get_attendance', 'get_comp_off', 'save_day', 'upsert_employee',
  'set_active', 'set_role', 'set_supervisor', 'upsert_status_code', 'get_audit',
  'check_in', 'check_out', 'get_checkins',  // spec M: no lunch RPCs
  'get_zones', 'upsert_zone', 'ping_location', 'my_zones',               // my_zones: spec Q2
  'request_correction', 'get_corrections', 'decide_correction',
  'get_holidays', 'upsert_holiday', 'delete_holiday',
  'request_leave', 'get_leave_requests', 'decide_leave', 'cancel_leave', // slice G (Backend)
  'get_work_rules', 'set_work_rules',                                 // slice K (Backend)
  'import_employees', 'export_all',                                   // slices H and N (Backend)
  'request_overtime', 'get_overtime', 'decide_overtime', 'cancel_overtime', 'request_od', 'get_od_requests', 'decide_od', 'cancel_od', // slice O (Backend)
  'get_leave_balance', 'adjust_leave',                                // slice P (Backend)
  'request_permission', 'get_permissions', 'decide_permission', 'cancel_permission', 'get_policies', 'save_policy', // slice P (Backend)
  'get_history',                                                      // slice Q (Backend)
  'get_holiday_work_requests', 'decide_holiday_work',                 // slice HW (Backend)
  'get_departments', 'save_department', 'set_owner',                    // slice L (Backend)
  'set_overtime_minutes',                                                // spec M (Backend)
  'get_job_health',                                                      // job health for HR (Backend)
  'backup_page', 'backup_done',                                          // Drive backup, anon with the key (Backend)
  'zone_delete_start', 'zone_delete_finish', 'mail_take',                // spec O: delete a zone with an emailed code (Backend)
];
const ANON_ONLY = ['backup_page', 'backup_done', 'mail_take']; // the Apps Script's calls, with the backup key: signed-in users cannot run them
const TABLES = ['profiles', 'status_codes', 'attendance', 'attendance_audit', 'checkins', 'zones', 'correction_requests', 'holidays'];

describe('privileges and structure', { skip: SKIP }, () => {
  test('row level security is enabled on every table in public and private', async (t) => {
    const { db } = await world(t);
    const off = await db.sql(`select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                              where n.nspname in ('public', 'private') and c.relkind = 'r' and not c.relrowsecurity`);
    assert.deepEqual(off, []);
  });

  test('anon and authenticated hold no INSERT, UPDATE, DELETE or TRUNCATE on any table', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select n.nspname || '.' || c.relname as t, r.role, p.priv
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join (values ('anon'), ('authenticated')) r(role)
      cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
      where n.nspname in ('public', 'private') and c.relkind in ('r', 'v', 'm', 'p')
        and has_table_privilege(r.role, c.oid, p.priv)`);
    assert.deepEqual(rows, []);
  });

  test('nobody but the owner can read private tables (rate limit log)', async (t) => {
    const w = await world(t);
    const priv = await w.db.sql(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                 where n.nspname = 'private' and c.relkind = 'r'`);
    assert.ok(priv.length > 0, 'expected at least the rate limit table in schema private');
    for (const { relname } of priv) {
      for (const who of ['anon', w.hr, w.e1]) await denied(w.db.query(who, `select * from private.${relname}`));
    }
  });

  test('anon can execute ping and the Apps Script\'s three calls (they need the backup key), nothing else; nothing is reachable through PUBLIC', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select n.nspname || '.' || p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname in ('public', 'private') and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'execute')
                               order by 1`);
    assert.deepEqual(rows, [{ f: 'public.backup_done' }, { f: 'public.backup_page' }, { f: 'public.mail_take' }, { f: 'public.ping' }]);
  });

  test('anon: ping works, every other RPC (but the Drive backup\'s two, which need the key) is permission denied, tables are unreadable', async (t) => {
    const w = await world(t);
    assert.equal(await w.db.rpc('anon', 'ping'), 'ok');
    const calls = {
      link_profile: {},
      get_attendance: { p_from: '2026-12-01', p_to: '2026-12-31' },
      get_comp_off: {},
      save_day: { p_date: '2026-12-14', p_rows: [row(w.e1, 'P')] },
      upsert_employee: { p: { email: 'x@example.com', full_name: 'X', emp_code: 'X1' } },
      set_active: { p_profile: w.e1.id, p_active: false },
      set_role: { p_profile: w.e1.id, p_role: 'hr' },
      set_supervisor: { p_employee: w.e1.id, p_supervisor: null },
      upsert_status_code: { p: { code: 'ZZ', label: 'Zed' } },
      get_audit: { p_from: '2026-12-01', p_to: '2026-12-31' },
      get_zones: {},
      my_zones: {},
      upsert_zone: { p: { name: 'X', lat: 1, lng: 1 } },
      ping_location: { p_lat: 1, p_lng: 1, p_accuracy: 1 },
      check_in: { p_lat: 1, p_lng: 1, p_accuracy: 1 },
      check_out: {},
      get_checkins: { p_from: '2026-12-01', p_to: '2026-12-31' },
      request_correction: { p: { att_date: '2026-12-14', field: 'check_in', time: '09:00', reason: 'x' } },
      get_corrections: {},
      decide_correction: { p_id: 1, p_approve: true },
      get_holidays: { p_from: '2026-12-01', p_to: '2026-12-31' },
      upsert_holiday: { p: { holiday_date: '2026-12-25', name: 'X' } },
      delete_holiday: { p_date: '2026-12-25' },
      zone_delete_start: { p_id: 1 },
      zone_delete_finish: { p_id: 1, p_code: '123456' },
    };
    for (const [name, args] of Object.entries(calls)) await denied(w.db.rpc('anon', name, args));
    for (const t of TABLES) await denied(w.db.query('anon', `select * from public.${t}`));
  });

  test('the public API surface is exactly the contract RPC list (no extra functions callable by authenticated)', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname = 'public' and p.prokind = 'f' and has_function_privilege('authenticated', p.oid, 'execute')
                               order by 1`);
    assert.deepEqual(rows.map((r) => r.proname), RPCS.filter((f) => !ANON_ONLY.includes(f)).sort());
  });

  test('helper functions that can write are not callable by clients (only read-only RLS helpers may be)', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select n.nspname || '.' || p.proname as f, p.provolatile from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname = 'private' and p.prokind = 'f' and p.provolatile = 'v'
                                 and has_function_privilege('authenticated', p.oid, 'execute')`);
    assert.deepEqual(rows, []);
  });

  test('every RPC except ping is SECURITY DEFINER with an empty search_path (ping is SECURITY INVOKER); so is every SECURITY DEFINER helper', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select n.nspname || '.' || p.proname as f, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname in ('public', 'private') and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype`);
    const rpc = rows.filter((r) => r.f.startsWith('public.'));
    assert.deepEqual(rpc.map((r) => r.f.slice(7)).sort(), [...RPCS].sort());
    // ping is the one exception: it reads nothing, so anon runs it as itself, never with the owner's privileges.
    for (const r of rpc.filter((r) => r.f !== 'public.ping')) assert.equal(r.prosecdef, true, `${r.f} must be SECURITY DEFINER`);
    const ping = rpc.find((r) => r.f === 'public.ping');
    assert.equal(ping.prosecdef, false, 'public.ping must be SECURITY INVOKER: anon runs no owner-privileged code');
    assert.ok((ping.proconfig ?? []).some((c) => /^search_path=("")?$/.test(c)), `public.ping must set search_path to empty, has ${JSON.stringify(ping.proconfig)}`);
    for (const r of rows.filter((r) => r.prosecdef)) {
      assert.ok((r.proconfig ?? []).some((c) => /^search_path=("")?$/.test(c)), `${r.f} must set search_path to empty, has ${JSON.stringify(r.proconfig)}`);
    }
  });

  test('clients cannot create objects in schema public', async (t) => {
    const { db } = await world(t);
    const [r] = await db.sql(`select has_schema_privilege('anon', 'public', 'CREATE') as a, has_schema_privilege('authenticated', 'public', 'CREATE') as b`);
    assert.deepEqual(r, { a: false, b: false });
  });
});

describe('direct table writes are refused for every role', { skip: SKIP }, () => {
  // Each statement must either raise permission denied or touch zero rows, and the table must stay identical.
  const snapshot = (db, table) => db.sql(`select count(*)::int as n, coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as h from public.${table} x`);
  const statements = (w) => ({
    profiles: {
      insert: [`insert into public.profiles (email, full_name, emp_code, role) values ('evil@example.com', 'Evil', 'EV1', 'hr') returning *`],
      update: [`update public.profiles set role = 'hr', active = true, wfh_eligible = true returning *`],
      delete: [`delete from public.profiles returning *`],
    },
    status_codes: {
      insert: [`insert into public.status_codes (code, label, present_value) values ('ZZ', 'Zed', 1) returning *`],
      update: [`update public.status_codes set present_value = 1, is_comp_off = true returning *`],
      delete: [`delete from public.status_codes returning *`],
    },
    attendance: {
      insert: [`insert into public.attendance (employee_id, att_date, status) values ($1, '2026-12-01', 'P') returning *`, [w.e1.id]],
      update: [`update public.attendance set status = 'P' returning *`],
      delete: [`delete from public.attendance returning *`],
    },
    attendance_audit: {
      insert: [`insert into public.attendance_audit (action) values ('update') returning *`],
      update: [`update public.attendance_audit set action = 'link', new_value = 'tampered' returning *`],
      delete: [`delete from public.attendance_audit returning *`],
    },
    zones: {
      insert: [`insert into public.zones (name, lat, lng, scope, created_by) values ('Evil', 1, 1, 'everyone', $1) returning *`, [w.hr.id]],
      update: [`update public.zones set radius_m = 2000, active = false returning *`],
      delete: [`delete from public.zones returning *`],
    },
    correction_requests: {
      insert: [`insert into public.correction_requests (employee_id, att_date, field, new_time, reason) values ($1, '2026-12-01', 'check_in', now(), 'Evil') returning *`, [w.e1.id]],
      update: [`update public.correction_requests set status = 'approved', decided_by = employee_id, decided_at = now() returning *`],
      delete: [`delete from public.correction_requests returning *`],
    },
    holidays: {
      insert: [`insert into public.holidays (holiday_date, name) values ('2026-12-30', 'Evil') returning *`],
      update: [`update public.holidays set name = 'Evil' returning *`],
      delete: [`delete from public.holidays returning *`],
    },
    checkins: {
      insert: [`insert into public.checkins (employee_id, att_date) values ($1, '2026-12-01') returning *`, [w.e1.id]],
      update: [`update public.checkins set check_out = now() returning *`],
      delete: [`delete from public.checkins returning *`],
    },
  });

  for (const table of TABLES) {
    for (const verb of ['insert', 'update', 'delete']) {
      test(`${verb} on ${table} as anon, employee, supervisor and HR changes nothing`, async (t) => {
        const w = await world(t);
        await w.db.seedAttendance(w.e1, '2026-12-02', 'A'); // gives attendance and audit something to attack
        await w.db.addZone({ by: w.hr }).catch(() => {}); // and a zone, once the table exists
        await w.db.sql(`insert into public.correction_requests (employee_id, att_date, field, new_time, reason) values ($1, '2026-12-01', 'check_in', now(), 'x')`, [w.e1.id]).catch(() => {}); // and a request
        await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in) values ($1, '2026-12-02', '2026-12-02T04:00:00Z')`, [w.e1.id]); // and a check-in row, so update and delete have a target
        await w.db.sql(`insert into public.holidays (holiday_date, name) values ('2026-12-25', 'x')`).catch(() => {}); // and a holiday
        const [sql, params = []] = statements(w)[table][verb];
        const before = (await snapshot(w.db, table))[0];
        for (const who of ['anon', w.e1, w.sup, w.hr]) {
          let affected = 0;
          try {
            affected = (await w.db.query(who, sql, params)).length;
          } catch (e) {
            assert.equal(e.code, '42501', `unexpected error ${e.code}: ${e.message}`);
          }
          assert.equal(affected, 0, `${verb} on ${table} touched rows`);
        }
        assert.deepEqual((await snapshot(w.db, table))[0], before);
      });
    }
  }

  test('TRUNCATE is refused for every table', async (t) => {
    const w = await world(t);
    for (const table of TABLES) for (const who of ['anon', w.hr]) await denied(w.db.query(who, `truncate public.${table}`));
  });

  test('privilege escalation: an employee cannot make themselves HR, directly or through set_role', async (t) => {
    const w = await world(t);
    await assert.rejects(w.db.query(w.e1, `update public.profiles set role = 'hr' where id = $1 returning id`, [w.e1.id]), { code: '42501' });
    await rejectsWith(w.db.rpc(w.e1, 'set_role', { p_profile: w.e1.id, p_role: 'hr' }), 'forbidden');
    await rejectsWith(w.db.rpc(w.sup, 'set_role', { p_profile: w.sup.id, p_role: 'hr' }), 'forbidden');
    assert.equal((await w.db.sql(`select role from public.profiles where id = $1`, [w.e1.id]))[0].role, 'employee');
  });
});

describe('what each role can read directly', { skip: SKIP }, () => {
  const names = async (db, who) => (await db.query(who, `select full_name from public.profiles order by full_name`)).map((r) => r.full_name);

  test('employee sees only their own profile', async (t) => {
    const w = await world(t);
    assert.deepEqual(await names(w.db, w.e1), ['Eve One']);
    assert.deepEqual(await names(w.db, w.free), ['Finn Free']);
  });

  test('supervisor sees self and own team, including a deactivated team member, nobody else', async (t) => {
    const w = await world(t);
    assert.deepEqual(await names(w.db, w.sup), ['Eli Two', 'Eve One', 'Olly Off', 'Sam Supervisor', 'Wes Wfh']);
    assert.deepEqual(await names(w.db, w.sup2), ['Eva Four', 'Sia Supervisor']);
  });

  test('HR sees every profile, including unlinked ones', async (t) => {
    const w = await world(t);
    const all = (await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n;
    assert.equal((await names(w.db, w.hr)).length, all);
    assert.ok((await names(w.db, w.hr)).includes('Una Unlinked'));
  });

  test('a deactivated user and a Google user without a profile see nothing', async (t) => {
    const w = await world(t);
    assert.deepEqual(await names(w.db, w.off), []);
    assert.deepEqual(await names(w.db, w.stranger), []);
  });

  test('a supervisor whose role is changed to employee no longer sees the team (the links stay)', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
    assert.deepEqual(await names(w.db, w.sup), ['Sam Supervisor']);
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'supervisor' });
    assert.equal((await names(w.db, w.sup)).length, 5);
  });

  test('status_codes: any active linked user reads them; inactive, unlinked and anon cannot', async (t) => {
    const w = await world(t);
    const total = (await w.db.sql(`select count(*)::int as n from public.status_codes`))[0].n;
    assert.equal(total, 12); // the 11 first codes and EL (slice P, docs/orders/2026-12-17.md)
    for (const who of [w.e1, w.sup, w.hr]) assert.equal((await w.db.query(who, `select code from public.status_codes`)).length, total);
    for (const who of [w.off, w.stranger]) assert.equal((await w.db.query(who, `select code from public.status_codes`)).length, 0);
    await denied(w.db.query('anon', `select code from public.status_codes`));
  });

  test('attendance, attendance_audit and checkins cannot be read directly, even by HR (RPCs only)', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-02', 'P');
    for (const table of ['attendance', 'attendance_audit', 'checkins']) {
      for (const who of [w.e1, w.sup, w.hr]) await denied(w.db.query(who, `select * from public.${table}`));
    }
  });
});

describe('the first-owner function (slice L)', { skip: SKIP }, () => {
  test('no other function calls private.make_first_owner, and anon and authenticated cannot execute it', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql(`select n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.proname <> 'make_first_owner' and p.prosrc ilike '%make_first_owner%'`), []);
    for (const role of ['anon', 'authenticated', 'public']) {
      const [r] = await w.db.sql(`select has_function_privilege($1, 'private.make_first_owner(text)', 'execute') as ok`, [role]);
      assert.equal(r.ok, false, role);
    }
  });
});
