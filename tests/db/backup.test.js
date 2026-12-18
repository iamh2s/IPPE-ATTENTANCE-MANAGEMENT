// Nightly backup: role backup_reader, scripts/backup/export.mjs and restore.mjs (docs/CONTRACT.md section 13).
// Both scripts run the statements in scripts/backup/lib.mjs through a transport: postgres.js streams in production,
// PGlite here. The only difference is where COPY data goes: STDOUT/STDIN there, PGlite's /dev/blob (files in a Map) here.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync, existsSync, symlinkSync, unlinkSync } from 'node:fs';
import { Duplex } from 'node:stream';
import postgres from 'postgres';
import { generateKeyPairSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { world, createDb, denied, SKIP, row } from './harness.js';
import { runExport, runRestore, connect, connectUrl, restoreFile, summarize, pgTransport, restoreFailLine, exportFailLine } from '../../scripts/backup/lib.mjs';
import { makeKeyPair, loadPrivateKey, seal, pack, unpack, writeBackup, versionText, opensKey, checkKeyFile } from '../../scripts/backup/seal.mjs';

const EXPORT_SCRIPT = fileURLToPath(new URL('../../scripts/backup/export.mjs', import.meta.url));
const KEYGEN_SCRIPT = fileURLToPath(new URL('../../scripts/backup/keygen.mjs', import.meta.url));
const TABLES = { profiles: 'id', status_codes: 'code', attendance: 'id', zones: 'id', checkins: 'id', correction_requests: 'id',
  holidays: 'id', work_rules: 'effective_from', leave_requests: 'id', overtime_requests: 'id', od_requests: 'id', leave_adjustments: 'id', permission_requests: 'id', policies: 'key', holiday_work_requests: 'id', departments: 'id', attendance_audit: 'id' };
const BACKUP_FILES = ['attendance.csv', 'attendance_audit.csv', 'checkins.csv', 'correction_requests.csv', 'departments.csv', 'holiday_work_requests.csv', 'holidays.csv',
  'leave_adjustments.csv', 'leave_requests.csv', 'manifest.csv', 'od_requests.csv', 'overtime_requests.csv', 'permission_requests.csv', 'policies.csv', 'profiles.csv', 'status_codes.csv', 'work_rules.csv', 'zones.csv'];

/** The PGlite transport: the same statements, with COPY's STDOUT/STDIN swapped for /dev/blob and a Map as the folder. */
function pglite(db, files) {
  return {
    exec: async (q) => (await db.pg.exec(q)).at(-1)?.rows ?? [],
    text: (file) => files.get(file),
    async copyOut(q, file) {
      assert.match(q, /\bto stdout\b/i);
      files.set(file, await (await db.pg.query(q.replace(/\bto stdout\b/i, `to '/dev/blob'`))).blob.text());
    },
    async copyIn(q, file) {
      assert.match(q, /\bfrom stdin\b/i);
      if (!files.has(file)) throw new Error(`${file}: no such file`);
      await db.pg.query(q.replace(/\bfrom stdin\b/i, `from '/dev/blob'`), [], { blob: new Blob([files.get(file)]) });
    },
  };
}

/** export.mjs's statements as backup_reader, the way the nightly job signs in. Returns the files it wrote. */
async function exportAs(db, role = 'backup_reader') {
  const files = new Map();
  await allowBlob(db, role);
  await db.exec(`set role ${role}`);
  try { await runExport(pglite(db, files)); } finally { await db.exec('reset role'); }
  return files;
}

const restore = (db, files, opts) => runRestore(pglite(db, files), opts);

/** Production's COPY ... TO STDOUT needs no file rights; PGlite's /dev/blob stand-in is a server-side COPY TO,
 *  so the test lends the role pg_write_server_files. It grants no table rights, so it hides no missing grant. */
const allowBlob = (db, role) => db.exec(`grant pg_write_server_files to ${role}`);

/** A local port nothing listens on. */
async function closedPort() {
  const srv = createServer().listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  const { port } = srv.address();
  await new Promise((ok) => srv.close(ok));
  return port;
}

/** Every row of the four backed-up tables, as JSON, in key order. */
async function snapshot(db) {
  const out = {};
  for (const [t, key] of Object.entries(TABLES)) {
    out[t] = (await db.sql(`select to_jsonb(x) as r from public.${t} x order by ${key}`)).map((r) => r.r);
  }
  return out;
}

/** One statement as backup_reader, in its own transaction. */
const asReader = (db, text) => db.pg.transaction(async (tx) => {
  await tx.exec('set local role backup_reader');
  return (await tx.query(text)).rows;
});

/** A world with something in every table: RPC writes, raw notes that stress CSV, a code change, and a report
 *  whose id sorts before its supervisor's, so a restore must cope with the self-reference in any order. */
async function busyWorld(t) {
  const w = await world(t);
  const today = await w.db.today();
  await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P'), row(w.e2, 'A', 'sick, "flu"')] });
  await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'TRN', label: 'Training – off site', present_value: 1 } });
  await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e4.id, p_supervisor: w.sup.id });
  await w.db.seedAttendance(w.e4, '2026-11-02', 'TRN', 'line one\nline two, "quoted" ₹ é');
  await w.db.seedAttendance(w.wfh, '2026-11-02', 'WFH', '');
  // A department added, given to someone, renamed and turned off: restore loads the list before the profiles that name it.
  const [yard] = await w.db.sql(`insert into public.departments (name) values ('Yard') returning id`);
  await w.db.sql(`update public.profiles set department = 'Yard' where id = $1`, [w.e2.id]);
  await w.db.sql(`update public.departments set name = 'Stores, "B"', active = false where id = $1`, [yard.id]);
  await w.db.sql(`insert into public.profiles (id, email, full_name, emp_code, role)
                  values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'zed.sup@example.com', 'Zed Sup', 'S9', 'supervisor')`);
  await w.db.sql(`insert into public.profiles (id, email, full_name, emp_code, supervisor_id)
                  values ('00000000-0000-4000-8000-000000000001', 'abe.first@example.com', 'Abe First', 'E9', 'ffffffff-ffff-4fff-8fff-ffffffffffff')`);
  // Two zones, then a full day checked in from one and a day still open; ids come from the identities, so the restore
  // must keep them, load zones before the check-ins that point at them, and move both sequences on.
  const [office] = await w.db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by)
                  values ('Head office', 12.9716, 77.5946, 150, 'everyone', $1) returning id`, [w.hr.id]);
  await w.db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, active, created_by)
                  values ('Site B, gate 2', -33.8688, 151.2093, 400, 'team', false, $1)`, [w.sup.id]);
  await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out, in_zone_id, last_inside_at)
                  values ($1, '2026-11-02', '2026-11-02 03:31:00+00', '2026-11-02 07:30:00+00', '2026-11-02 08:01:00+00', '2026-11-02 12:45:10+00', $3, '2026-11-02 12:40:00+00'),
                         ($2, '2026-11-03', '2026-11-03 04:02:00+00', null, null, null, null, null)`, [w.e1.id, w.e2.id, office.id]);
  // One request still pending, one the supervisor approved: both point at profiles, so they load after them.
  await w.db.sql(`insert into public.correction_requests (employee_id, att_date, field, new_time, reason, status, decided_by, decided_at, created_at)
                  values ($1, '2026-11-03', 'check_out', '2026-11-03 12:30:00+00', 'Forgot to check out, left at 6 "sharp"', 'pending', null, null, '2026-11-04 03:00:00+00'),
                         ($2, '2026-11-02', 'lunch_end', '2026-11-02 08:00:00+00', 'Phone died,
back by 1:30', 'approved', $3, '2026-11-02 10:15:00+00', '2026-11-02 09:00:00+00')`,
                 [w.e2.id, w.e1.id, w.sup.id]);
  // Slices F, G, I and L: all point at profiles (leave_requests also at status_codes), so they load after them.
  await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-11-14', 'Children''s Day, "half"', $1)`, [w.hr.id]);
  await w.db.sql(`insert into public.leave_requests (employee_id, from_date, to_date, code, reason, status, decided_by, decided_at)
                  values ($1, '2026-11-20', '2026-11-21', 'CL', 'Sister''s wedding, "Chennai"', 'pending', null, null),
                         ($2, '2026-11-05', '2026-11-05', 'HL', 'Doctor, ₹ é', 'cancelled', $2, '2026-11-04 05:00:00+00')`, [w.e1.id, w.e2.id]);
  // Slice O: overtime and OD requests, with quotes, commas and non-ASCII in the free text.
  await w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, status, decided_by, decided_at)
                  values ($1, '2026-11-03', 1080, 1290, 'Slab "pour", ₹ 0', 'approved', $2, '2026-11-04 05:00:00+00'),
                         ($1, '2026-11-04', 1080, 1140, 'Pending, é', 'pending', null, null)`, [w.e1.id, w.sup.id]);
  await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by)
                  values ($1, '2026-11-06', 'Site B, "Hosur"', 'Client''s visit', 'pending', $2)`, [w.e2.id, w.sup.id]);
  await w.db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by)
                  values ($1, 2026, 'CL', -0.5, 'Joined on the 4th, "half" ₹', $2)`, [w.e1.id, w.hr.id]);
  await w.db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
                  values ($1, '2026-11-09', 600, 690, 'Bank, "KYC" é', 'approved', $2, '2026-11-08 06:00:00+00')`, [w.e2.id, w.hr.id]);
  await w.db.sql(`insert into public.holiday_work_requests (employee_id, att_date, status, reason, decided_by, decided_at)
                  values ($1, '2026-11-08', 'rejected', 'Not asked, "site" é', $2, '2026-11-09 06:00:00+00')`, [w.e2.id, w.hr.id]);
  await w.db.sql(`update public.policies set body = $1, updated_by = $2 where key = 'leave'`, ['Leave year:\n"CL 12", SL 9, ₹ none', w.hr.id]);
  await w.db.sql(`insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min, updated_by)
                  values ('2026-12-01', 570, 10, 480, 45, $1)`, [w.hr.id]);
  return w;
}

describe('role backup_reader', { skip: SKIP }, () => {
  test('exists after schema.sql as NOLOGIN, BYPASSRLS, no other attribute, member of no role', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    const [r] = await db.sql(`select rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
      (select count(*)::int from pg_auth_members m where m.member = r.oid) as member_of from pg_roles r where rolname = 'backup_reader'`);
    assert.deepEqual(r, { rolcanlogin: false, rolbypassrls: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, member_of: 0 });
  });

  test('a re-run of schema.sql keeps the owner\'s LOGIN and password', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    await db.exec(`alter role backup_reader login password 'set-by-owner'`);
    await db.exec(readFileSync(fileURLToPath(new URL('../../supabase/schema.sql', import.meta.url)), 'utf8'));
    const [r] = await db.sql(`select rolcanlogin, rolpassword is not null as has_password from pg_authid where rolname = 'backup_reader'`);
    assert.deepEqual(r, { rolcanlogin: true, has_password: true });
  });

  test('reads every row of the four tables, RLS notwithstanding', async (t) => {
    const w = await busyWorld(t);
    for (const table of Object.keys(TABLES)) {
      const [all] = await w.db.sql(`select count(*)::int as n from public.${table}`);
      const [seen] = await asReader(w.db, `select count(*)::int as n from public.${table}`);
      assert.ok(all.n > 0, `${table} has rows to read`);
      assert.equal(seen.n, all.n, `backup_reader sees every row of ${table}`);
    }
  });

  test('holds SELECT on exactly the four tables and no other table, view or sequence right anywhere', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    const rows = await db.sql(`select c.oid::regclass::text as rel,
        array(select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
               where has_table_privilege('backup_reader', c.oid, p)) as table_privs
      from pg_class c where c.relkind in ('r','p','v','m','f','S') and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
        and (has_any_column_privilege('backup_reader', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
             or (c.relkind <> 'S' and has_table_privilege('backup_reader', c.oid, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN'))
             or (c.relkind = 'S' and has_sequence_privilege('backup_reader', c.oid, 'USAGE,SELECT,UPDATE')))
      order by 1`);
    assert.deepEqual(rows.map((r) => [r.rel, r.table_privs]), [
      ['attendance', ['SELECT']], ['attendance_audit', ['SELECT']], ['checkins', ['SELECT']], ['correction_requests', ['SELECT']],
      ['departments', ['SELECT']], ['holiday_work_requests', ['SELECT']], ['holidays', ['SELECT']], ['leave_adjustments', ['SELECT']], ['leave_requests', ['SELECT']], ['od_requests', ['SELECT']], ['overtime_requests', ['SELECT']], ['permission_requests', ['SELECT']], ['policies', ['SELECT']], ['profiles', ['SELECT']], ['status_codes', ['SELECT']], ['work_rules', ['SELECT']], ['zones', ['SELECT']],
    ]);
  });

  test('cannot write the four tables or use their sequences', async (t) => {
    const w = await busyWorld(t);
    await denied(asReader(w.db, `insert into public.status_codes (code, label) values ('ZZ', 'x')`));
    await denied(asReader(w.db, `update public.profiles set full_name = 'x'`));
    await denied(asReader(w.db, `delete from public.attendance`));
    await denied(asReader(w.db, `truncate public.attendance_audit`));
    await denied(asReader(w.db, `select nextval(pg_get_serial_sequence('public.attendance', 'id'))`));
    await denied(asReader(w.db, `create table public.x (i int)`));
  });

  test('cannot execute any function in public or private, ping included', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    const fns = await db.sql(`select n.nspname, p.proname, array(select format_type(a, null) from unnest(p.proargtypes) a) as types
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') and p.prorettype <> 'trigger'::regtype`);
    assert.ok(fns.length > 20);
    for (const f of fns) {
      await denied(asReader(db, `select ${f.nspname}.${f.proname}(${f.types.map((ty) => `null::${ty}`).join(', ')})`));
    }
  });

  test('cannot read schema private or auth', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    await denied(asReader(db, `select count(*) from private.rate_log`));
    await denied(asReader(db, `select count(*) from auth.users`));
    await denied(asReader(db, `select count(*) from auth.identities`));
  });
});

describe('export.mjs and restore.mjs', { skip: SKIP }, () => {
  test('export writes the four tables and a manifest, with header rows, from one snapshot', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    assert.deepEqual([...files.keys()].sort(), BACKUP_FILES);
    const manifest = files.get('manifest.csv').trim().split('\n');
    assert.equal(manifest[0], 'table,row_count');
    for (const [table] of Object.entries(TABLES)) {
      const [{ n }] = await w.db.sql(`select count(*)::int as n from public.${table}`);
      assert.ok(manifest.includes(`${table},${n}`), `manifest has ${table},${n}: ${manifest}`);
      assert.match(files.get(`${table}.csv`), /^[a-z_]+(,[a-z_]+)+\n/, `${table}.csv starts with a header row`);
    }
  });

  test('export fails loudly, writing nothing, if its role is subject to RLS (an empty backup would look fine)', async (t) => {
    const w = await busyWorld(t);
    await w.db.exec(`create role rls_bound nologin; grant usage on schema public to rls_bound;
                     grant select on public.profiles, public.status_codes, public.attendance, public.attendance_audit, public.checkins, public.zones, public.correction_requests,
                     public.holidays, public.work_rules, public.leave_requests, public.overtime_requests, public.od_requests, public.leave_adjustments, public.permission_requests, public.policies, public.holiday_work_requests to rls_bound`);
    const files = new Map();
    await allowBlob(w.db, 'rls_bound');
    await w.db.exec('set role rls_bound');
    await assert.rejects(runExport(pglite(w.db, files)), (e) => /row level security/.test(e.message) && e.step === 'rls check');
    await w.db.exec('reset role');
    assert.equal(files.size, 0);
  });

  test('export then restore into a fresh database gives identical rows, user_id null, and no new audit rows', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    await restore(target, files);

    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));
    assert.deepEqual(await snapshot(target), want);
    const [trig] = await target.sql(`select tgenabled from pg_trigger where tgname = 'audit_changes'`);
    assert.equal(trig.tgenabled, 'O', 'the audit trigger is back on');
  });

  test('after a restore, new writes get fresh ids and people re-link on their next Google sign-in', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    await restore(target, files);

    for (const table of ['attendance', 'zones', 'checkins', 'correction_requests', 'holidays', 'leave_requests', 'overtime_requests', 'od_requests', 'leave_adjustments', 'permission_requests', 'holiday_work_requests', 'attendance_audit']) {
      const [r] = await target.sql(`select nextval(pg_get_serial_sequence('public.${table}', 'id')) > (select max(id) from public.${table}) as fresh`);
      assert.equal(r.fresh, true, `${table} ids continue after the restored ones`);
    }
    const hana = await target.addUser({ email: 'hana.hr@example.com' });
    assert.equal((await target.rpc(hana, 'link_profile')).id, w.hr.id);
    const today = await target.today();
    assert.equal((await target.rpc(hana, 'save_day', { p_date: today, p_rows: [row(w.free, 'P')] })).saved, 1);
  });

  test('restore refuses a database that already has people or attendance, and changes nothing', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    await w.db.seedAttendance(w.free, '2026-11-03', 'P');
    const before = await snapshot(w.db);
    await assert.rejects(restore(w.db, files), /already has data; re-run with --force/);
    assert.deepEqual(await snapshot(w.db), before);

    const firstHrOnly = await createDb();
    t.after(() => firstHrOnly.close());
    await firstHrOnly.addProfile({ role: 'hr', email: 'hr.person@example.com' });
    await assert.rejects(restore(firstHrOnly, files), /already has data/);
  });

  test('restore --force replaces the existing rows with the backup, still writing no audit rows', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));
    await w.db.seedAttendance(w.free, '2026-11-03', 'P');
    await w.db.addProfile({ email: 'late.joiner@example.com' });
    await restore(w.db, files, { force: true });
    assert.deepEqual(await snapshot(w.db), want);
  });

  test('restore fails and changes nothing when a file does not match manifest.csv', async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    const empty = await snapshot(target);
    const truncated = new Map(files);
    truncated.set('attendance.csv', files.get('attendance.csv').trimEnd().split('\n').slice(0, -1).join('\n') + '\n');
    await assert.rejects(restore(target, truncated), /manifest/);
    assert.deepEqual(await snapshot(target), empty);
    const [trig] = await target.sql(`select tgenabled from pg_trigger where tgname = 'audit_changes'`);
    assert.equal(trig.tgenabled, 'O');
  });
});

describe('the encrypted backup file (seal.mjs)', () => {
  const PASS = 'correct horse battery staple';
  let keys, key;
  const files = () => new Map([
    ['profiles.csv', 'id,email\n1,a@example.com\n'], ['status_codes.csv', 'code\nP\n'], ['attendance.csv', 'id\n'],
    ['attendance_audit.csv', 'id\n'], ['manifest.csv', 'table,row_count\nprofiles,1\n'], ['VERSION.txt', 'format ippe-backup-1\n'],
  ]);
  const CLEAN = /^(not an ippe backup file|unsupported backup version \d+|the backup file does not match this key, or is damaged|the backup file is damaged or was changed)$/;
  test.before(() => { keys = makeKeyPair(PASS); key = loadPrivateKey(keys.privateKey, PASS); });

  test('pack then unpack gives back every file, byte for byte', () => {
    assert.deepEqual(unpack(pack(files(), keys.publicKey), key), files());
  });

  test('the private key is stored encrypted, and a wrong passphrase fails with a plain message', () => {
    assert.match(keys.privateKey, /^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
    assert.throws(() => loadPrivateKey(keys.privateKey, 'wrong passphrase'), { message: 'cannot open the private key: wrong passphrase, or not a key file' });
  });

  test('another key pair cannot open the file', () => {
    const other = makeKeyPair('another long passphrase');
    assert.throws(() => unpack(pack(files(), keys.publicKey), loadPrivateKey(other.privateKey, 'another long passphrase')), (e) => CLEAN.test(e.message));
  });

  test('flipping any one byte, or cutting the end off, makes the file fail with a plain message', () => {
    const good = pack(files(), keys.publicKey);
    for (let i = 0; i < good.length; i++) {
      const bad = Buffer.from(good);
      bad[i] ^= 0x01;
      assert.throws(() => unpack(bad, key), (e) => CLEAN.test(e.message), `byte ${i} of ${good.length}`);
    }
    assert.throws(() => unpack(good.subarray(0, good.length - 1), key), (e) => CLEAN.test(e.message));
    assert.throws(() => unpack(Buffer.from('not a backup'), key), { message: 'not an ippe backup file' });
  });

  test('a newer file version and a different bundle format are refused', () => {
    const v2 = Buffer.from(pack(files(), keys.publicKey));
    v2[8] = 2;
    assert.throws(() => unpack(v2, key), { message: 'unsupported backup version 2' });
    const bundle = (b) => seal(gzipSync(JSON.stringify(b)), keys.publicKey);
    assert.throws(() => unpack(bundle({ format: 'ippe-backup-2', files: Object.fromEntries(files()) }), key), { message: 'not an ippe-backup-1 bundle' });
    assert.throws(() => unpack(seal(Buffer.from('plain, not gzip'), keys.publicKey), key), { message: 'not an ippe-backup-1 bundle' });
    const noAudit = Object.fromEntries(files()); delete noAudit['attendance_audit.csv'];
    assert.throws(() => unpack(bundle({ format: 'ippe-backup-1', files: noAudit }), key), { message: 'the backup has no attendance_audit.csv' });
  });

  test('a public key smaller than RSA-4096 is refused', () => {
    const small = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
    assert.throws(() => pack(files(), small), { message: 'the public key must be RSA with at least 4096 bits' });
  });

  test('export, pack, unpack, restore into a fresh database gives identical rows and no new audit rows', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    const exported = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    await restore(target, unpack(pack(exported, keys.publicKey), key));
    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));
    assert.deepEqual(await snapshot(target), want);
  });

  test('writeBackup writes exactly one file, named by the UTC date, with none of the data readable, and never overwrites', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    const exported = await exportAs(w.db);
    const dir = mkdtempSync(join(tmpdir(), 'backup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const now = new Date('2026-12-15T23:30:00Z'); // already the 16th in India: the name uses UTC
    assert.equal(writeBackup(dir, exported, keys.publicKey, now), 'ippe-attendance-2026-12-15.bin');
    assert.deepEqual(readdirSync(dir), ['ippe-attendance-2026-12-15.bin']);
    const bytes = readFileSync(join(dir, 'ippe-attendance-2026-12-15.bin'));
    // Only strings of 8+ bytes: a shorter one turns up in random ciphertext by chance ("id" did in ~3% of runs at 2 KB).
    const header = exported.get('profiles.csv').split('\n')[0];
    const plain = ['table,row_count', 'hana.hr@example.com', 'zed.sup@example.com', 'Training', 'line one', header,
      ...header.split(',').filter((field) => field.length >= 8)];
    for (const s of plain) assert.ok(!bytes.includes(Buffer.from(s)), `"${s}" is readable in the file`);
    assert.deepEqual(unpack(bytes, key), exported, 'the file is the sealed backup, not plain or merely gzipped data');
    assert.throws(() => writeBackup(dir, exported, keys.publicKey, now), { code: 'EEXIST' });
    assert.ok(readFileSync(join(dir, 'ippe-attendance-2026-12-15.bin')).equals(bytes), 'the first file is untouched');
  });
});

/** Runs a node script; resolves with its exit code and output. */
const runNode = (args, opts) => new Promise((done) => {
  execFile(process.execPath, args, { timeout: 60_000, ...opts }, (err, stdout, stderr) => done({ code: err ? err.code : 0, stdout, stderr }));
});

describe('export.mjs as the nightly job runs it', () => {
  test('connects with TLS required whatever the URL says, over one connection so begin and commit hold', async () => {
    for (const sql of [connectUrl('postgresql://u:p@h.invalid:5432/postgres?sslmode=disable'), connect('not-used')]) {
      try { assert.equal(sql.options.ssl, 'require'); assert.equal(sql.options.max, 1); } finally { await sql.end(); }
    }
  });

  test('a refused connection exits 1 with one line on stderr naming the step, and no host, port, user or password', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const keyDir = mkdtempSync(join(tmpdir(), 'backup-key-'));
    t.after(() => rmSync(keyDir, { recursive: true, force: true }));
    writeFileSync(join(keyDir, 'public.pem'), makeKeyPair('a long test passphrase').publicKey);
    const port = String(await closedPort());
    const secrets = ['127.0.0.1', port, 'backup_reader.refqwertyuiop', 'refqwertyuiop', 'Fake-Pw-7q3x', 'localhost'];
    const url = `postgresql://backup_reader.refqwertyuiop:Fake-Pw-7q3x@127.0.0.1:${port}/postgres`;
    const { code, stdout, stderr } = await runNode([EXPORT_SCRIPT, '--public-key', join(keyDir, 'public.pem')],
      { cwd: dir, env: { ...process.env, BACKUP_DB_URL: url } });
    assert.equal(code, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^export failed at connect \([A-Z0-9_]+\)\r?\n$/);
    for (const s of secrets) assert.ok(!stderr.includes(s), `stderr leaks ${s}`);
    assert.deepEqual(readdirSync(dir), [], 'no files written');
  });

  test('the public key comes from the script\'s folder, never the cwd, and is checked before any connection', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'backup-public-key.pem'), 'not a key'); // would fail differently if it were read
    let connections = 0;
    const srv = createServer((s) => { connections++; s.destroy(); }).listen(0, '127.0.0.1');
    await new Promise((ok) => srv.once('listening', ok));
    t.after(() => srv.close());
    const url = `postgresql://u:p@127.0.0.1:${srv.address().port}/postgres`;
    const repoKey = fileURLToPath(new URL('../../scripts/backup/backup-public-key.pem', import.meta.url));
    if (!existsSync(repoKey)) {
      const { code, stderr } = await runNode([EXPORT_SCRIPT], { cwd: dir, env: { ...process.env, BACKUP_DB_URL: url } });
      assert.deepEqual({ code, stderr: stderr.trim() }, { code: 1, stderr: 'export failed at public key (ENOENT)' });
      assert.equal(connections, 0, 'no connection before the key is loaded');
    }
    const missing = join(dir, 'no-such-key.pem');
    const { code, stderr } = await runNode([EXPORT_SCRIPT, '--public-key', missing], { cwd: dir, env: { ...process.env, BACKUP_DB_URL: url } });
    assert.deepEqual({ code, stderr: stderr.trim() }, { code: 1, stderr: 'export failed at public key (ENOENT)' });
    assert.equal(connections, 0, 'no connection before the key is loaded');
    assert.deepEqual(readdirSync(dir), ['backup-public-key.pem']);
  });

  test('without BACKUP_DB_URL it exits 1 before connecting', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env };
    delete env.BACKUP_DB_URL;
    const { code, stdout, stderr } = await runNode([EXPORT_SCRIPT], { cwd: dir, env });
    assert.deepEqual({ code, stdout, stderr: stderr.trim() }, { code: 1, stdout: '', stderr: 'export failed at config (NO_BACKUP_DB_URL)' });
    assert.deepEqual(readdirSync(dir), []);
  });
});

describe('keygen.mjs', () => {
  test('refuses a key folder inside the repository (it sits in a synced folder), before asking anything', async () => {
    const inside = fileURLToPath(new URL('.', import.meta.url));
    const { code, stderr } = await runNode([KEYGEN_SCRIPT, inside]);
    assert.equal(code, 1);
    assert.match(stderr, /outside the repository/);
    assert.ok(!readdirSync(inside).some((f) => f.endsWith('.pem')), 'no key written into the repo');
  });

  test('refuses to overwrite an existing private key, which stays as it was', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-key-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'ippe-backup-private-key.pem'), 'old key');
    const { code, stderr } = await runNode([KEYGEN_SCRIPT, dir]);
    assert.equal(code, 1);
    assert.match(stderr, /already exists/);
    assert.equal(readFileSync(join(dir, 'ippe-backup-private-key.pem'), 'utf8'), 'old key');
  });

  test('writes to the home folder when no folder is given', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'backup-home-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    writeFileSync(join(home, 'ippe-backup-private-key.pem'), 'old key'); // stops it before it asks or writes anything
    const { code, stderr } = await runNode([KEYGEN_SCRIPT], { env: { ...process.env, HOME: home, USERPROFILE: home } });
    assert.equal(code, 1);
    assert.ok(stderr.includes(join(home, 'ippe-backup-private-key.pem')), stderr);
  });

  test('loads nothing but Node built-ins, so it runs before npm ci', () => {
    const seen = new Set();
    const visit = (url) => {
      if (seen.has(url.href)) return;
      seen.add(url.href);
      for (const [, spec] of readFileSync(url, 'utf8').matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
        if (spec.startsWith('./')) visit(new URL(spec, url));
        else assert.match(spec, /^node:/, `${url.pathname.split('/').pop()} imports ${spec}`);
      }
    };
    visit(new URL('../../scripts/backup/keygen.mjs', import.meta.url));
    assert.ok(seen.size > 1, 'followed its local imports');
  });

  test('a passphrase under 16 characters is refused', () => {
    assert.throws(() => makeKeyPair('fifteen chars!!'), { message: 'the passphrase needs at least 16 characters' });
  });

  test('.gitignore keeps the private key file out of git', () => {
    const lines = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8').split(/\r?\n/);
    assert.ok(lines.includes('ippe-backup-private-key.pem'));
  });
});

describe('VERSION.txt', () => {
  test('names the pinned code commit (CODE_REF), not the backup repo\'s own commit (GITHUB_SHA)', (t) => {
    const saved = { CODE_REF: process.env.CODE_REF, GITHUB_SHA: process.env.GITHUB_SHA };
    t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    process.env.CODE_REF = 'a'.repeat(40);
    process.env.GITHUB_SHA = 'b'.repeat(40);
    const now = new Date('2026-12-15T13:00:05Z');
    assert.equal(versionText(now), `format ippe-backup-1\ncreated_utc 2026-12-15T13:00:05.000Z\ngit_commit ${'a'.repeat(40)}\n`);
    delete process.env.CODE_REF;
    assert.match(versionText(now), /^git_commit unknown$/m);
  });
});

describe('restore asks before it writes (a planted backup must be easy to spot)', () => {
  const MADE = 'format ippe-backup-1\ncreated_utc 2026-12-15T13:00:05.000Z\ngit_commit unknown\n';

  test('shows the date, the rows per table and the HR emails, and restores only when the answer is "yes"', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    files.set('VERSION.txt', MADE);
    const target = await createDb();
    t.after(() => target.close());
    const empty = await snapshot(target);
    for (const answer of ['no', '', 'y', 'YES', 'yes please']) {
      let opened = 0;
      const done = await restoreFile(files, { ask: async () => answer, print: () => {}, open: async () => { opened++; return pglite(target, files); } });
      assert.equal(done, false, `answer "${answer}"`);
      assert.equal(opened, 0, `answer "${answer}" must not connect`);
    }
    assert.deepEqual(await snapshot(target), empty, 'nothing written');

    let shown = '', question = '';
    const done = await restoreFile(files, {
      ask: async (q) => { question = q; assert.ok(shown, 'the summary comes before the question'); return 'yes\n'.trim(); },
      print: (s) => { shown += s + '\n'; },
      open: async () => pglite(target, files),
    });
    assert.equal(done, true);
    assert.match(question, /\byes\b/);
    assert.match(shown, /2026-12-15T13:00:05\.000Z/);
    const [, ...counts] = files.get('manifest.csv').trim().split('\n');
    for (const line of counts) {
      const [table, n] = line.split(',');
      assert.match(shown, new RegExp(`\\b${table}: ${n} rows\\b`), `${table} count`);
    }
    for (const hr of ['hana.hr@example.com', 'hari.hr@example.com']) assert.ok(shown.includes(hr), `shows ${hr}`);
    for (const other of ['zed.sup@example.com', 'abe.first@example.com']) assert.ok(!shown.includes(other), `${other} is not HR`);
    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));
    assert.deepEqual(await snapshot(target), want);
  });

  test('the summary reads quoted CSV and shows control characters escaped, so a planted file cannot redraw the screen', () => {
    const files = new Map([
      ['manifest.csv', 'table,row_count\nprofiles,3\n'],
      ['profiles.csv', 'id,email,full_name,role\n1,"a,""b""@x.y","Doe, ""J""\nnext line",hr\n2,"evil\u001b[2K\u202e@x.y",E,hr\n3,c@x.y,C,employee\n'],
    ]);
    const shown = summarize(files);
    assert.match(shown, /^Backup made: unknown$/m);
    assert.match(shown, /^ {2}profiles: 3 rows$/m);
    assert.ok(shown.includes('a,"b"@x.y'), shown);
    assert.ok(shown.includes('evil\\u001b[2K\\u202e@x.y'), shown);
    assert.ok(!shown.includes('c@x.y'));
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(shown), 'no raw control characters');
  });
});

describe('keygen.mjs prompt', () => {
  const repoKey = fileURLToPath(new URL('../../scripts/backup/backup-public-key.pem', import.meta.url));
  test('asks for a passphrase generated in a password manager', { skip: existsSync(repoKey) && 'the repo has a public key, so keygen stops before asking' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-key-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { code, stderr } = await runNode([KEYGEN_SCRIPT, dir]); // no terminal: it names the prompt it could not ask
    assert.equal(code, 1);
    assert.match(stderr, /Generate the passphrase in your password manager \(at least 16 characters\)/);
    assert.deepEqual(readdirSync(dir), []);
  });
});

describe('keygen.mjs --check: does the passphrase on paper open the private key?', () => {
  const PASS = 'paper passphrase 0123456789';
  const OK = 'OK: this passphrase opens the private key.';
  const NO = 'NO: this passphrase does not open the private key.';
  let keys;
  test.before(() => { keys = makeKeyPair(PASS); });

  test('the right passphrase opens the key; a wrong, empty, padded or differently cased one does not', () => {
    assert.equal(opensKey(keys.privateKey, PASS), true);
    for (const wrong of ['paper passphrase 0123456788', '', `${PASS} `, PASS.toUpperCase(), undefined]) {
      assert.equal(opensKey(keys.privateKey, wrong), false, String(wrong));
    }
  });

  test('a damaged key file never passes, even where OpenSSL would still load or use it', () => {
    const lines = keys.privateKey.split('\n'); // BEGIN line, base64 body, END line, ''
    for (let i = 1; i < lines.length - 2; i++) {
      const l = lines[i], at = l.length >> 1;
      const bad = [...lines.slice(0, i), l.slice(0, at) + (l[at] === 'A' ? 'B' : 'A') + l.slice(at + 1), ...lines.slice(i + 1)].join('\n');
      assert.equal(opensKey(bad, PASS), false, `one character changed in line ${i}`);
    }
    assert.equal(opensKey([...lines.slice(0, 20), ...lines.slice(-2)].join('\n'), PASS), false, 'cut short');
  });

  test('a file that is not this kind of key never passes', () => {
    const plain = generateKeyPairSync('rsa', { modulusLength: 4096, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const small = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: PASS }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    for (const [what, pem] of [['text', 'hello'], ['empty', ''], ['the public key', keys.publicKey], ['an unencrypted key, which any passphrase opens', plain.privateKey], ['an RSA-2048 key', small.privateKey]]) {
      assert.equal(opensKey(pem, PASS), false, what);
    }
  });

  test('checkKeyFile asks once and answers OK or NO, never echoing the passphrase', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-key-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'ippe-backup-private-key.pem');
    writeFileSync(file, keys.privateKey);
    for (const [typed, want] of [[PASS, { ok: true, line: OK }], ['not the passphrase 123', { ok: false, line: NO }]]) {
      let asked = 0;
      const got = await checkKeyFile(file, async () => { asked++; return typed; });
      assert.deepEqual(got, want);
      assert.equal(asked, 1);
      assert.ok(!JSON.stringify(got).includes(typed));
    }
    let asked = 0;
    await assert.rejects(checkKeyFile(join(dir, 'missing.pem'), async () => { asked++; return PASS; }), { message: `No key file at ${join(dir, 'missing.pem')}` });
    assert.equal(asked, 0, 'no question when there is no file');
    assert.deepEqual(readdirSync(dir), ['ippe-backup-private-key.pem']);
    assert.equal(readFileSync(file, 'utf8'), keys.privateKey);
  });

  test('the command reads only: no folder rule, nothing written, no key content in its output', async (t) => {
    const repoFiles = () => readdirSync(fileURLToPath(new URL('../../scripts/backup/', import.meta.url))).sort();
    const before = repoFiles();
    const inRepo = fileURLToPath(new URL('./no-such-key.pem', import.meta.url));
    let r = await runNode([KEYGEN_SCRIPT, '--check', inRepo]);
    assert.deepEqual({ code: r.code, stdout: r.stdout, stderr: r.stderr.trim() }, { code: 1, stdout: '', stderr: `No key file at ${inRepo}` });

    const home = mkdtempSync(join(tmpdir(), 'backup-home-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    r = await runNode([KEYGEN_SCRIPT, '--check'], { env: { ...process.env, HOME: home, USERPROFILE: home } });
    assert.equal(r.stderr.trim(), `No key file at ${join(home, 'ippe-backup-private-key.pem')}`, 'defaults to the home folder');

    const file = join(home, 'ippe-backup-private-key.pem');
    writeFileSync(file, keys.privateKey);
    r = await runNode([KEYGEN_SCRIPT, '--check', file]); // no terminal here, so it stops at the question
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no terminal/);
    for (const secret of [PASS, 'PRIVATE KEY', keys.privateKey.split('\n')[5]]) assert.ok(!(r.stdout + r.stderr).includes(secret));
    assert.deepEqual(readdirSync(home), ['ippe-backup-private-key.pem']);
    assert.equal(readFileSync(file, 'utf8'), keys.privateKey);
    assert.deepEqual(repoFiles(), before, 'no file written into the repo');
  });
});

/** A Postgres server in memory, plugged into postgres.js through its socket option (no network). It answers the startup,
 *  then hands each client message to reply(type, body, msg), which returns the bytes to send back. */
function fakeServer(reply) {
  const msg = (type, body = '') => {
    const b = Buffer.from(body);
    const head = Buffer.alloc(5);
    head.write(type);
    head.writeInt32BE(b.length + 4, 1);
    return Buffer.concat([head, b]);
  };
  let buf = Buffer.alloc(0), started = false;
  const send = (bytes) => setImmediate(() => socket.push(bytes)); // a real server answers later, never inside write()
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!started) { // StartupMessage: length, then body; answer AuthenticationOk and ReadyForQuery
          if (buf.length < 4 || buf.length < buf.readInt32BE(0)) break;
          buf = buf.subarray(buf.readInt32BE(0));
          started = true;
          send(Buffer.concat([msg('R', Buffer.alloc(4)), msg('Z', 'I')]));
          continue;
        }
        if (buf.length < 5 || buf.length < 1 + buf.readInt32BE(1)) break;
        const end = 1 + buf.readInt32BE(1);
        const out = reply(String.fromCharCode(buf[0]), buf.subarray(5, end).toString(), msg);
        buf = buf.subarray(end);
        if (out) send(out);
      }
      setImmediate(done); // a real socket also confirms a write later, so the server can answer before that
    },
    final(done) { socket.readyState = 'closed'; done(); socket.destroy(); },
  });
  socket.readyState = 'open';
  return socket;
}

describe('pgTransport (postgres.js) when the server refuses the COPY data', () => {
  const COPY = 'copy r_x from stdin with (format csv, header match)';
  const server = (copied, answer) => (type, body, msg) => {
    if (type === 'Q') return msg('G', Buffer.from([0, 0, 0])); // CopyInResponse: text, no column formats
    if (type === 'd') copied.push(body);
    if (type === 'c') return answer(msg); // CopyDone: the server's verdict comes only now
    return null;
  };
  const open = (t, reply) => {
    const sql = postgres({ socket: () => fakeServer(reply), ssl: false, max: 1, fetch_types: false, onnotice: () => {} });
    t.after(() => sql.end({ timeout: 0 }));
    return sql;
  };

  test('fails with the server\'s own message instead of hanging after the last row', { timeout: 10_000 }, async (t) => {
    const copied = [];
    const sql = open(t, server(copied, (msg) => Buffer.concat([
      msg('E', 'SERROR\0VERROR\0C22P04\0Mcolumn name mismatch in header line field 2: got "x", expected "y"\0\0'), msg('Z', 'E')])));
    await assert.rejects(pgTransport(sql, new Map([['x.csv', 'id,x\n1,a\n']])).copyIn(COPY, 'x.csv'),
      { code: '22P04', message: /column name mismatch in header line/ });
    assert.equal(copied.join(''), 'id,x\n1,a\n', 'all the data went out before the refusal');
  });

  test('a refusal while the rows are still going out fails once, with no unhandled rejection', { timeout: 10_000 }, async (t) => {
    const unhandled = [];
    const spy = (e) => unhandled.push(e);
    process.on('unhandledRejection', spy);
    t.after(() => process.off('unhandledRejection', spy));
    const sql = open(t, (type, _body, msg) => {
      if (type === 'Q') return msg('G', Buffer.from([0, 0, 0]));
      if (type === 'd') return Buffer.concat([msg('E', 'SERROR\0VERROR\0C22P02\0Minvalid input syntax for type date: "x"\0\0'), msg('Z', 'E')]);
      return null;
    });
    await assert.rejects(pgTransport(sql, new Map([['x.csv', 'id,x\n1,x\n']])).copyIn(COPY, 'x.csv'),
      { code: '22P02', message: /invalid input syntax/ });
    await new Promise((resolve) => setTimeout(resolve, 100)); // time for the losing side to settle
    assert.deepEqual(unhandled, []);
  });

  test('the same server accepting the data completes the COPY', { timeout: 10_000 }, async (t) => {
    const copied = [];
    const sql = open(t, server(copied, (msg) => Buffer.concat([msg('C', 'COPY 1\0'), msg('Z', 'T')])));
    await pgTransport(sql, new Map([['x.csv', 'id,x\n1,a\n']])).copyIn(COPY, 'x.csv');
    assert.equal(copied.join(''), 'id,x\n1,a\n');
  });
});

describe('B-09 checks', () => {
  test('a database whose columns differ from the backup\'s fails before that COPY, naming the table and the fix', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    await target.sql('alter table public.attendance add column extra text');
    const before = await snapshot(target);
    await assert.rejects(restore(target, files), {
      step: 'attendance.csv', code: 'COLUMNS_DIFFER',
      message: "the backup's columns for attendance don't match this database; use schema.sql and restore.mjs from the commit the summary shows, then run today's schema.sql",
    });
    assert.deepEqual(await snapshot(target), before);
  });

  test('export fails at "snapshot check" when a dropped connection took the snapshot with it', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    await allowBlob(w.db, 'backup_reader');
    await w.db.exec('set role backup_reader');
    const files = new Map();
    const base = pglite(w.db, files);
    const dropped = { // what a silent reconnect leaves behind: the rest runs outside the transaction
      ...base,
      async copyOut(q, file) { if (file === 'attendance.csv') await w.db.pg.exec('rollback'); return base.copyOut(q, file); },
    };
    await assert.rejects(runExport(dropped), { step: 'snapshot check', message: /snapshot was lost/ });
  });

  test('the summary names the code commit, so the operator knows which schema.sql to set up', () => {
    const base = [['manifest.csv', 'table,row_count\n'], ['profiles.csv', 'id,email,role\n']];
    const sha = 'c'.repeat(40);
    const version = `format ippe-backup-1\ncreated_utc 2026-12-15T13:00:05.000Z\ngit_commit ${sha}\n`;
    assert.match(summarize(new Map([...base, ['VERSION.txt', version]])), new RegExp(`^Code commit: ${sha}$`, 'm'));
    assert.match(summarize(new Map(base)), /^Code commit: unknown$/m);
  });

  test('keygen refuses a folder that leads into the repository through a junction or link', async (t) => {
    const parent = mkdtempSync(join(tmpdir(), 'backup-link-'));
    const link = join(parent, 'looks-outside');
    const inside = fileURLToPath(new URL('.', import.meta.url));
    symlinkSync(inside, link, 'junction');
    t.after(() => { unlinkSync(link); rmSync(parent, { recursive: true, force: true }); }); // the link first, so nothing follows it
    const before = readdirSync(inside).sort();
    const { code, stderr } = await runNode([KEYGEN_SCRIPT, link]);
    assert.equal(code, 1);
    assert.match(stderr, /outside the repository/);
    assert.deepEqual(readdirSync(inside).sort(), before);
  });

  test('keygen names a folder that does not exist', async (t) => {
    const parent = mkdtempSync(join(tmpdir(), 'backup-key-'));
    t.after(() => rmSync(parent, { recursive: true, force: true }));
    const { code, stderr } = await runNode([KEYGEN_SCRIPT, join(parent, 'nope')]);
    assert.deepEqual({ code, stderr: stderr.trim() }, { code: 1, stderr: `No folder at ${join(parent, 'nope')}` });
  });
});

describe('restore.mjs error line', () => {
  test('a column mismatch prints its whole hint, naming the table and which schema.sql to use', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    const files = await exportAs(w.db);
    const target = await createDb();
    t.after(() => target.close());
    await target.sql('alter table public.attendance add column extra text');
    const e = await restore(target, files).then(() => assert.fail('the restore went through'), (err) => err);
    assert.equal(restoreFailLine(e),
      "restore failed at attendance.csv: the backup's columns for attendance don't match this database; use schema.sql and restore.mjs from the commit the summary shows, then run today's schema.sql");
  });

  test('a connection error still prints only the step and the code, never the host in its message', () => {
    const e = Object.assign(new Error('connect ECONNREFUSED db.secret-host.example:5432'), { code: 'ECONNREFUSED', step: 'connect' });
    assert.equal(restoreFailLine(e), 'restore failed at connect (ECONNREFUSED)');
  });

  test('a key or file problem, before any step, prints its message', () => {
    assert.equal(restoreFailLine(new Error('the backup has no manifest.csv')), 'restore failed: the backup has no manifest.csv');
  });
});

describe('export stops when a table would be left out', () => {
  test('a public table the backup does not save stops it at "table check", named in one line, before any file', { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    // No grant to backup_reader: information_schema would hide these tables from it; pg_catalog does not.
    await w.db.exec(`create table public.leave_balances (id bigint primary key, days numeric not null);
      create table public.payslips (id bigint, starts date not null) partition by range (starts);
      create table public.payslips_2026 partition of public.payslips for values from ('2026-01-01') to ('2027-01-01');`);
    await allowBlob(w.db, 'backup_reader');
    await w.db.exec('set role backup_reader');
    const files = new Map();
    const e = await runExport(pglite(w.db, files)).then(() => assert.fail('the export went through'), (err) => err)
      .finally(() => w.db.exec('reset role'));
    assert.equal(exportFailLine(e), 'export failed at table check: The database has tables this backup does not save: '
      + 'leave_balances, payslips. Update CODE_REF to a release that backs them up.');
    assert.equal(files.size, 0, 'nothing was read, so nothing can be written');
  });

  test("today's schema has no public table the backup leaves out", { skip: SKIP }, async (t) => {
    const w = await busyWorld(t);
    assert.deepEqual([...(await exportAs(w.db)).keys()].sort(), BACKUP_FILES);
  });
});
