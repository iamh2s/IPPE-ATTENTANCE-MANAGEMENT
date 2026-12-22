// Runs scripts/backup/drive-backup.gs in a VM with fakes for the Apps Script services (Drive advanced service, UrlFetchApp, Utilities, PropertiesService, ScriptApp). No network, no Drive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(resolve(ROOT, 'scripts/backup/drive-backup.gs'), 'utf8');
const MANIFEST = JSON.parse(readFileSync(resolve(ROOT, 'scripts/backup/appsscript.json'), 'utf8'));
const DAY = '2026-12-17';
const KEY = 'backup-key-test-only';
const PROPS = { SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', BACKUP_KEY: KEY };
const DATA = { profiles: [{ id: 1 }, { id: 2 }], attendance: Array.from({ length: 2501 }, (_, i) => ({ id: i + 1 })) };

// drive: existing Drive items [{id, name, parent, trashed}]; folderId: the stored backup folder (if any).
function world({ props = { ...PROPS }, data = DATA, manifest = {}, drive = [], folderTrashed = false, folderId = null, httpCode = 200 } = {}) {
  const items = drive.map((d) => ({ ...d, trashed: !!d.trashed }));
  const triggers = [];
  const dones = [];
  const calls = [];
  const created = [];
  if (folderId) items.push({ id: folderId, name: 'IPPE Attendance backups', mimeType: 'application/vnd.google-apps.folder', trashed: folderTrashed });
  let seq = 0;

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

  const Drive = {
    Files: {
      get: (id) => {
        const it = items.find((x) => x.id === id);
        if (!it) throw new Error('404 File not found');
        return { id: it.id, trashed: it.trashed };
      },
      list: (args) => {
        const parent = /'([^']+)' in parents/.exec(args.q)[1];
        const files = items.filter((x) => x.parent === parent && !x.trashed).map((x) => ({ id: x.id, name: x.name }));
        return { files };
      },
      create: (resource, media) => {
        const id = `new-${++seq}`;
        if (resource.mimeType === 'application/vnd.google-apps.folder') {
          items.push({ id, name: resource.name, mimeType: resource.mimeType, trashed: false });
        } else {
          const file = { id, name: resource.name, parent: resource.parents[0], trashed: false, text: media.text, gz: media.gz };
          items.push(file);
          created.push(file);
        }
        return { id };
      },
      update: (resource, id) => {
        const it = items.find((x) => x.id === id);
        it.trashed = resource.trashed;
        return { id };
      },
    },
  };

  const triggerBuilder = (fn) => {
    const b = { fn, timeBased() { return b; }, everyDays(n) { b.days = n; return b; }, atHour(h) { b.hour = h; return b; }, inTimezone(tz) { b.tz = tz; return b; },
      create() { const t = { handler: fn, days: b.days, hour: b.hour, tz: b.tz, getHandlerFunction() { return this.handler; } }; triggers.push(t); return t; } };
    return b;
  };

  const ctx = vm.createContext({
    Drive,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: { fetch: (url, opts) => {
      const r = httpCode === 200 ? rpcBody(url, JSON.parse(opts.payload)) : { code: httpCode };
      return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' };
    } },
    Utilities: {
      formatDate: () => DAY,
      newBlob: (text, mime) => ({ text, mime }),
      gzip: (blob) => ({ text: blob.text, gz: true }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fn) => triggerBuilder(fn),
    },
  });
  vm.runInContext(SRC, ctx);
  return { ctx, props, items, triggers, dones, calls, created };
}

const liveFiles = (w) => w.items.filter((x) => x.mimeType === undefined && !x.trashed).map((x) => x.name).sort();

test('first run creates the folder, stores its id, saves one gzip file and records the row total', () => {
  const w = world();
  w.ctx.backup();
  const folder = w.items.find((x) => x.mimeType === 'application/vnd.google-apps.folder');
  assert.equal(w.props.FOLDER_ID, folder.id, 'the folder id is kept in Script Properties');
  assert.equal(w.created.length, 1);
  assert.equal(w.created[0].name, `ippe-attendance-${DAY}.json.gz`);
  assert.equal(w.created[0].parent, folder.id);
  const body = JSON.parse(w.created[0].text);
  assert.equal(body.tables.attendance.length, 2501, 'every page is read, the last one short');
  assert.deepEqual(body.manifest.map((m) => m.table), ['profiles', 'attendance']);
  assert.deepEqual(w.dones, [2503], 'backup_done gets the total of all rows');
});

test('later runs reuse the stored folder, and a second run the same day replaces that day\'s file', () => {
  const w = world({ props: { ...PROPS, FOLDER_ID: 'folder-A' }, folderId: 'folder-A', drive: [{ id: 'old', name: `ippe-attendance-${DAY}.json.gz`, parent: 'folder-A' }] });
  w.ctx.backup();
  assert.equal(w.items.filter((x) => x.mimeType === 'application/vnd.google-apps.folder').length, 1, 'no second folder');
  assert.equal(w.items.find((x) => x.id === 'old').trashed, true, 'the old same-day file is trashed');
  assert.equal(w.created[0].parent, 'folder-A');
});

test('a renamed folder still gets its old files pruned, because the id is used, not the name', () => {
  const w = world({ props: { ...PROPS, FOLDER_ID: 'folder-A' }, folderId: 'folder-A', drive: [
    { id: 'old1', name: 'ippe-attendance-2026-11-01.json.gz', parent: 'folder-A' },
    { id: 'old2', name: 'ippe-attendance-2026-11-15.json.gz', parent: 'folder-A' },
  ] });
  w.items.find((x) => x.id === 'folder-A').name = 'Renamed by hand';
  w.ctx.backup();
  assert.equal(w.items.find((x) => x.id === 'old2').trashed, true, 'a 32-day-old non-1st file is pruned');
  assert.equal(w.items.find((x) => x.id === 'old1').trashed, false, 'the 1st of the month is kept for a year');
});

test('a trashed backup folder stops the run with a message, and nothing is saved', () => {
  const w = world({ props: { ...PROPS, FOLDER_ID: 'folder-A' }, folderId: 'folder-A', folderTrashed: true });
  assert.throws(() => w.ctx.backup(), /in the Drive trash/);
  assert.equal(w.created.length, 0);
});

test('a row count that differs from the manifest fails, saves nothing and records nothing', () => {
  const w = world({ manifest: { profiles: 5 } });
  assert.throws(() => w.ctx.backup(), /profiles: read 2 rows, the manifest says 5/);
  assert.equal(w.created.length, 0);
  assert.deepEqual(w.dones, []);
});

test('a missing Script Property stops before any call, and names the property but not a value', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: undefined } });
  assert.throws(() => w.ctx.backup(), /Set these Script Properties first: BACKUP_KEY\./);
  assert.equal(w.calls.length, 0);
});

test('a database error is thrown with the function name and status only; no key or URL in the message', () => {
  const w = world({ httpCode: 500 });
  assert.throws(() => w.ctx.backup(), (e) => /backup_page failed: HTTP 500/.test(e.message) && !e.message.includes(KEY) && !e.message.includes('supabase'));
});

test('a wrong backup key is refused by the database, so nothing is saved', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: 'wrong' } });
  assert.throws(() => w.ctx.backup(), /backup_page failed: HTTP 401/);
  assert.equal(w.created.length, 0);
});

test('setup, run twice, still leaves exactly one daily trigger at 01:00 India time', () => {
  const w = world();
  w.ctx.setup();
  w.ctx.setup();
  assert.equal(w.triggers.length, 1);
  assert.deepEqual([w.triggers[0].handler, w.triggers[0].days, w.triggers[0].hour, w.triggers[0].tz], ['backup', 1, 1, 'Asia/Kolkata']);
});

test('keeps 30 daily files and the 1st of each month for 12 months; trashes the rest; leaves other names alone', () => {
  const names = ['ippe-attendance-2026-12-10.json.gz', 'ippe-attendance-2026-11-18.json.gz', 'ippe-attendance-2026-11-15.json.gz',
    'ippe-attendance-2026-11-01.json.gz', 'ippe-attendance-2025-12-20.json.gz', 'ippe-attendance-2025-12-01.json.gz', 'notes.txt'];
  const w = world({ props: { ...PROPS, FOLDER_ID: 'folder-A' }, folderId: 'folder-A', drive: names.map((n, i) => ({ id: `f${i}`, name: n, parent: 'folder-A' })) });
  w.ctx.backup();
  const trashed = w.items.filter((x) => x.trashed && x.id.startsWith('f')).map((x) => x.name).sort();
  // 2025-12-01 is 381 days old (past the 12-month limit for the 1st); 2025-12-20 is 362 days old (not a 1st); 2026-11-15 is 32 days old (past 30).
  assert.deepEqual(trashed, ['ippe-attendance-2025-12-01.json.gz', 'ippe-attendance-2025-12-20.json.gz', 'ippe-attendance-2026-11-15.json.gz']);
  assert.equal(w.items.find((x) => x.name === 'notes.txt').trashed, false);
  assert.equal(w.items.find((x) => x.name === 'ippe-attendance-2026-11-01.json.gz').trashed, false, '46 days old, but the 1st of the month: kept');
});

test('the manifest asks only for the three agreed scopes, plus the Drive advanced service', () => {
  assert.equal(MANIFEST.timeZone, 'Asia/Kolkata');
  assert.deepEqual(MANIFEST.oauthScopes, [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/script.scriptapp',
  ]);
  assert.deepEqual(MANIFEST.dependencies.enabledAdvancedServices, [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }]);
});

test('the script never logs: no console or Logger calls that could print rows or keys', () => {
  assert.doesNotMatch(SRC, /\bconsole\.|\bLogger\./);
});
