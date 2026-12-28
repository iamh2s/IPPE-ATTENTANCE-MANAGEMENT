// Local database harness: runs the real supabase/schema.sql in PGlite (Postgres compiled to WASM), no Docker.
// Reusable by any test file (the security tests too):
//
//   import { world, rejectsWith, SKIP } from '../tests/db/harness.js';
//   test('...', { skip: SKIP }, async (t) => {
//     const w = await world(t);                                   // fresh DB + a standard cast of people
//     await rejectsWith(w.db.rpc(w.e1, 'save_day', {...}), 'forbidden');
//   });
//
// "Who" a call runs as is `'anon'` or a user object `{ sub, email, provider }` (authenticated). Every call is
// one transaction with `set local role` + `request.jwt.claims`, which is what PostgREST does per request.
import { PGlite } from '@electric-sql/pglite';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const SCHEMA_FILE = fileURLToPath(new URL('../../supabase/schema.sql', import.meta.url));
export const FIRST_HR_FILE = fileURLToPath(new URL('../../supabase/first_hr.sql', import.meta.url));
const SHIM_FILE = fileURLToPath(new URL('./supabase-shim.sql', import.meta.url));

/** Pass as `{ skip: SKIP }`: false when the schema exists, else the reason shown in the test report. */
export const SKIP = existsSync(SCHEMA_FILE) ? false : 'supabase/schema.sql does not exist yet (backend has not written it)';

// Build shim + schema once per process, then clone the data directory for every fresh database (about 0.25 s).
let template;
async function baseImage() {
  if (!template) {
    const pg = await PGlite.create();
    await pg.exec(readFileSync(SHIM_FILE, 'utf8'));
    if (existsSync(SCHEMA_FILE)) await pg.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    template = await pg.dumpDataDir('none');
    await pg.close();
  }
  return template;
}

const claimsFor = (who) =>
  who === 'anon'
    ? { role: 'anon' }
    : {
        aud: 'authenticated',
        role: 'authenticated',
        sub: who.sub,
        email: who.email,
        app_metadata: { provider: who.provider ?? 'google', providers: [who.provider ?? 'google'] },
      };

const named = (args) => Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(', ');

let counter = 0;

export async function createDb() {
  const pg = await PGlite.create({ loadDataDir: await baseImage() });
  const db = {
    pg,
    /** Superuser query (the SQL editor). Returns rows. */
    async sql(text, params = []) {
      return (await pg.query(text, params)).rows;
    },
    /** Superuser, many statements, no params. */
    async exec(text) {
      return pg.exec(text);
    },
    /** Run `fn(tx)` as `who` in one transaction. Throws roll the transaction back. tx.sql(text, params) returns rows. */
    async as(who, fn) {
      return pg.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claimsFor(who))]);
        await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
        return fn({ sql: async (text, params = []) => (await tx.query(text, params)).rows });
      });
    },
    /** One SQL statement as `who`. */
    query(who, text, params = []) {
      return db.as(who, (tx) => tx.sql(text, params));
    },
    /** PostgREST style RPC: named arguments, one jsonb/text value back. Objects, arrays and numbers sent to jsonb arguments
     *  are JSON encoded for you; a JS string is taken as raw JSON text (use JSON.stringify(s) for a JSON string value). */
    async rpc(who, name, args = {}) {
      const keys = Object.keys(args);
      const rows = await db.query(who, `select public.${name}(${named(args)}) as r`, keys.map((k) => args[k]));
      return rows[0].r;
    },
    /**
     * Add a Supabase Auth user and its login identity. Returns the "who" object for db.as / db.rpc.
     *   email         address of the identity (what Google verified)
     *   jwtEmail      the `email` claim in the JWT; defaults to `email`. Differs when testing claim spoofing.
     *   provider      'google' (default) or anything else, e.g. 'email'
     *   emailVerified identity_data.email_verified, true by default
     *   identity      false = create the auth user without any identity row
     */
    async addUser({ email, jwtEmail, provider = 'google', emailVerified = true, identity = true, sub } = {}) {
      const n = ++counter;
      email ??= `user${n}@example.com`;
      const rows = await db.sql(
        `insert into auth.users (id, email, raw_app_meta_data) values (coalesce($1::uuid, gen_random_uuid()), $2, $3) returning id`,
        [sub ?? null, email, { provider, providers: [provider] }],
      );
      const who = { sub: rows[0].id, email: jwtEmail ?? email, identityEmail: email, provider };
      if (identity) await db.addIdentity(who, { provider, email, emailVerified });
      return who;
    },
    /** Add one more login identity to an existing user (a user may have several). */
    async addIdentity(who, { provider = 'google', email, emailVerified = true, createdAt = null } = {}) {
      await db.sql(`insert into auth.identities (user_id, provider, identity_data, created_at) values ($1, $2, $3, coalesce($4::timestamptz, now()))`, [
        who.sub, provider, { email, email_verified: emailVerified, sub: who.sub }, createdAt,
      ]);
    },
    /** Insert a profile (as the SQL editor does). */
    async addProfile(p = {}) {
      const n = ++counter;
      const r = {
        email: `p${n}@example.com`,
        full_name: `Person ${n}`,
        emp_code: `E${n}`,
        department: null,
        role: 'employee',
        supervisor_id: null,
        wfh_eligible: false,
        active: true,
        user_id: null,
        ...p,
      };
      const rows = await db.sql(
        `insert into public.profiles (email, full_name, emp_code, department, role, supervisor_id, wfh_eligible, active, user_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
        [r.email, r.full_name, r.emp_code, r.department, r.role, r.supervisor_id, r.wfh_eligible, r.active, r.user_id],
      );
      return rows[0];
    },
    /** A signed-in, linked person: auth user + profile. Returns { ...who, id, profile }. */
    async addPerson(p = {}) {
      const email = p.email ?? `person${++counter}@example.com`;
      const who = await db.addUser({ email, provider: p.provider });
      const profile = await db.addProfile({ ...p, email, user_id: who.sub });
      return { ...who, id: profile.id, profile };
    },
    /** Insert a zone as the SQL editor does. `by` is the creator (a person from the cast). */
    async addZone({ by, name = 'Office', lat = 13.0827, lng = 80.2707, radius_m = 150, scope = 'everyone', active = true } = {}) {
      return (await db.sql(
        `insert into public.zones (name, lat, lng, radius_m, scope, active, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [name, lat, lng, radius_m, scope, active, by.id],
      ))[0];
    },
    /** The schema's own "today" (private.today(), Asia/Kolkata) as 'YYYY-MM-DD', so tests and schema cannot drift. */
    async today() {
      return (await db.sql(`select private.today()::text as d`))[0].d;
    },
    /** Today, or the day before when today is a Sunday: a supervisor cannot mark an off day (Sundays and holidays are HR's). */
    async workday() {
      const d = await db.today();
      return new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? addDays(d, -1) : d;
    },
    /**
     * Run fn with the database clock pinned to an instant (ISO string). PGlite reads Date.now(), so this moves
     * now() for every statement inside fn. Tests in one file run one after another, so the patch cannot leak.
     */
    async withClock(iso, fn) {
      const real = Date.now;
      Date.now = () => Date.parse(iso);
      try { return await fn(); } finally { Date.now = real; }
    },
    /** Insert an attendance row as the SQL editor does (no RPC rules, audit row has changed_by null). */
    async seedAttendance(emp, date, status, note = null) {
      await db.sql(`insert into public.attendance (employee_id, att_date, status, note) values ($1, $2, $3, $4)`, [emp.id, date, status, note]);
    },
    /** All attendance rows of one person, oldest first. */
    attendanceOf(emp) {
      return db.sql(`select att_date::text, status, note, marked_by from public.attendance where employee_id = $1 order by att_date`, [emp.id]);
    },
    /** Audit rows about one person (optionally one action), oldest first. */
    auditFor(emp, action = null) {
      return db.sql(
        `select id, changed_by, action, employee_id, att_date::text, old_value, new_value from public.attendance_audit
          where employee_id = $1 and ($2::text is null or action = $2) order by id`,
        [emp.id, action],
      );
    },
    /** Pretend the clock moved: age the rate-limit log. */
    async ageRateLog(interval = '2 minutes') {
      await db.sql(`update private.rate_log set called_at = called_at - $1::interval`, [interval]);
    },
    close: () => pg.close(),
  };
  return db;
}

/** A fresh database with a standard cast. Closes itself when test `t` ends. */
export async function world(t) {
  const db = await createDb();
  t?.after(() => db.close());
  const w = { db };
  w.hr = await db.addPerson({ role: 'hr', full_name: 'Hana HR', emp_code: 'HR1', email: 'hana.hr@example.com' });
  await db.sql('update public.profiles set is_owner = true where id = $1', [w.hr.id]);  // slice L: as on live, one owner (Hana)
  w.hr2 = await db.addPerson({ role: 'hr', full_name: 'Hari HR', emp_code: 'HR2', email: 'hari.hr@example.com' });
  w.sup = await db.addPerson({ role: 'supervisor', full_name: 'Sam Supervisor', emp_code: 'S1', email: 'sam.sup@example.com' });
  w.sup2 = await db.addPerson({ role: 'supervisor', full_name: 'Sia Supervisor', emp_code: 'S2', email: 'sia.sup@example.com' });
  w.e1 = await db.addPerson({ full_name: 'Eve One', emp_code: 'E1', email: 'eve.one@example.com', supervisor_id: w.sup.id });
  w.e2 = await db.addPerson({ full_name: 'Eli Two', emp_code: 'E2', email: 'eli.two@example.com', supervisor_id: w.sup.id });
  w.wfh = await db.addPerson({ full_name: 'Wes Wfh', emp_code: 'E3', email: 'wes.wfh@example.com', supervisor_id: w.sup.id, wfh_eligible: true });
  w.e4 = await db.addPerson({ full_name: 'Eva Four', emp_code: 'E4', email: 'eva.four@example.com', supervisor_id: w.sup2.id });
  w.free = await db.addPerson({ full_name: 'Finn Free', emp_code: 'E5', email: 'finn.free@example.com' }); // no supervisor
  w.off = await db.addPerson({ full_name: 'Olly Off', emp_code: 'E6', email: 'olly.off@example.com', supervisor_id: w.sup.id, active: false });
  w.unlinked = await db.addProfile({ full_name: 'Una Unlinked', emp_code: 'E7', email: 'una.unlinked@example.com' }); // never signed in
  w.stranger = await db.addUser({ email: 'stranger@example.com' }); // Google user, no profile
  return w;
}

// ---- assertions -------------------------------------------------------------------------------------------

/** The call must fail with `raise exception '<code>'` (what the frontend maps to text). */
export async function rejectsWith(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.message, code, `expected error "${code}", got "${e.message}" (sqlstate ${e.code})`);
    return true;
  });
}

/** The call must fail with "permission denied" or an RLS violation (sqlstate 42501). */
export async function denied(promise) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.code, '42501', `expected permission denied (42501), got ${e.code}: ${e.message}`);
    return true;
  });
}

/** One save_day row. `status` null means delete. */
/** Slice L: add names to the departments list (a profile's department must be on it). */
export const addDepartments = (db, ...names) =>
  db.sql(`insert into public.departments (name) select unnest($1::text[]) on conflict do nothing`, [names]);

export const row = (who, status, note = null) => ({ employee_id: who.id, status, note });

// ---- places ----------------------------------------------------------------------------------------------

/** A made-up office. Offsets below are exact on the haversine sphere (R = 6371008.8 m) the schema uses. */
export const HQ = { lat: 13.0827, lng: 80.2707 };
const R = 6371008.8;
const deg = (rad) => (rad * 180) / Math.PI;
/** The point m metres north of p. */
export const north = (p, m) => ({ lat: p.lat + deg(m / R), lng: p.lng });
/** The point m metres east of p (exact enough: the error at 2 km is far below a millimetre). */
export const east = (p, m) => ({ lat: p.lat, lng: p.lng + deg(m / (R * Math.cos((p.lat * Math.PI) / 180))) });

// ---- dates ------------------------------------------------------------------------------------------------

/** 'YYYY-MM-DD' plus n days, pure UTC arithmetic. */
export const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Most recent Sunday on or before `ymd`. */
export const sundayOnOrBefore = (ymd) => addDays(ymd, -new Date(`${ymd}T00:00:00Z`).getUTCDay());

/** Most recent Monday on or before `ymd`. */
export const mondayOnOrBefore = (ymd) => addDays(ymd, -((new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7));
