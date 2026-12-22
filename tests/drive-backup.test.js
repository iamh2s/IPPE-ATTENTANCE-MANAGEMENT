// Runs scripts/backup/drive-backup.gs in a VM with fakes for the Apps Script services. No network, no Drive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(resolve(ROOT, 'scripts/backup/drive-backup.gs'), 'utf8');
const DAY = '2026-12-17';
const KEY = 'backup-key-test-only';
const PROPS = { SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', BACKUP_KEY: KEY };

// data: { table: [rows] }. manifest: { table: count } (defaults to the real count). Returns the context and the fakes' records.
function world({ props = PROPS, data = { profiles: [{ id: 1 }, { id: 2 }], attendance: Array.from({ length: 2501 }, (_, i) => ({ id: i + 1 })) }, manifest = {}, files = [], httpCode = 200 } = {}) {
  const folders = [];
  const triggers = [];
  const dones = [];
  const calls = [];
  const iter = (a) => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
  const makeFolder = (name, existing = []) => {
    const f = { name, files: existing, created: [] };
    f.getFilesByName = (n) => iter(f.files.filter((x) => x.name === n));
    f.getFiles = () => iter(f.files);
    f.createFile = (blob) => { const file = mkFile(blob.name, blob.text); f.files.push(file); return file; };
    return f;
  };
  const mkFile = (name, text = '') => ({ name, text, trashed: false, getName() { return this.name; }, setTrashed(v) { this.trashed = v; return this; } });
  const folder = makeFolder('IPPE Attendance backups', files.map((n) => mkFile(n)));
  folders.push(folder);

  const rpcBody = (url, body) => {
    calls.push({ url, body });
    if (!url.endsWith('/rest/v1/rpc/backup_page') && !url.endsWith('/rest/v1/rpc/backup_done')) return { code: 404 };
    if (body.p_key !== KEY) return { code: 401 };
    if (url.endsWith('/backup_done')) { dones.push(body.p_total_rows); return { code: 200, text: 'null' }; }
    if (body.p_table == null) {
      return { code: 200, text: JSON.stringify({ format: 'ippe-backup-1', taken_at: '2026-12-16T19:30:00Z', tables: Object.entries(data).map(([t, rows]) => ({ table: t, key: 'id', rows: manifest[t] ?? rows.length })) }) };
    }
    const rows = data[body.p_table];
    const start = body.p_after == null ? 0 : Number(body.p_after);
    const end = Math.min(rows.length, start + body.p_limit);
    return { code: 200, text: JSON.stringify({ rows: rows.slice(start, end), next: end < rows.length ? String(end) : null }) };
  };

  const triggerBuilder = (fn) => {
    const b = { fn, timeBased() { return b; }, everyDays(n) { b.days = n; return b; }, atHour(h) { b.hour = h; return b; }, inTimezone(tz) { b.tz = tz; return b; },
      create() { const t = { handler: fn, days: b.days, hour: b.hour, tz: b.tz, getHandlerFunction() { return this.handler; } }; triggers.push(t); return t; } };
    return b;
  };

  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null }) },
    UrlFetchApp: { fetch: (url, opts) => {
      const r = httpCode === 200 ? rpcBody(url, JSON.parse(opts.payload)) : { code: httpCode };
      return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' };
    } },
    DriveApp: { getFoldersByName: (n) => iter(folders.filter((f) => f.name === n)), createFolder: (n) => { const f = makeFolder(n); folders.push(f); return f; } },
    Utilities: {
      formatDate: () => DAY,
      newBlob: (text, mime) => ({ text, mime, name: '', setName(n) { this.name = n; return this; } }),
      gzip: (blob) => ({ text: blob.text, name: blob.name, setName(n) { this.name = n; return this; }, getName() { return this.name; } }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fn) => triggerBuilder(fn),
    },
  });
  vm.runInContext(SRC, ctx);
  return { ctx, folder, triggers, dones, calls };
}

test('backup pages every table, saves one gzip file, then records the row total', () => {
  const w = world();
  w.ctx.backup();
  assert.deepEqual(w.dones, [2503], 'backup_done gets the total of all rows');
  const saved = w.folder.files.filter((f) => !f.trashed);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, `ippe-attendance-${DAY}.json.gz`);
  const body = JSON.parse(saved[0].text);
  assert.equal(body.format, 'ippe-backup-1');
  assert.equal(body.tables.attendance.length, 2501, 'every page is read, the last one short');
  assert.deepEqual(body.manifest.map((m) => m.table), ['profiles', 'attendance']);
  assert.ok(w.calls.some((c) => c.body.p_after === '2000'), 'the second page starts after the first');
});

test('a row count that differs from the manifest fails, saves nothing and records nothing', () => {
  const w = world({ manifest: { profiles: 5 } });
  assert.throws(() => w.ctx.backup(), /profiles: read 2 rows, the manifest says 5/);
  assert.equal(w.folder.files.length, 0);
  assert.deepEqual(w.dones, []);
});

test('a missing Script Property stops before any call, and names the property but not a value', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: undefined } });
  assert.throws(() => w.ctx.backup(), /Set these Script Properties first: BACKUP_KEY\./);
  assert.equal(w.calls.length, 0);
});

test('a database error is thrown, and the error text does not contain the backup key', () => {
  const w = world({ httpCode: 500 });
  assert.throws(() => w.ctx.backup(), (e) => /backup_page failed: HTTP 500/.test(e.message) && !e.message.includes(KEY));
});

test('a wrong backup key is refused by the database, so nothing is saved', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: 'wrong' } });
  assert.throws(() => w.ctx.backup(), /backup_page failed: HTTP 401/);
  assert.equal(w.folder.files.length, 0);
});

test('setup, run twice, still leaves exactly one daily trigger at 01:00 India time', () => {
  const w = world();
  w.ctx.setup();
  w.ctx.setup();
  assert.equal(w.triggers.length, 1);
  assert.deepEqual([w.triggers[0].handler, w.triggers[0].days, w.triggers[0].hour, w.triggers[0].tz], ['backup', 1, 1, 'Asia/Kolkata']);
});

test('a second run on the same day replaces that day\'s file', () => {
  const w = world({ files: [`ippe-attendance-${DAY}.json.gz`] });
  w.ctx.backup();
  const today = w.folder.files.filter((f) => f.name === `ippe-attendance-${DAY}.json.gz`);
  assert.deepEqual(today.map((f) => f.trashed), [true, false], 'the old file is trashed, the new one kept');
});

test('keeps 30 daily files and the 1st of each month for 12 months; trashes the rest; leaves other names alone', () => {
  const names = ['ippe-attendance-2026-12-10.json.gz', 'ippe-attendance-2026-11-18.json.gz', 'ippe-attendance-2026-11-15.json.gz',
    'ippe-attendance-2026-11-01.json.gz', 'ippe-attendance-2025-12-20.json.gz', 'ippe-attendance-2025-12-01.json.gz', 'notes.txt'];
  const w = world({ files: names });
  w.ctx.backup();
  const trashed = w.folder.files.filter((f) => f.trashed).map((f) => f.name).sort();
  assert.deepEqual(trashed, ['ippe-attendance-2025-12-01.json.gz', 'ippe-attendance-2025-12-20.json.gz', 'ippe-attendance-2026-11-15.json.gz'].sort());
  assert.equal(w.folder.files.find((f) => f.name === 'notes.txt').trashed, false);
});
