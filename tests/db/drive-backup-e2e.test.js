// The Google Drive backup, all three parts together (tester, 2026-12-22): schema.sql's new_backup_key / backup_page / backup_done
// in PGlite  ->  the real scripts/backup/drive-backup.gs  ->  a day folder on disk  ->  scripts/backup/lib.mjs (what restore.mjs runs)
// into a second PGlite. Only the Google and HTTP edges are fake:
//  - UrlFetchApp posts the same JSON PostgREST would receive to the real function as role anon, and gets back the function's own
//    jsonb text (HTTP 200), or PostgREST's error JSON (400, or 404 for a function whose arguments do not exist);
//  - the Advanced Drive service writes folders and files into a temp tree; Utilities.gzip is zlib; PropertiesService is a map.
// The script is synchronous and PGlite is not, so the script runs in a worker thread (this same file) that blocks on each fetch
// while the main thread answers it.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Worker, isMainThread, workerData, parentPort, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { world, createDb, SKIP, row, rejectsWith } from './harness.js';
import { TABLES, readDriveFolder, restoreFile } from '../../scripts/backup/lib.mjs';

const GS = fileURLToPath(new URL('../../scripts/backup/drive-backup.gs', import.meta.url));
const RESTORE = fileURLToPath(new URL('../../scripts/backup/restore.mjs', import.meta.url));
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';
const PUB = 'sb_publishable_test';

// ---- the worker: drive-backup.gs with fake Apps Script services -------------------------------------------------------------
function inWorker() {
  const { src, props, root, port, flag } = workerData;
  const items = new Map();
  let seq = 0;
  const fetchSync = (req) => { // ask the main thread, then sleep until it answers
    port.postMessage(req);
    Atomics.wait(flag, 0, 0);
    Atomics.store(flag, 0, 0);
    return receiveMessageOnPort(port).message;
  };
  const blob = (bytes, mime) => ({ bytes, mime });
  const Drive = {
    Files: {
      get: (id) => { const it = items.get(id); if (!it) throw new Error('404 File not found'); return { id, trashed: it.trashed }; },
      list: (args) => {
        const parent = /'([^']+)' in parents/.exec(args.q)[1];
        return { files: [...items.values()].filter((x) => x.parent === parent && !x.trashed).map(({ id, name, mimeType }) => ({ id, name, mimeType })) };
      },
      create: (res, media) => {
        const id = `id-${++seq}`;
        const parent = res.parents && items.get(res.parents[0]);
        const it = { id, name: res.name, mimeType: res.mimeType, parent: parent?.id, trashed: false };
        if (res.mimeType === FOLDER_MIME) { it.dir = join(parent ? parent.dir : root, id); mkdirSync(it.dir, { recursive: true }); }
        else writeFileSync(join(parent.dir, res.name), media ? media.bytes : Buffer.alloc(0));
        items.set(id, it);
        return { id };
      },
      update: (res, id) => { Object.assign(items.get(id), res); return { id }; },
    },
  };
  const p = { ...props };
  const ctx = vm.createContext({
    Date, // the worker's own, so a test run with a pinned clock (a preload) gives the script the same day as the database
    Drive,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => p[k] ?? null, setProperty: (k, v) => { p[k] = v; } }) },
    UrlFetchApp: { fetch: (url, opts) => { const r = fetchSync({ url, opts }); return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' }; } },
    Utilities: {
      formatDate: (d, tz, fmt) => { assert.equal(fmt, 'yyyy-MM-dd'); return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); },
      newBlob: (text, mime) => blob(Buffer.from(text, 'utf8'), mime),
      gzip: (b) => blob(gzipSync(b.bytes), 'application/x-gzip'),
    },
  });
  vm.runInContext(readFileSync(src, 'utf8'), ctx);
  let error = null;
  try { ctx.backup(); } catch (e) { error = String(e.message); }
  parentPort.postMessage({ error, props: p, items: [...items.values()] });
}

// ---- the main thread: PostgREST in front of PGlite --------------------------------------------------------------------------
/** What PostgREST does with POST /rest/v1/rpc/<fn> for role anon: the JSON body is the named arguments. */
async function postgrest(db, url, opts) {
  const m = new RegExp(`^${URL_BASE.replace(/\./g, '\\.')}/rest/v1/rpc/(\\w+)$`).exec(url);
  if (!m || opts.method !== 'post' || opts.contentType !== 'application/json') return { code: 404, text: '{}' };
  if (opts.headers?.apikey !== PUB || opts.headers?.Authorization !== `Bearer ${PUB}`) return { code: 401, text: '{"message":"Invalid API key"}' };
  const args = JSON.parse(opts.payload);
  const keys = Object.keys(args);
  assert.ok(keys.every((k) => /^\w+$/.test(k)), 'argument names');
  try {
    const rows = await db.query('anon', `select public.${m[1]}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})::text as r`, keys.map((k) => args[k]));
    return { code: 200, text: rows[0].r };
  } catch (e) {
    return { code: e.code === '42883' ? 404 : 400, text: JSON.stringify({ code: e.code, details: null, hint: null, message: e.message }) };
  }
}

/** Runs backup() from drive-backup.gs against db with these Script Properties. Returns {error, props, items, root, calls}. */
async function runBackup(cleanup, db, props) {
  const root = mkdtempSync(join(tmpdir(), 'ippe-drive-'));
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const calls = [];
  port1.on('message', async (req) => {
    const r = await postgrest(db, req.url, req.opts);
    calls.push({ fn: req.url.split('/').pop(), body: JSON.parse(req.opts.payload), code: r.code });
    port1.postMessage(r);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
  const worker = new Worker(new URL(import.meta.url), { workerData: { src: GS, props, root, port: port2, flag }, transferList: [port2] });
  const done = await new Promise((ok, fail) => { worker.once('message', ok); worker.once('error', fail); });
  port1.close();
  await worker.terminate();
  return { ...done, root, calls };
}

// ---- helpers -----------------------------------------------------------------------------------------------------------------
const newKey = async (db) => (await db.sql('select private.new_backup_key() as k'))[0].k;
const propsFor = (key) => ({ SUPABASE_URL: URL_BASE, SUPABASE_PUBLISHABLE_KEY: PUB, BACKUP_KEY: key });
const dayFolder = (run) => run.items.find((x) => x.mimeType === FOLDER_MIME && /^ippe-attendance-\d{4}-\d{2}-\d{2}$/.test(x.name) && !x.trashed);
const parts = (dir, table) => readdirSync(dir).filter((f) => new RegExp(`^${table}-\\d+\\.json\\.gz$`).test(f)).sort((a, b) => parseInt(a.split('-')[1]) - parseInt(b.split('-')[1]));
const readPart = (dir, name) => JSON.parse(gunzipSync(readFileSync(join(dir, name))).toString('utf8'));

/** Every row of every saved table, in key order, as jsonb. */
async function snapshot(db) {
  const out = {};
  for (const [t, key] of TABLES) out[t] = (await db.sql(`select to_jsonb(x) as r from public.${t} x order by ${key}`)).map((r) => r.r);
  return out;
}

/** Row counts of every table in public and private: a failed run must leave all of them as they were. */
async function counts(db) {
  const tables = await db.sql(`select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                where n.nspname in ('public', 'private') and c.relkind = 'r' order by 1, 2`);
  const out = {};
  for (const { s, t } of tables) out[`${s}.${t}`] = Number((await db.sql(`select count(*) as n from ${s}.${t}`))[0].n);
  return out;
}

/** Table by table, so a mismatch names the table, the row and the columns instead of printing 50,000 rows. */
function sameTables(got, want) {
  for (const [t] of TABLES) {
    assert.equal(got[t].length, want[t].length, `${t}: row count`);
    const at = got[t].findIndex((r, i) => JSON.stringify(r) !== JSON.stringify(want[t][i]));
    if (at >= 0) assert.deepEqual(got[t][at], want[t][at], `${t}: first different row is #${at}`);
  }
}

/** Rows in every saved table, awkward text in the free-text columns, uuid keys that sort first and last, a text-keyed table. */
async function seed(db, w) {
  const today = await db.workday();
  await db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P'), row(w.e2, 'A', 'sick, "flu"')] });
  await db.rpc(w.hr, 'upsert_status_code', { p: { code: 'TRN', label: 'Training – off site', present_value: 1 } });
  await db.seedAttendance(w.e4, '2026-11-02', 'TRN', 'line one\nline two, "quoted" ₹ é \\ tab\there');
  const [yard] = await db.sql(`insert into public.departments (name) values ('Yard') returning id`);
  await db.sql(`update public.profiles set department = 'Yard' where id = $1`, [w.e2.id]);
  await db.sql(`update public.departments set name = 'Stores, "B"', active = false where id = $1`, [yard.id]);
  await db.sql(`insert into public.profiles (id, email, full_name, emp_code, role) values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'zed.sup@example.com', 'Zed Sup', 'S9', 'supervisor')`);
  await db.sql(`insert into public.profiles (id, email, full_name, emp_code, supervisor_id) values ('00000000-0000-4000-8000-000000000001', 'abe.first@example.com', 'Abe First', 'E9', 'ffffffff-ffff-4fff-8fff-ffffffffffff')`);
  const [office] = await db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by) values ('Head office', 12.9716, 77.5946, 150, 'everyone', $1) returning id`, [w.hr.id]);
  await db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, active, created_by) values ('Site B, gate 2', -33.8688, 151.2093, 400, 'team', false, $1)`, [w.sup.id]);
  // Spec N9: the first check-in has a saved position (a long double, so a rounding loss would show); the second has none.
  await db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_zone_id, last_inside_at, in_lat, in_lng, in_accuracy_m)
                values ($1, '2026-11-02', '2026-11-02 03:31:00+00', '2026-11-02 12:45:10.123456+00', $3, '2026-11-02 12:40:00+00', 12.97160123456789, -77.5946, 18.5),
                       ($2, '2026-11-03', '2026-11-03 04:02:00+00', null, null, null, null, null, null)`, [w.e1.id, w.e2.id, office.id]);
  await db.sql(`insert into public.correction_requests (employee_id, att_date, field, new_time, reason, status, decided_by, decided_at, created_at)
                values ($1, '2026-11-03', 'check_out', '2026-11-03 12:30:00+00', 'Forgot to check out, left at 6 "sharp"', 'pending', null, null, '2026-11-04 03:00:00+00')`, [w.e2.id]);
  await db.sql(`insert into public.holidays (holiday_date, name, created_by) values ('2026-11-14', 'Children''s Day, "half"', $1)`, [w.hr.id]);
  await db.sql(`insert into public.leave_requests (employee_id, from_date, to_date, code, reason, status, decided_by, decided_at)
                values ($1, '2026-11-20', '2026-11-21', 'CL', 'Sister''s wedding, "Chennai"', 'pending', null, null),
                       ($2, '2026-11-05', '2026-11-05', 'HL', 'Doctor, ₹ é', 'cancelled', $2, '2026-11-04 05:00:00+00')`, [w.e1.id, w.e2.id]);
  await db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, status, decided_by, decided_at)
                values ($1, '2026-11-03', 1110, 1290, 'Slab "pour", ₹ 0', 'approved', $2, '2026-11-04 05:00:00+00')`, [w.e1.id, w.sup.id]);
  await db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by) values ($1, '2026-11-06', 'Site B, "Hosur"', 'Client''s visit', 'pending', $2)`, [w.e2.id, w.sup.id]);
  await db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by) values ($1, 2026, 'CL', -0.5, 'Joined on the 4th, "half" ₹', $2)`, [w.e1.id, w.hr.id]);
  await db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
                values ($1, '2026-11-09', 600, 690, 'Bank, "KYC" é', 'approved', $2, '2026-11-08 06:00:00+00')`, [w.e2.id, w.hr.id]);
  await db.sql(`insert into public.holiday_work_requests (employee_id, att_date, status, reason, decided_by, decided_at) values ($1, '2026-11-08', 'rejected', 'Not asked, "site" é', $2, '2026-11-09 06:00:00+00')`, [w.e2.id, w.hr.id]);
  await db.sql(`update public.policies set body = $1, updated_by = $2 where key = 'leave'`, ['Leave year:\n"CL 12", SL 9, ₹ none', w.hr.id]);
  await db.sql(`insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min, updated_by) values ('2026-12-01', 570, 10, 480, 45, $1)`, [w.hr.id]);
  // Spec O: a zone deleted through the real two steps (so deleted_at and deleted_by are set), and another whose code and email stay queued.
  const [old] = await db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by) values ('Old yard, "north"', 13.1, 80.3, 150, 'everyone', $1) returning id`, [w.hr.id]);
  const [pending] = await db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by) values ('Pending yard', 13.2, 80.2, 150, 'everyone', $1) returning id`, [w.hr.id]);
  const mailKey = await newKey(db);
  await db.rpc(w.hr, 'zone_delete_start', { p_id: old.id });
  const [mail] = await db.rpc('anon', 'mail_take', { p_key: mailKey });
  await db.rpc(w.hr, 'zone_delete_finish', { p_id: old.id, p_code: /\b(\d{6})\b/.exec(mail.body)[1] });
  await db.rpc(w.hr, 'zone_delete_start', { p_id: pending.id });
}

/** Attendance over 50,000 rows (two parts), and attendance_audit at exactly 50,000 (one full part, no empty second one).
 *  The audit trigger is off for the bulk insert, so it does not write 52,000 audit rows; it is switched on again after. */
async function bulk(db) {
  await db.sql('alter table public.attendance disable trigger audit_changes');
  // 13 people x 4000 days = 52,000 rows
  await db.sql(`insert into public.attendance (employee_id, att_date, status)
                select p.id, d::date, 'P' from public.profiles p cross join generate_series(date '2000-01-03', date '2000-01-03' + 3999, interval '1 day') d`);
  await db.sql(`insert into public.attendance_audit (action, employee_id, att_date, old_value, new_value)
                select 'insert', (select id from public.profiles order by id limit 1), date '2001-01-01', null, 'P: row ' || n
                from generate_series(1, 50000 - (select count(*) from public.attendance_audit)::int) n`);
  await db.sql('alter table public.attendance enable trigger audit_changes');
}

// ---- the tests ---------------------------------------------------------------------------------------------------------------
function main() {
  describe('Drive backup, end to end: database -> drive-backup.gs -> day folder -> restore', { skip: SKIP }, () => {
    let shared;
    const roots = [];
    /** One seeded database, one backup of it (real key), one restore of the day folder: built on the first test, used by all. */
    const built = () => (shared ??= (async () => {
      const w = await world(null);
      await seed(w.db, w);
      await bulk(w.db);
      const key = await newKey(w.db);
      const before = await snapshot(w.db);
      const run = await runBackup((fn) => roots.push(fn), w.db, propsFor(key));
      const after = await snapshot(w.db);
      return { w, key, before, after, run, dir: run.error ? null : dayFolder(run)?.dir };
    })());
    after(async () => { roots.forEach((fn) => fn()); if (shared) await (await shared).w.db.close(); });

    test('a run with the right key succeeds and leaves one folder named for the day, under one root folder whose id is kept', async (t) => {
      const { run, key, w } = await built();
      assert.equal(run.error, null);
      assert.equal(run.props.BACKUP_KEY, key);
      assert.equal(run.items.filter((x) => x.mimeType === FOLDER_MIME && x.name === 'IPPE Attendance backups').length, 1);
      assert.equal(run.props.FOLDER_ID, run.items.find((x) => x.name === 'IPPE Attendance backups').id);
      const days = run.items.filter((x) => x.mimeType === FOLDER_MIME && /^ippe-attendance-/.test(x.name));
      assert.deepEqual(days.map((x) => x.name), [`ippe-attendance-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())}`], 'renamed from (incomplete) once whole');
      assert.deepEqual(run.calls.filter((c) => c.code !== 200), [], 'every database call succeeded');
      assert.equal((await w.db.sql('select count(*)::int as n from private.backup_runs'))[0].n, 1, 'backup_done recorded the success');
    });

    test('backup_page and backup_done calls carry the arguments the schema has: 5000-row pages, then one backup_done with the total', async (t) => {
      const { run, w } = await built();
      const pageCalls = run.calls.filter((c) => c.fn === 'backup_page' && c.body.p_table);
      assert.ok(pageCalls.every((c) => c.body.p_limit === 5000));
      const total = (await w.db.sql(`select ${TABLES.map(([t]) => `(select count(*) from public.${t})`).join(' + ')} as n`))[0].n;
      const done = run.calls.filter((c) => c.fn === 'backup_done');
      assert.deepEqual(done.map((c) => c.body.p_rows), [Number(total)], 'p_rows is every row of every table');
      assert.equal(run.calls.at(-1).fn, 'backup_done', 'it is the last call');
      const health = (await w.db.rpc(w.hr, 'get_job_health', {})).find((x) => x.job === 'drive-backup');
      assert.deepEqual([health.last_ok, health.late, health.fails_7d], [true, false, 0]);
    });

    test('a table over 50,000 rows is split into parts of exactly 50,000 in key order; the folder has every table, a manifest, nothing else', async (t) => {
      const { run, dir, w } = await built();
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      assert.equal(manifest.format, 'ippe-backup-1');
      assert.deepEqual(manifest.tables.map((x) => x.table), TABLES.map(([name]) => name));
      const big = [];
      for (const m of manifest.tables) {
        const files = parts(dir, m.table);
        assert.equal(files.length, m.parts, `${m.table}: parts on disk match the manifest`);
        const sizes = files.map((f) => readPart(dir, f).length);
        assert.equal(sizes.reduce((a, b) => a + b, 0), m.rows, `${m.table}: rows in the parts match the manifest`);
        assert.ok(sizes.slice(0, -1).every((n) => n === 50000), `${m.table}: every part but the last holds 50,000 rows`);
        assert.equal(m.rows, Number((await w.db.sql(`select count(*) as n from public.${m.table}`))[0].n), `${m.table}: manifest count is the table's`);
        if (m.parts > 1) big.push(m.table);
      }
      assert.deepEqual(big, ['attendance'], 'only the table over 50,000 splits');
      const audit = manifest.tables.find((x) => x.table === 'attendance_audit');
      assert.deepEqual([audit.rows, audit.parts], [50000, 1], 'exactly 50,000 rows is one full part, not a part and an empty one');
      const second = readPart(dir, 'attendance-2.json.gz');
      assert.equal(readPart(dir, 'attendance-1.json.gz').at(-1).id + 1, second[0].id, 'part 2 continues the key order');
      assert.deepEqual(readdirSync(dir).filter((f) => !/^\w+-\d+\.json\.gz$/.test(f)), ['manifest.json']);
      assert.equal(run.items.filter((x) => x.parent === dayFolder(run).id).length, readdirSync(dir).length);
    });

    test('restoring the day folder into a fresh database gives back every table row for row (people re-link: user_id null)', async (t) => {
      const { dir, after: source } = await built();
      const db = await createDb();
      t.after(() => db.close());
      const backup = readDriveFolder(dir);
      let shown = '';
      const done = await restoreFile(backup, {
        ask: async () => 'yes',
        print: (s) => { shown += s; },
        open: async () => ({ exec: async (q, params) => (params ? (await db.pg.query(q, params)).rows : (await db.pg.exec(q)).at(-1)?.rows ?? []) }),
      });
      assert.equal(done, true);
      for (const [table] of TABLES) assert.match(shown, new RegExp(`^  ${table}: ${source[table].length} rows$`, 'm'));
      const want = { ...source, profiles: source.profiles.map((p) => ({ ...p, user_id: null })) };
      sameTables(await snapshot(db), want);
      assert.equal((await db.sql(`select tgenabled from pg_trigger where tgname = 'audit_changes'`))[0].tgenabled, 'O', 'the audit trigger is back on');
    });

    test('Spec O: a zone deleted with an emailed code keeps deleted_at and deleted_by (and active false) through the Drive part and the restore', async (t) => {
      const { dir, w, after: source } = await built();
      const inPart = readPart(dir, 'zones-1.json.gz').find((z) => z.name === 'Old yard, "north"');
      const live = readPart(dir, 'zones-1.json.gz').find((z) => z.name === 'Pending yard');
      assert.ok(inPart.deleted_at, 'deleted_at is in the part');
      assert.equal(inPart.deleted_by, w.hr.id);
      assert.equal(inPart.active, false);
      assert.deepEqual([live.deleted_at, live.deleted_by, live.active], [null, null, true], 'a zone not deleted stays so');
      assert.deepEqual(inPart, source.zones.find((z) => z.id === inPart.id), 'the part holds the row exactly as the database does');
      const db = await createDb();
      t.after(() => db.close());
      await restoreFile(readDriveFolder(dir), { ask: async () => 'yes', print: () => {}, open: async () => ({ exec: async (q, params) => (params ? (await db.pg.query(q, params)).rows : (await db.pg.exec(q)).at(-1)?.rows ?? []) }) });
      const back = (await db.sql(`select to_jsonb(z) as r from public.zones z where id = $1`, [inPart.id]))[0].r;
      assert.deepEqual(back, inPart, 'restored, the same deletion');
      assert.equal((await w.db.rpc(w.hr2, 'get_zones')).some((z) => z.name === 'Old yard, "north"'), false, 'and not listed by the database it came from');
    });

    test('Spec O16: the code and mail tables are not in the backup: not in the manifest, not asked for, no code or email text in any part', async (t) => {
      const { dir, key, w } = await built();
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      assert.equal(manifest.tables.some((x) => /mail|zone_code/.test(x.table)), false, 'no such table in the manifest');
      for (const table of ['zone_codes', 'mail_outbox', 'mail_days']) {
        await rejectsWith(w.db.rpc('anon', 'backup_page', { p_key: key, p_table: table }), 'invalid_input');
      }
      // what is still queued at backup time: one hash row, one email with the plain code. None of it may be in a Drive file.
      const [queued] = await w.db.sql('select to_addr, subject, body from private.mail_outbox');
      assert.ok(queued, 'a code email was still queued when the backup ran');
      const code = /\b(\d{6})\b/.exec(queued.body)[1];
      const [{ n: codes }] = await w.db.sql('select count(*)::int as n from private.zone_codes');
      assert.ok(codes >= 1);
      const everything = readdirSync(dir).map((f) => (f.endsWith('.gz') ? gunzipSync(readFileSync(join(dir, f))).toString('utf8') : readFileSync(join(dir, f), 'utf8'))).join('\n');
      assert.equal(everything.includes(queued.subject), false, 'no email subject');
      assert.equal(everything.includes(queued.body), false, 'no email body');
      assert.equal(new RegExp(`(?<![0-9a-f.])${code}(?![0-9a-f])`).test(everything), false, 'not the plain code');
      assert.equal(/zone_codes|mail_outbox|mail_days|"salt"|"hash"|"to_addr"/.test(everything), false, 'no column of those tables');
    });

    test('a saved check-in position (in_lat, in_lng, in_accuracy_m) is in the Drive part, and is the same double after the restore', async (t) => {
      const { dir, w } = await built();
      const got = readPart(dir, 'checkins-1.json.gz').filter((c) => c.employee_id === w.e1.id || c.employee_id === w.e2.id);
      const [e1, e2] = [w.e1, w.e2].map((who) => got.find((c) => c.employee_id === who.id));
      assert.deepEqual([e1.in_lat, e1.in_lng, e1.in_accuracy_m], [12.97160123456789, -77.5946, 18.5], 'in the part, as the database holds them');
      assert.deepEqual([e2.in_lat, e2.in_lng, e2.in_accuracy_m], [null, null, null], 'a check-in without a position stays without one');
      const db = await createDb();
      t.after(() => db.close());
      await restoreFile(readDriveFolder(dir), { ask: async () => 'yes', print: () => {}, open: async () => ({ exec: async (q, params) => (params ? (await db.pg.query(q, params)).rows : (await db.pg.exec(q)).at(-1)?.rows ?? []) }) });
      const back = await db.sql('select employee_id, in_lat, in_lng, in_accuracy_m from public.checkins where employee_id in ($1, $2)', [w.e1.id, w.e2.id]);
      const of = (who) => back.find((c) => c.employee_id === who.id);
      assert.deepEqual([of(w.e1).in_lat, of(w.e1).in_lng, of(w.e1).in_accuracy_m], [12.97160123456789, -77.5946, 18.5]);
      assert.deepEqual([of(w.e2).in_lat, of(w.e2).in_lng, of(w.e2).in_accuracy_m], [null, null, null]);
    });

    test('the backup changed nothing in the tables it saves', async (t) => {
      const { before, after: source } = await built();
      sameTables(source, before);
    });

    test('restore.mjs reads the produced folder: it shows the rows per table and the HR emails, then stops where it needs a person at a terminal', async (t) => {
      const { dir, after: source } = await built();
      const r = await new Promise((ok) => execFile(process.execPath, [RESTORE, dir], { timeout: 120_000 }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, stdout, stderr })));
      assert.equal(r.code, 1);
      assert.match(r.stderr, /^restore failed: no terminal to ask/);
      for (const [table] of TABLES) assert.match(r.stdout, new RegExp(`^  ${table}: ${source[table].length} rows$`, 'm'));
      assert.match(r.stdout, /hana\.hr@example\.com/);
    });
  });

  describe('Drive backup, end to end: a wrong key', { skip: SKIP }, () => {
    test('the run fails with forbidden, writes no day folder, and the database gains no rows', async (t) => {
      const w = await world(t);
      await seed(w.db, w);
      await newKey(w.db);
      const before = await counts(w.db);
      const run = await runBackup(t.after.bind(t), w.db, propsFor('x'.repeat(64)));
      assert.match(run.error, /^backup_page failed: HTTP 400 forbidden\.$/);
      assert.deepEqual(run.calls.map((c) => [c.fn, c.code]), [['backup_page', 400]], 'it stopped at the first call');
      assert.deepEqual(run.items, [], 'nothing was created in Drive: no root folder, no day folder, no manifest');
      assert.equal(run.props.FOLDER_ID, undefined);
      assert.deepEqual(await counts(w.db), before, 'no table gained a row, in public or private (rate log, backup runs, audit)');
      const health = (await w.db.rpc(w.hr, 'get_job_health', {})).find((x) => x.job === 'drive-backup');
      assert.equal(health.last_run, null, 'no success recorded');
    });

    test('a key that was replaced after the script was set up is refused the same way, and the new key works', async (t) => {
      const w = await world(t);
      const old = await newKey(w.db);
      const fresh = await newKey(w.db);
      const bad = await runBackup(t.after.bind(t), w.db, propsFor(old));
      assert.match(bad.error, /^backup_page failed: HTTP 400 forbidden\.$/);
      assert.deepEqual(bad.items, []);
      const good = await runBackup(t.after.bind(t), w.db, propsFor(fresh));
      assert.equal(good.error, null);
      assert.equal(dayFolder(good) !== undefined, true);
    });
  });
}

if (isMainThread) main();
else inWorker();
