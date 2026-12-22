// Daily backup to Google Drive, the database side (docs/CONTRACT.md section 13): private.new_backup_key, backup_page and
// backup_done (anon, with the key), get_job_health's drive-backup item, and the restore from the Drive file (lib.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world, createDb, rejectsWith, denied, SKIP, row } from './harness.js';
import { TABLES, readDriveFolder, runRestoreJson, summarizeDrive } from '../../scripts/backup/lib.mjs';

const EXCLUDED = []; // public tables the backup leaves out on purpose, by name: none today
const NIL = '00000000-0000-0000-0000-000000000000'; // check_rate's bucket for anon, which has no uid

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

describe('restore from the Drive file', { skip: SKIP }, () => {
  /** A world with rows in most tables, text that stresses JSON, a uuid key that sorts first, and pages of 2. */
  async function backedUp(t) {
    const w = await world(t);
    const today = await w.db.today();
    await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P'), row(w.e2, 'A', 'sick, "flu" ₹ é')] });
    await w.db.seedAttendance(w.e4, '2026-11-02', 'P', 'line one\nline two, "quoted" ₹ é \\ tab\there');
    await w.db.sql(`insert into public.profiles (id, email, full_name, emp_code, supervisor_id)
                    values ('00000000-0000-4000-8000-000000000001', 'abe.first@example.com', 'Abe First', 'E9', $1)`, [w.sup.id]);
    const [office] = await w.db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by)
                    values ('Head office', 12.9716, 77.5946, 150, 'everyone', $1) returning id`, [w.hr.id]);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_zone_id, last_inside_at)
                    values ($1, '2026-11-02', '2026-11-02 03:31:00+00', '2026-11-02 12:45:10.123456+00', $2, '2026-11-02 12:40:00+00')`, [w.e1.id, office.id]);
    await w.db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-11-14', 'Children''s Day', $1)`, [w.hr.id]);
    await w.db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by)
                    values ($1, 2026, 'CL', -0.5, 'Joined on the 4th', $2)`, [w.e1.id, w.hr.id]);
    await w.db.sql(`insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min, updated_by)
                    values ('2026-12-01', 570, 10, 480, 45, $1)`, [w.hr.id]);
    const key = await newKey(w.db);
    return { w, doc: await pageAll(w.db, key, 2) };
  }
  const fresh = async (t) => { const db = await createDb(); t.after(() => db.close()); return db; };

  test('page through backup_page into a day folder, restore it into a fresh database: the same rows, user_id null', async (t) => {
    const { w, doc } = await backedUp(t);
    for (const m of doc.manifest) assert.equal(doc.tables[m.table].length, m.rows, m.table);
    const read = readDriveFolder(writeFolder(t, doc));
    assert.deepEqual(read, doc, 'the folder reads back as the pages were');
    const summary = summarizeDrive(read);  // what the owner checks before typing yes
    const hr = (await w.db.sql(`select email from public.profiles where role = 'hr' order by email`)).map((r) => r.email);
    for (const line of [`Backup made: ${doc.taken_at}`, `  attendance: ${doc.tables.attendance.length} rows`, `HR profiles (${hr.length}):`, ...hr.map((e) => `  ${e}`)]) {
      assert.ok(summary.split('\n').includes(line), line);
    }
    const db = await fresh(t);
    await runRestoreJson(pglite(db), read);
    const want = await snapshot(w.db);
    want.profiles = want.profiles.map((p) => ({ ...p, user_id: null }));
    assert.deepEqual(await snapshot(db), want);
  });

  test('a file whose rows do not match its manifest, or with a column this database lacks, restores nothing', async (t) => {
    const { doc } = await backedUp(t);
    const db = await fresh(t);
    const before = await snapshot(db);
    const short = { ...doc, tables: { ...doc.tables, attendance: doc.tables.attendance.slice(1) } };
    await assert.rejects(runRestoreJson(pglite(db), short), /row counts do not match/);
    const extra = { ...doc, tables: { ...doc.tables, holidays: doc.tables.holidays.map((h) => ({ ...h, colour: 'red' })) } };
    await assert.rejects(runRestoreJson(pglite(db), extra), (e) => e.code === 'COLUMNS_DIFFER');
    assert.deepEqual(await snapshot(db), before);
  });

  test('the folder must be this format, with exactly the saved tables and every part, checked before any connection', async (t) => {
    const ok = { format: 'ippe-backup-1', taken_at: '2026-12-22T19:30:00Z', manifest: TABLES.map(([table, key]) => ({ table, key, rows: 1 })),
      tables: Object.fromEntries(TABLES.map(([name]) => [name, [{ n: name }]])) };
    assert.deepEqual(readDriveFolder(writeFolder(t, ok)), ok);
    const bad = [
      [(m) => ({ ...m, format: 'ippe-backup-2' }), /not an attendance backup/],
      [(m) => ({ ...m, tables: [...m.tables, { table: 'evil', key: 'id', rows: 0, parts: 0 }] }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.slice(1) }), /tables don't match/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, rows: 2 } : x)) }), /holidays: 1 rows, the manifest says 2/],
      [(m) => ({ ...m, tables: m.tables.map((x) => (x.table === 'holidays' ? { ...x, parts: '../x' } : x)) }), /not an attendance backup/],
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
  });
});
