// Daily backup to Google Drive, the database side (docs/CONTRACT.md section 13): private.new_backup_key, backup_page and
// backup_done (anon, with the key), get_job_health's drive-backup item, and the restore from the Drive file (lib.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world, createDb, rejectsWith, denied, SKIP, row } from './harness.js';
import { TABLES, readDriveFolder, runRestore, restoreFile, summarize, connectUrl, restoreFailLine } from '../../scripts/backup/lib.mjs';

// public tables the backup leaves out on purpose, by name
const EXCLUDED = [];
const NIL = '00000000-0000-0000-0000-000000000000'; // the backup calls' rate rows: anon has no uid

const newKey = async (db) => (await db.sql('select private.new_backup_key() as k'))[0].k;
const page = (db, args) => db.rpc('anon', 'backup_page', args);
const drive = (w) => w.db.rpc(w.hr, 'get_job_health', {}).then((r) => r.find((x) => x.job === 'drive-backup'));

/** What drive-backup.gs does: the head, then each table page by page, into the file's shape. */
async function pageAll(db, key, limit) {
  const head = await page(db, { p_key: key });
  const tables = {};
  for (const m of head.tables) {
    const rows = [];
    for (let after = null; ;) {
      const p = await page(db, { p_key: key, p_table: m.table, p_after: after, p_limit: limit });
      rows.push(...p.rows);
      if (p.next == null) break;
      after = p.next;
    }
    tables[m.table] = rows;
  }
  return { format: head.format, taken_at: head.taken_at, manifest: head.tables, tables };
}

/** The day's folder as drive-backup.gs leaves it: <table>-<n>.json.gz parts of `part` rows, then manifest.json. */
function writeFolder(t, doc, part = 2, edit = (m) => m) {
  const dir = mkdtempSync(join(tmpdir(), 'ippe-attendance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tables = doc.manifest.map((m) => {
    const rows = doc.tables[m.table];
    let parts = 0;
    for (let i = 0; i < rows.length; i += part) writeFileSync(join(dir, `${m.table}-${++parts}.json.gz`), gzipSync(JSON.stringify(rows.slice(i, i + part))));
    return { ...m, parts };
  });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(edit({ format: doc.format, taken_at: doc.taken_at, tables })));
  return dir;
}

/** Every row of every saved table, in key order. */
async function snapshot(db) {
  const out = {};
  for (const [t, key] of TABLES) out[t] = (await db.sql(`select to_jsonb(x) as r from public.${t} x order by ${key}`)).map((r) => r.r);
  return out;
}

/** The restore's transport on PGlite: one session, so begin ... commit hold. */
const pglite = (db) => ({ exec: async (q, params) => (params ? (await db.pg.query(q, params)).rows : (await db.pg.exec(q)).at(-1)?.rows ?? []) });

describe('the backup key', { skip: SKIP }, () => {
  test('made in the SQL Editor: 64 hex characters, only its sha256 kept; a second key replaces the first', async (t) => {
    const w = await world(t);
    const first = await newKey(w.db);
    assert.match(first, /^[0-9a-f]{64}$/);
    const [k] = await w.db.sql(`select encode(hash, 'hex') as h, (select count(*) from private.backup_keys)::int as n from private.backup_keys`);
    assert.deepEqual(k, { h: (await w.db.sql(`select encode(sha256($1::bytea), 'hex') as h`, [Buffer.from(first)]))[0].h, n: 1 });
    assert.equal((await page(w.db, { p_key: first })).format, 'ippe-backup-1');
    const second = await newKey(w.db);
    assert.notEqual(second, first);
    await rejectsWith(page(w.db, { p_key: first }), 'forbidden');
    assert.equal((await page(w.db, { p_key: second })).format, 'ippe-backup-1');
  });

  test('a signed-in session cannot make one, and no client can call it', async (t) => {
    const w = await world(t);
    await assert.rejects(w.db.pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: w.hr.sub, role: 'authenticated' })]);
      await tx.query('select private.new_backup_key()');
    }), /run this in the SQL Editor/);
    for (const who of ['anon', w.hr]) await denied(w.db.query(who, 'select private.new_backup_key()'));
  });
});

describe('backup_page and backup_done', { skip: SKIP }, () => {
  test('refused without the right key: none made yet, a wrong one, none at all', async (t) => {
    const w = await world(t);
    await rejectsWith(page(w.db, { p_key: 'x'.repeat(64) }), 'forbidden');
    const key = await newKey(w.db);
    for (const p_key of ['x'.repeat(64), key.toUpperCase(), '', null]) {
      await rejectsWith(page(w.db, { p_key, p_table: 'profiles' }), 'forbidden');
      await rejectsWith(w.db.rpc('anon', 'backup_done', { p_key, p_rows: 1 }), 'forbidden');
    }
  });

  test('anon only: a signed-in user cannot call either, even with the key', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    for (const who of [w.hr, w.e1]) {
      await denied(w.db.rpc(who, 'backup_page', { p_key: key }));
      await denied(w.db.rpc(who, 'backup_done', { p_key: key, p_rows: 1 }));
    }
  });

  test('the head names every saved table in lib.mjs order, with its key and row count', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    const head = await w.db.withClock('2026-12-22T19:30:00Z', () => page(w.db, { p_key: key }));
    assert.equal(head.format, 'ippe-backup-1');
    assert.equal(new Date(head.taken_at).toISOString(), '2026-12-22T19:30:00.000Z');
    const counts = [];
    for (const [table] of TABLES) counts.push(Number((await w.db.sql(`select count(*) as n from public.${table}`))[0].n));
    assert.deepEqual(head.tables, TABLES.map(([table, key2], i) => ({ table, key: key2, rows: counts[i] })));
  });

  test('pages in key order; next is the last key as text, null on the last page; p_limit stays within 1 to 5000', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    await w.db.sql(`insert into public.attendance (employee_id, att_date, status) select $1, d, 'P'
                    from generate_series(date '2000-01-01', date '2000-01-01' + 5000, interval '1 day') d`, [w.e1.id]);
    const big = await page(w.db, { p_key: key, p_table: 'attendance', p_limit: 99999 });
    assert.equal(big.rows.length, 5000);
    assert.equal(big.next, String(big.rows.at(-1).id));
    const rest = await page(w.db, { p_key: key, p_table: 'attendance', p_after: big.next, p_limit: 5000 });
    assert.equal(rest.rows.length, 1);
    assert.equal(rest.next, null);
    assert.equal((await page(w.db, { p_key: key, p_table: 'attendance', p_limit: 0 })).rows.length, 1);
    const codes = await page(w.db, { p_key: key, p_table: 'status_codes', p_limit: 2 });  // a text key
    assert.deepEqual(codes.rows.map((r) => r.code), [...codes.rows.map((r) => r.code)].sort());
    assert.equal(codes.next, codes.rows[1].code);
  });

  test('an unknown table or a key of the wrong type is invalid_input; a private table is never served', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    for (const p_table of ['backup_keys', 'private.backup_keys', 'rate_log', 'pg_authid', 'Profiles']) {
      await rejectsWith(page(w.db, { p_key: key, p_table }), 'invalid_input');
    }
    await rejectsWith(page(w.db, { p_key: key, p_table: 'attendance', p_after: 'abc' }), 'invalid_input');
  });

  test('a wrong key writes nothing (no rate row, no run, no audit), so 100 of them cannot use up the real backup\'s limit', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    const count = async () => (await w.db.sql(`select (select count(*) from private.rate_log)::int as rate, (select count(*) from private.backup_runs)::int as runs,
                                                       (select count(*) from public.attendance_audit)::int as audit`))[0];
    const before = await count();
    for (let i = 0; i < 50; i++) {
      await rejectsWith(page(w.db, { p_key: `wrong-${i}`, p_table: 'profiles' }), 'forbidden');
      await rejectsWith(w.db.rpc('anon', 'backup_done', { p_key: `wrong-${i}`, p_rows: 1 }), 'forbidden');
    }
    assert.deepEqual(await count(), before);
    assert.equal((await page(w.db, { p_key: key })).format, 'ippe-backup-1');
    assert.ok((await w.db.rpc('anon', 'backup_done', { p_key: key, p_rows: 1 })).done_at);
  });

  test('right-key calls: 1000 an hour for all of them together; older calls no longer count', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    await w.db.sql(`insert into private.rate_log (user_id, rpc, called_at) select $1, 'backup', now() - interval '61 minutes' from generate_series(1, 1000)`, [NIL]);
    await w.db.sql(`insert into private.rate_log (user_id, rpc, called_at) select $1, 'backup', now() - interval '59 minutes' from generate_series(1, 999)`, [NIL]);
    assert.equal((await page(w.db, { p_key: key })).format, 'ippe-backup-1');  // the 1000th in the hour
    await rejectsWith(page(w.db, { p_key: key }), 'rate_limited');
    await rejectsWith(w.db.rpc('anon', 'backup_done', { p_key: key, p_rows: 1 }), 'rate_limited');
    await rejectsWith(page(w.db, { p_key: 'x'.repeat(64) }), 'forbidden');  // the key is still checked first
  });

  test('backup_done records the success that get_job_health shows; none yet is null and not late; after 26 h it is late', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    assert.deepEqual(await drive(w), { job: 'drive-backup', last_run: null, last_ok: null, fails_7d: 0, late: false });
    await rejectsWith(w.db.rpc('anon', 'backup_done', { p_key: key, p_rows: -1 }), 'invalid_input');
    await w.db.withClock('2026-12-21T20:00:00Z', () => w.db.rpc('anon', 'backup_done', { p_key: key, p_rows: 2503 }));
    const ok = await w.db.withClock('2026-12-22T21:59:00Z', () => drive(w));
    assert.deepEqual({ ...ok, last_run: new Date(ok.last_run).toISOString() },
      { job: 'drive-backup', last_run: '2026-12-21T20:00:00.000Z', last_ok: true, fails_7d: 0, late: false });
    assert.equal((await w.db.withClock('2026-12-22T22:01:00Z', () => drive(w))).late, true);
  });
});

describe('what the backup saves', { skip: SKIP }, () => {
  test('every public table is saved (lib.mjs TABLES) or named in EXCLUDED, and backup_page serves exactly TABLES', async (t) => {
    const w = await world(t);
    const tables = (await w.db.sql(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition order by 1`)).map((r) => r.t);
    assert.deepEqual(tables, [...TABLES.map(([name]) => name), ...EXCLUDED].sort());
    const served = await w.db.sql(`select name, key from private.backup_tables() order by ord`);
    assert.deepEqual(served.map((r) => [r.name, r.key]), TABLES);
  });
});

describe('table order (T-141): the backup reads children first, the restore writes parents first', { skip: SKIP }, () => {
  // The tables are read one after another with no snapshot. Read child-first, a row added mid-backup can only point at a
  // parent read later, so the backup never holds a row whose parent it missed. (A table pointing at itself, profiles'
  // supervisor, is not helped by any order: the script's count check reads the table again.)
  test('for every foreign key between two saved tables, the manifest lists the child first and the restore inserts the parent first', async (t) => {
    const w = await world(t);
    const pairs = (await w.db.sql(`select distinct c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent from pg_constraint c
      join pg_namespace n on n.oid = c.connamespace where c.contype = 'f' and n.nspname = 'public' and c.conrelid <> c.confrelid`))
      .filter((p) => !p.parent.startsWith('auth.') && !EXCLUDED.includes(p.child));
    const names = TABLES.map(([name]) => name);
    assert.ok(pairs.length >= 15 && pairs.every((p) => names.includes(p.child) && names.includes(p.parent)), JSON.stringify(pairs));
    const manifest = (await page(w.db, { p_key: await newKey(w.db) })).tables.map((m) => m.table);
    const restore = [...readFileSync(new URL('../../scripts/backup/lib.mjs', import.meta.url), 'utf8').matchAll(/^\s*insert into public\.(\w+)/gm)].map((m) => m[1]);
    assert.deepEqual([...restore].sort(), [...names].sort(), 'the restore inserts every saved table once');
    for (const { child, parent } of pairs) {
      assert.ok(manifest.indexOf(child) < manifest.indexOf(parent), `the backup reads ${child} before ${parent}`);
      assert.ok(restore.indexOf(parent) < restore.indexOf(child), `the restore inserts ${parent} before ${child}`);
    }
  });
});

describe('restore from the Drive backup (scripts/backup/restore.mjs)', { skip: SKIP }, () => {
  /** A world with rows in every saved table: quotes, commas, newlines and non-ASCII in free text, a renamed department turned
   *  off, uuid keys that sort first and last, zones before the check-ins that point at them. Backed up in pages of 2. */
  async function backedUp(t) {
    const w = await world(t);
    const today = await w.db.workday();
    await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P'), row(w.e2, 'A', 'sick, "flu"')] });
    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'TRN', label: 'Training – off site', present_value: 1 } });
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e4.id, p_supervisor: w.sup.id });
    await w.db.seedAttendance(w.e4, '2026-11-02', 'TRN', 'line one\nline two, "quoted" ₹ é \\ tab\there');
    await w.db.seedAttendance(w.wfh, '2026-11-02', 'WFH', '');
    const [yard] = await w.db.sql(`insert into public.departments (name) values ('Yard') returning id`);
    await w.db.sql(`update public.profiles set department = 'Yard' where id = $1`, [w.e2.id]);
    await w.db.sql(`update public.departments set name = 'Stores, "B"', active = false where id = $1`, [yard.id]);
    await w.db.sql(`insert into public.profiles (id, email, full_name, emp_code, role)
                    values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'zed.sup@example.com', 'Zed Sup', 'S9', 'supervisor')`);
    await w.db.sql(`insert into public.profiles (id, email, full_name, emp_code, supervisor_id)
                    values ('00000000-0000-4000-8000-000000000001', 'abe.first@example.com', 'Abe First', 'E9', 'ffffffff-ffff-4fff-8fff-ffffffffffff')`);
    const [office] = await w.db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by)
                    values ('Head office', 12.9716, 77.5946, 150, 'everyone', $1) returning id`, [w.hr.id]);
    const [site] = await w.db.sql(`insert into public.zones (name, lat, lng, radius_m, kind, scope, active, created_by)
                    values ('Site B, gate 2', -33.8688, 151.2093, 400, 'team', 'people', false, $1) returning id`, [w.sup.id]);
    await w.db.sql(`insert into public.zone_people (zone_id, person_id) values ($1, $2)`, [site.id, w.e1.id]);  // spec R1
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, lunch_start, lunch_end, check_out, in_zone_id, last_inside_at, in_lat, in_lng, in_accuracy_m)
                    values ($1, '2026-11-02', '2026-11-02 03:31:00+00', '2026-11-02 07:30:00+00', '2026-11-02 08:01:00+00', '2026-11-02 12:45:10.123456+00', $3, '2026-11-02 12:40:00+00', 12.97160123456789, 77.5946, 18.5),
                           ($2, '2026-11-03', '2026-11-03 04:02:00+00', null, null, null, null, null, null, null, null)`, [w.e1.id, w.e2.id, office.id]);  // spec N9: a position goes through
    await w.db.sql(`insert into public.correction_requests (employee_id, att_date, field, new_time, reason, status, decided_by, decided_at, created_at)
                    values ($1, '2026-11-03', 'check_out', '2026-11-03 12:30:00+00', 'Forgot to check out, left at 6 "sharp"', 'pending', null, null, '2026-11-04 03:00:00+00'),
                           ($2, '2026-11-02', 'lunch_end', '2026-11-02 08:00:00+00', 'Phone died,
back by 1:30', 'approved', $3, '2026-11-02 10:15:00+00', '2026-11-02 09:00:00+00')`, [w.e2.id, w.e1.id, w.sup.id]);
    await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-11-14', 'Children''s Day, "half"', $1)`, [w.hr.id]);
    await w.db.sql(`insert into public.leave_requests (employee_id, from_date, to_date, code, reason, status, decided_by, decided_at)
                    values ($1, '2026-11-20', '2026-11-21', 'CL', 'Sister''s wedding, "Chennai"', 'pending', null, null),
                           ($2, '2026-11-05', '2026-11-05', 'HL', 'Doctor, ₹ é', 'cancelled', $2, '2026-11-04 05:00:00+00')`, [w.e1.id, w.e2.id]);
    await w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, status, decided_by, decided_at)
                    values ($1, '2026-11-03', 1110, 1290, 'Slab "pour", ₹ 0', 'approved', $2, '2026-11-04 05:00:00+00')`, [w.e1.id, w.sup.id]);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, from_min, to_min)
                    values ($1, '2026-11-06', 'Site B, "Hosur"', 'Client''s visit', 'pending', $2, 600, 930)`, [w.e2.id, w.sup.id]);  // spec R2 window
    await w.db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by)
                    values ($1, 2026, 'CL', -0.5, 'Joined on the 4th, "half" ₹', $2)`, [w.e1.id, w.hr.id]);
    await w.db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
                    values ($1, '2026-11-09', 600, 690, 'Bank, "KYC" é', 'approved', $2, '2026-11-08 06:00:00+00')`, [w.e2.id, w.hr.id]);
    await w.db.sql(`insert into public.holiday_work_requests (employee_id, att_date, status, reason, decided_by, decided_at)
                    values ($1, '2026-11-08', 'rejected', 'Not asked, "site" é', $2, '2026-11-09 06:00:00+00')`, [w.e2.id, w.hr.id]);
    await w.db.sql(`update public.policies set body = $1, updated_by = $2 where key = 'leave'`, ['Leave year:\n"CL 12", SL 9, ₹ none', w.hr.id]);
    await w.db.sql(`insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min, updated_by)
                    values ('2026-12-01', 570, 10, 480, 45, $1)`, [w.hr.id]);
    const key = await newKey(w.db);
    const doc = await w.db.withClock('2026-12-22T19:30:00Z', () => pageAll(w.db, key, 2));
    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));  // Auth users are not in the backup
    return { w, doc, want };
  }
  const fresh = async (t) => { const db = await createDb(); t.after(() => db.close()); return db; };
  const auditOn = async (db) => (await db.sql(`select tgenabled from pg_trigger where tgname = 'audit_changes'`))[0].tgenabled === 'O';

  test('page through backup_page into a day folder, restore it into a fresh database: every row the same, user_id null, no new audit rows', async (t) => {
    const { doc, want } = await backedUp(t);
    for (const m of doc.manifest) assert.ok(m.rows > 0, `${m.table} has rows to test`);
    const read = readDriveFolder(writeFolder(t, doc));
    assert.deepEqual(read, doc, 'the folder reads back as the pages were');
    const db = await fresh(t);
    await runRestore(pglite(db), read);
    assert.deepEqual(await snapshot(db), want);
    assert.ok(await auditOn(db), 'the audit trigger is back on');
  });

  test('after a restore, new writes get fresh ids and people re-link on their next Google sign-in', async (t) => {
    const { w, doc } = await backedUp(t);
    const db = await fresh(t);
    await runRestore(pglite(db), doc);
    for (const [table] of TABLES.filter(([name, key]) => key === 'id' && name !== 'profiles')) {  // profiles: uuid, no sequence
      const [r] = await db.sql(`select nextval(pg_get_serial_sequence('public.${table}', 'id')) > (select max(id) from public.${table}) as fresh`);
      assert.equal(r.fresh, true, `${table} ids continue after the restored ones`);
    }
    const hana = await db.addUser({ email: 'hana.hr@example.com' });
    assert.equal((await db.rpc(hana, 'link_profile')).id, w.hr.id);
    assert.equal((await db.rpc(hana, 'save_day', { p_date: await db.workday(), p_rows: [row(w.free, 'P')] })).saved, 1);
  });

  test('a database that already has people or attendance is refused and left as it was; --force replaces it, writing no audit rows', async (t) => {
    const { w, doc, want } = await backedUp(t);
    await w.db.seedAttendance(w.free, '2026-11-03', 'P');
    await w.db.addProfile({ email: 'late.joiner@example.com' });
    const before = await snapshot(w.db);
    await assert.rejects(runRestore(pglite(w.db), doc), /already has data; re-run with --force/);
    assert.deepEqual(await snapshot(w.db), before);
    const firstHrOnly = await fresh(t);
    await firstHrOnly.addProfile({ role: 'hr', email: 'hr.person@example.com' });
    await assert.rejects(runRestore(pglite(firstHrOnly), doc), /already has data/);
    await runRestore(pglite(w.db), doc, { force: true });
    assert.deepEqual(await snapshot(w.db), want);
  });

  test('rows that do not match the manifest, or a column this database lacks, restore nothing; the error line names the table and the fix', async (t) => {
    const { doc } = await backedUp(t);
    const db = await fresh(t);
    const before = await snapshot(db);
    const short = { ...doc, tables: { ...doc.tables, attendance: doc.tables.attendance.slice(1) } };
    await assert.rejects(runRestore(pglite(db), short), /row counts do not match the manifest/);
    const extra = { ...doc, tables: { ...doc.tables, holidays: doc.tables.holidays.map((h) => ({ ...h, colour: 'red' })) } };
    const e = await runRestore(pglite(db), extra).then(() => assert.fail('the restore went through'), (err) => err);
    assert.equal(restoreFailLine(e), "restore failed at holidays: the backup's columns for holidays don't match this database; "
      + "set it up with schema.sql and restore.mjs from the release in use on the backup's date, then run today's schema.sql");
    assert.deepEqual(await snapshot(db), before);
    assert.ok(await auditOn(db));
  });

  test('shows the date, the rows per table and the HR emails, and restores only when the answer is "yes"', async (t) => {
    const { doc, want } = await backedUp(t);
    const db = await fresh(t);
    const empty = await snapshot(db);
    for (const answer of ['no', '', 'y', 'YES', 'yes please']) {
      let opened = 0;
      const done = await restoreFile(doc, { ask: async () => answer, print: () => {}, open: async () => { opened++; return pglite(db); } });
      assert.deepEqual([done, opened], [false, 0], `answer "${answer}" restores nothing and does not connect`);
    }
    assert.deepEqual(await snapshot(db), empty);
    let shown = '';
    const done = await restoreFile(doc, {
      ask: async (q) => { assert.ok(shown, 'the summary comes before the question'); assert.match(q, /\byes\b/); return 'yes\n'; },
      print: (s) => { shown += s + '\n'; },
      open: async () => pglite(db),
    });
    assert.equal(done, true);
    assert.match(shown, /^Backup made: 2026-12-22T19:30:00/m);
    for (const m of doc.manifest) assert.match(shown, new RegExp(`^  ${m.table}: ${m.rows} rows$`, 'm'));
    for (const hr of ['hana.hr@example.com', 'hari.hr@example.com']) assert.ok(shown.includes(hr), `shows ${hr}`);
    for (const other of ['zed.sup@example.com', 'abe.first@example.com']) assert.ok(!shown.includes(other), `${other} is not HR`);
    assert.deepEqual(await snapshot(db), want);
  });

  test('the folder must be this format, with exactly the saved tables and every part, checked before any connection', async (t) => {
    const ok = { format: 'ippe-backup-1', taken_at: '2026-12-22T19:30:00Z', manifest: TABLES.map(([table, key]) => ({ table, key, rows: 1 })),
      tables: Object.fromEntries(TABLES.map(([name]) => [name, [{ n: name }]])) };
    assert.deepEqual(readDriveFolder(writeFolder(t, ok)), ok);
    // names and keys come from restore's own list (TABLES): a manifest in another order reads back in that list's order
    assert.deepEqual(readDriveFolder(writeFolder(t, ok, 2, (m) => ({ ...m, tables: [...m.tables].reverse() }))), ok);
    const bad = [
      [(m) => ({ ...m, format: 'ippe-backup-2' }), /not an attendance backup/],
      [(m) => ({ ...m, tables: [...m.tables, { table: 'evil', key: 'id', rows: 0, parts: 0 }] }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.slice(1) }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, rows: 2 } : x)) }), /holidays: 1 rows, the manifest says 2/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, parts: '../x' } : x)) }), /not an attendance backup/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'profiles' ? { ...x, table: '../profiles' } : x)) }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'profiles' ? { ...x, table: 'holidays' } : x)) }), /tables don't match/],  // one twice, one missing
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, key: 'holiday_date' } : x)) }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, rows: -1 } : x)) }), /not an attendance backup/],
    ];
    for (const [edit, err] of bad) assert.throws(() => readDriveFolder(writeFolder(t, ok, 2, edit)), err);
    const gone = writeFolder(t, ok);
    unlinkSync(join(gone, 'holidays-1.json.gz'));
    assert.throws(() => readDriveFolder(gone), /holidays-1\.json\.gz is missing/);
    const extra = writeFolder(t, ok);
    writeFileSync(join(extra, 'holidays-2.json.gz'), gzipSync('[]'));
    assert.throws(() => readDriveFolder(extra), /holidays-2\.json\.gz is not in the manifest/);
    const notList = writeFolder(t, ok);
    writeFileSync(join(notList, 'holidays-1.json.gz'), gzipSync('{"n": "holidays"}'));
    assert.throws(() => readDriveFolder(notList), /holidays-1\.json\.gz is not an attendance backup part/);
    const none = writeFolder(t, ok);
    unlinkSync(join(none, 'manifest.json'));
    assert.throws(() => readDriveFolder(none), /no manifest\.json/);
    assert.equal(restoreFailLine((() => { try { readDriveFolder(none); } catch (e) { return e; } })()),
      'restore failed: the folder has no manifest.json: it is not a whole day of the backup');
  });
});

describe('restore.mjs details', () => {
  test('the summary shows control characters escaped, so a planted backup cannot redraw the screen', () => {
    const doc = { taken_at: '2026-12-22T19:30:00Z\u001b[2J', manifest: [{ table: 'profiles', key: 'id', rows: 3 }],
      tables: { profiles: [{ email: 'a,"b"@x.y', role: 'hr' }, { email: 'evil\u001b[2K\u202e@x.y', role: 'hr' }, { email: 'c@x.y', role: 'employee' }] } };
    const shown = summarize(doc);
    assert.match(shown, /^ {2}profiles: 3 rows$/m);
    assert.ok(shown.includes('a,"b"@x.y') && shown.includes('evil\\u001b[2K\\u202e@x.y') && shown.includes('\\u001b[2J'), shown);
    assert.ok(!shown.includes('c@x.y'));
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(shown), 'no raw control characters');
  });

  test('connects with TLS required whatever the URL says, over one connection so begin and commit hold', async () => {
    const sql = connectUrl('postgresql://u:p@h.invalid:5432/postgres?sslmode=disable');
    try { assert.deepEqual([sql.options.ssl, sql.options.max], ['require', 1]); } finally { await sql.end(); }
  });

  test('a connection error prints only the step and the code, never the host in its message', () => {
    const e = Object.assign(new Error('connect ECONNREFUSED db.secret-host.example:5432'), { code: 'ECONNREFUSED', step: 'connect' });
    assert.equal(restoreFailLine(e), 'restore failed at connect (ECONNREFUSED)');
  });

  test('the command takes one existing folder, and says how to use it otherwise', async (t) => {
    const script = fileURLToPath(new URL('../../scripts/backup/restore.mjs', import.meta.url));
    const run = (args) => new Promise((done) => execFile(process.execPath, [script, ...args], { timeout: 60_000 }, (err, stdout, stderr) => done({ code: err ? err.code : 0, stdout, stderr })));
    const usage = 'Usage: node scripts/backup/restore.mjs <day folder from Google Drive, unzipped> [--force]\n';
    for (const args of [[], ['no-such-folder'], [script], ['a', 'b'], ['--key', 'x.pem']]) assert.deepEqual(await run(args), { code: 1, stdout: '', stderr: usage }, args.join(' '));
    const dir = mkdtempSync(join(tmpdir(), 'ippe-attendance-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.deepEqual(await run([dir]), { code: 1, stdout: '', stderr: 'restore failed: the folder has no manifest.json: it is not a whole day of the backup\n' });
  });
});

describe('the old backup role (backup_reader), retired', { skip: SKIP }, () => {
  const schema = readFileSync(fileURLToPath(new URL('../../supabase/schema.sql', import.meta.url)), 'utf8');
  const reach = (db) => db.sql(`select r.rolcanlogin as login, r.rolbypassrls as bypassrls, (select a.rolpassword is null from pg_authid a where a.oid = r.oid) as no_password,
      (select count(*)::int from pg_class c, aclexplode(c.relacl) x where x.grantee = r.oid) as table_grants,
      (select count(*)::int from pg_namespace n, aclexplode(n.nspacl) x where x.grantee = r.oid) as schema_grants
    from pg_roles r where r.rolname = 'backup_reader'`);

  test('a new database does not have it', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    assert.deepEqual(await reach(db), []);
  });

  test('where it exists with a login, a password and its grants (live), each run of schema.sql leaves it NOLOGIN, with no password and no grants; BYPASSRLS stays', async (t) => {
    const db = await createDb();
    t.after(() => db.close());
    await db.exec(`create role backup_reader login password 'set-by-owner' bypassrls;
      grant usage on schema public to backup_reader;
      grant select on all tables in schema public to backup_reader;`);
    const [before] = await reach(db);
    assert.ok(before.login && !before.no_password && before.table_grants >= 17 && before.schema_grants === 1, JSON.stringify(before));
    for (let run = 1; run <= 2; run++) {
      await db.exec(schema);
      assert.deepEqual(await reach(db), [{ login: false, bypassrls: true, no_password: true, table_grants: 0, schema_grants: 0 }], `run ${run}`);
    }
  });
});
