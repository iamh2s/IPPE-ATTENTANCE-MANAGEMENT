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
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const KEY = 'backup-key-test-only';
const PROPS = { SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', BACKUP_KEY: KEY };
const small = () => ({ profiles: [{ id: 1 }, { id: 2 }], attendance: Array.from({ length: 2501 }, (_, i) => ({ id: i + 1 })) });

// drive: existing items [{id, name, mimeType?, parent?, trashed?}]. flaky: a table whose first read comes back one row short.
function world({ props = { ...PROPS }, data = small(), manifest = {}, drive = [], folderId = null, folderTrashed = false, httpCode = 200, httpBody = '{"message":"forbidden"}', flaky = null } = {}) {
  const items = drive.map((d) => ({ mimeType: undefined, parent: undefined, trashed: false, ...d }));
  if (folderId) items.push({ id: folderId, name: 'IPPE Attendance backups', mimeType: FOLDER_MIME, trashed: folderTrashed });
  const triggers = [];
  const dones = [];
  const calls = [];
  let seq = 0;
  let flakyUsed = false;

  const rpc = (url, body) => {
    calls.push({ url, body });
    if (!url.endsWith('/rest/v1/rpc/backup_page') && !url.endsWith('/rest/v1/rpc/backup_done')) return { code: 404 };
    if (body.p_key !== KEY) return { code: 401, text: httpBody };
    if (url.endsWith('/backup_done')) { dones.push(body.p_rows); return { code: 200, text: 'null' }; }
    if (body.p_table == null) {
      return { code: 200, text: JSON.stringify({ format: 'ippe-backup-1', taken_at: '2026-12-16T19:30:00Z', tables: Object.entries(data).map(([t, rows]) => ({ table: t, key: 'id', rows: manifest[t] ?? rows.length })) }) };
    }
    let rows = data[body.p_table];
    if (flaky === body.p_table && body.p_after == null && !flakyUsed) { flakyUsed = true; rows = rows.slice(0, -1); }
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
        const files = items.filter((x) => x.parent === parent && !x.trashed).map((x) => ({ id: x.id, name: x.name, mimeType: x.mimeType }));
        return { files };
      },
      create: (resource, media) => {
        const id = `new-${++seq}`;
        const parent = resource.parents ? resource.parents[0] : undefined;
        items.push({ id, name: resource.name, mimeType: resource.mimeType, parent, trashed: false, text: media ? media.text : undefined });
        return { id };
      },
      update: (resource, id) => {
        const it = items.find((x) => x.id === id);
        if ('name' in resource) it.name = resource.name;
        if ('trashed' in resource) it.trashed = resource.trashed;
        return { id };
      },
    },
  };

  const ctx = vm.createContext({
    Drive,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: { fetch: (url, opts) => {
      const r = httpCode === 200 ? rpc(url, JSON.parse(opts.payload)) : { code: httpCode, text: httpBody };
      return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' };
    } },
    Utilities: {
      formatDate: () => DAY,
      newBlob: (text, mime) => ({ text, mime }),
      gzip: (blob) => ({ text: blob.text, gz: true }),
    },
    ScriptApp: scriptApp(triggers),
  });
  vm.runInContext(SRC, ctx);
  return { ctx, props, items, triggers, dones, calls };
}

// ScriptApp fake: triggers are recorded as { handler, days, hour, tz, minutes }.
function scriptApp(triggers) {
  const builder = (fn) => {
    const b = { fn, timeBased() { return b; }, everyDays(n) { b.days = n; return b; }, atHour(h) { b.hour = h; return b; }, inTimezone(tz) { b.tz = tz; return b; }, everyMinutes(n) { b.minutes = n; return b; },
      create() { const t = { handler: fn, days: b.days, hour: b.hour, tz: b.tz, minutes: b.minutes, getHandlerFunction() { return this.handler; } }; triggers.push(t); return t; } };
    return b;
  };
  return { getProjectTriggers: () => triggers.slice(), deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1), newTrigger: (fn) => builder(fn) };
}

// Mail side: mail_take answers take(callIndex) with {code, text}, or throws for a network failure. MailApp records sends; quota is the daily quota; failTo is a recipient whose send throws.
function mailWorld({ take = () => ({ code: 200, text: '[]' }), quota = 100, failTo = null, props = { ...PROPS } } = {}) {
  const triggers = [];
  const sent = [];
  const logs = [];
  const cacheStore = new Map();
  const cachePuts = [];
  const calls = [];
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: { fetch: (url, opts) => {
      calls.push({ url, body: JSON.parse(opts.payload) });
      const r = take(calls.length);
      return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' };
    } },
    MailApp: {
      getRemainingDailyQuota: () => quota - sent.length,
      sendEmail: (msg) => { if (msg.to === failTo) throw new Error('recipient refused'); sent.push(msg); },
    },
    console: { log: (s) => logs.push(s), warn: (s) => logs.push(s), error: (s) => logs.push(s) },
    Utilities: { formatDate: () => DAY, newBlob: (text, mime) => ({ text, mime }), gzip: (blob) => blob },
    ScriptApp: scriptApp(triggers),
    ContentService: {
      MimeType: { TEXT: 'text/plain' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; }, getContent() { return this.text; } }),
    },
    // Script cache with no clock: a value stays until a test clears it (eviction), so no real time can change a result.
    CacheService: { getScriptCache: () => ({
      get: (k) => cacheStore.get(k) ?? null,
      put: (k, v, secs) => { cachePuts.push({ k, v, secs }); cacheStore.set(k, v); },
      remove: (k) => { cacheStore.delete(k); },
    }) },
  });
  vm.runInContext(SRC, ctx);
  return { ctx, props, triggers, sent, logs, calls, cacheStore, cachePuts };
}
const QUEUED = [
  { to: 'recipient-one', subject: 'Your code to delete a zone', body: 'Zone: North gate\nCode: 482913\nIt works for 10 minutes.\nIf you didn\'t ask for this, tell HR straight away.' },
  { to: 'recipient-two', subject: 'Your code to delete a zone', body: 'Zone: South gate\nCode: 135790\nIt works for 10 minutes.\nIf you didn\'t ask for this, tell HR straight away.' },
];
const withRows = (rows) => () => ({ code: 200, text: JSON.stringify(rows) });

const isFolder = (x) => x.mimeType === FOLDER_MIME;
const dayFolders = (w) => w.items.filter((x) => isFolder(x) && /^ippe-attendance-\d{4}-\d{2}-\d{2}$/.test(x.name) && !x.trashed);
const inFolder = (w, folder) => w.items.filter((x) => x.parent === folder.id && !x.trashed);
const parsedPart = (x) => JSON.parse(x.text);

test('a run writes one folder per day: table parts, then manifest.json, then renames it to the day', () => {
  const w = world();
  w.ctx.backup();
  const root = w.items.find((x) => isFolder(x) && x.name === 'IPPE Attendance backups');
  assert.equal(w.props.FOLDER_ID, root.id, 'the root folder id is kept in Script Properties');
  const day = dayFolders(w);
  assert.equal(day.length, 1);
  assert.equal(day[0].name, `ippe-attendance-${DAY}`, 'renamed once complete');
  const names = inFolder(w, day[0]).map((x) => x.name).sort();
  assert.deepEqual(names, ['attendance-1.json.gz', 'manifest.json', 'profiles-1.json.gz'].sort());
  const manifest = JSON.parse(inFolder(w, day[0]).find((x) => x.name === 'manifest.json').text);
  assert.equal(manifest.format, 'ippe-backup-1');
  assert.deepEqual(manifest.tables.map((t) => [t.table, t.rows, t.parts]), [['profiles', 2, 1], ['attendance', 2501, 1]]);
  assert.deepEqual(w.dones, [2503], 'backup_done gets p_rows = all rows');
});

test('a table larger than 50,000 rows is split into files of 50,000, in key order, numbered from 1', () => {
  const big = { profiles: [{ id: 1 }], attendance: Array.from({ length: 120001 }, (_, i) => ({ id: i + 1 })) };
  const w = world({ data: big });
  w.ctx.backup();
  const day = dayFolders(w)[0];
  const parts = inFolder(w, day).filter((x) => /^attendance-\d+\.json\.gz$/.test(x.name)).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(parts.map((p) => p.name), ['attendance-1.json.gz', 'attendance-2.json.gz', 'attendance-3.json.gz']);
  assert.deepEqual(parts.map((p) => parsedPart(p).length), [50000, 50000, 20001]);
  assert.equal(parsedPart(parts[1])[0].id, 50001, 'part 2 continues the key order');
  const manifest = JSON.parse(inFolder(w, day).find((x) => x.name === 'manifest.json').text);
  assert.equal(manifest.tables.find((t) => t.table === 'attendance').parts, 3);
});

test('database reads use p_limit 5000, moving on by the reply\'s next key', () => {
  const w = world();
  w.ctx.backup();
  const reads = w.calls.filter((c) => c.body.p_table === 'attendance');
  assert.equal(reads.length, 1, '2501 rows fit in one 5000-row page');
  assert.equal(reads[0].body.p_limit, 5000);
  assert.equal(reads[0].body.p_after, null);
});

test('a table that comes back short is read again once, its parts are trashed first, and the run then succeeds', () => {
  const w = world({ flaky: 'attendance' });
  w.ctx.backup();
  const day = dayFolders(w)[0];
  const attendanceReads = w.calls.filter((c) => c.body.p_table === 'attendance' && c.body.p_after == null);
  assert.equal(attendanceReads.length, 2, 'the table is read twice');
  const old = w.items.filter((x) => x.name === 'attendance-1.json.gz');
  assert.equal(old.length, 2, 'the first attempt\'s file exists, and so does the second');
  assert.equal(old[0].trashed, true, 'the short attempt\'s part was trashed');
  assert.equal(old[1].trashed, false);
  assert.deepEqual(w.dones, [2503]);
  assert.equal(day.name, `ippe-attendance-${DAY}`);
});

test('a table that is still short after the second read fails, leaves the day incomplete, and records nothing', () => {
  const w = world({ manifest: { profiles: 5 } });
  assert.throws(() => w.ctx.backup(), /profiles: read 2 rows, the manifest says 5\. The day stays incomplete\./);
  assert.equal(dayFolders(w).length, 0, 'not renamed to a day');
  assert.equal(w.items.filter((x) => isFolder(x) && /\(incomplete\)$/.test(x.name) && !x.trashed).length, 1, 'the incomplete folder is left for the next clean-up');
  assert.deepEqual(w.dones, []);
});

test('a database error carries the short error code only, never the request or the key', () => {
  const w = world({ httpCode: 500, httpBody: '{"message":"forbidden","details":"select * from attendance where key=\'secret\'"}' });
  assert.throws(() => w.ctx.backup(), (e) => e.message === 'backup_page failed: HTTP 500 forbidden.' && !e.message.includes(KEY) && !e.message.includes('secret'));
});

test('a reply that is not a plain short code adds nothing to the error', () => {
  const w = world({ httpCode: 500, httpBody: '{"message":"this is a long free-text message with spaces and more than one hundred characters, which is not a code at all, so it is dropped entirely"}' });
  assert.throws(() => w.ctx.backup(), (e) => e.message === 'backup_page failed: HTTP 500.');
});

test('a wrong backup key is refused by the database, so nothing is saved', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: 'wrong' }, httpBody: '{"message":"forbidden"}' });
  assert.throws(() => w.ctx.backup(), /backup_page failed: HTTP 401 forbidden\./);
  assert.equal(dayFolders(w).length, 0);
  assert.deepEqual(w.dones, []);
});

test('a missing Script Property stops before any call, and names the property but not a value', () => {
  const w = world({ props: { ...PROPS, BACKUP_KEY: undefined } });
  assert.throws(() => w.ctx.backup(), /Set these Script Properties first: BACKUP_KEY\./);
  assert.equal(w.calls.length, 0);
});

test('a trashed root folder stops the run with a message', () => {
  const w = world({ props: { ...PROPS, FOLDER_ID: 'root-A' }, folderId: 'root-A', folderTrashed: true });
  assert.throws(() => w.ctx.backup(), /in the Drive trash/);
  assert.equal(w.items.filter((x) => isFolder(x) && !x.trashed).length, 0, 'no day folder is created under the trashed root');
  assert.deepEqual(w.dones, [], 'nothing is recorded');
});

test('a renamed root folder still works, because the stored id is used', () => {
  const w = world({ props: { ...PROPS, FOLDER_ID: 'root-A' }, folderId: 'root-A' });
  w.items.find((x) => x.id === 'root-A').name = 'Renamed by hand';
  w.ctx.backup();
  assert.equal(dayFolders(w)[0].parent, 'root-A');
  assert.equal(w.items.filter((x) => isFolder(x) && !x.trashed).length, 2, 'the root and the day, no second root');
});

test('clean-up: trashes earlier unfinished days and earlier runs of today, keeps the last 30 days, then the earliest of each month for 12 months', () => {
  const root = 'root-A';
  const f = (id, name, extra = {}) => ({ id, name, mimeType: FOLDER_MIME, parent: root, ...extra });
  const w = world({ props: { ...PROPS, FOLDER_ID: root }, folderId: root, drive: [
    f('inc-old', 'ippe-attendance-2026-12-15 (incomplete)'),
    f('today-old', `ippe-attendance-${DAY}`),
    f('d-12-10', 'ippe-attendance-2026-12-10'),    // 7 days: kept (last 30)
    f('d-11-18', 'ippe-attendance-2026-11-18'),    // 29 days: kept (last 30)
    f('d-11-15', 'ippe-attendance-2026-11-15'),    // 32 days: not the earliest of November (11-01 is): trashed
    f('d-11-01', 'ippe-attendance-2026-11-01'),    // 46 days: the earliest of November: kept
    f('d-10-20', 'ippe-attendance-2026-10-20'),    // 58 days: not the earliest of October (10-02 is): trashed
    f('d-10-02', 'ippe-attendance-2026-10-02'),    // 76 days: the earliest of October: kept
    f('d-2025-12-20', 'ippe-attendance-2025-12-20'), // 362 days, first of Dec 2025 (earliest seen): kept
    f('d-2025-12-01', 'ippe-attendance-2025-12-01'), // 381 days: past 12 months: trashed
    { id: 'notes', name: 'notes.txt', mimeType: 'text/plain', parent: root },
  ] });
  w.ctx.backup();
  const trashed = (id) => w.items.find((x) => x.id === id).trashed;
  assert.equal(trashed('inc-old'), true, 'earlier unfinished day');
  assert.equal(trashed('today-old'), true, 'earlier run of today');
  assert.equal(trashed('d-11-15'), true, 'a later day of November, after the kept earliest');
  assert.equal(trashed('d-10-20'), true, 'a later day of October, after the kept earliest');
  assert.equal(trashed('d-2025-12-01'), true, 'older than 12 months');
  for (const id of ['d-12-10', 'd-11-18', 'd-11-01', 'd-10-02', 'd-2025-12-20']) assert.equal(trashed(id), false, `${id} is kept`);
  assert.equal(trashed('notes'), false, 'other files are left alone');
});

test('setup, run twice, leaves exactly one daily backup trigger and one every-minute sendCodes trigger', () => {
  const w = mailWorld();
  w.ctx.setup();
  w.ctx.setup();
  assert.equal(w.triggers.length, 2);
  assert.deepEqual(w.triggers.map((t) => [t.handler, t.days ?? null, t.hour ?? null, t.tz ?? null, t.minutes ?? null]), [
    ['backup', 1, 1, 'Asia/Kolkata', null],
    ['sendCodes', null, null, null, 1],
  ]);
});

test('setup removes older triggers of both kinds, and leaves other triggers alone', () => {
  const w = mailWorld();
  const old = (handler, extra) => ({ handler, ...extra, getHandlerFunction() { return this.handler; } });
  w.triggers.push(old('backup', { hour: 5 }), old('sendCodes', { minutes: 5 }), old('other', {}));
  w.ctx.setup();
  assert.deepEqual(w.triggers.map((t) => t.handler).sort(), ['backup', 'other', 'sendCodes']);
  assert.equal(w.triggers.find((t) => t.handler === 'backup').hour, 1);
  assert.equal(w.triggers.find((t) => t.handler === 'sendCodes').minutes, 1);
});

test('the manifest asks only for the agreed scopes: the Drive, script and send-mail scopes, plus the Drive advanced service', () => {
  assert.equal(MANIFEST.timeZone, 'Asia/Kolkata');
  assert.deepEqual(MANIFEST.oauthScopes, [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/script.scriptapp',
    'https://www.googleapis.com/auth/script.send_mail',
  ]);
  assert.deepEqual(MANIFEST.dependencies.enabledAdvancedServices, [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }]);
  // Only the project's own Supabase host may receive the backup key.
  assert.deepEqual(MANIFEST.urlFetchWhitelist, ['https://vthxvazuzshcetnjihxy.supabase.co/']);
});

test('the script logs only fixed text: no console call takes a variable, so no code, address, row or key can be logged', () => {
  assert.doesNotMatch(SRC, /\bLogger\./);
  const calls = [...SRC.matchAll(/console\.\w+\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(calls.length > 0);
  for (const arg of calls) assert.match(arg, /^'[^'${}+]*'$/, `console argument must be one fixed string: ${arg}`);
});

test('sendCodes sends one plain-text email per queued row, with the exact subject, body and sender name', () => {
  const m = mailWorld({ take: withRows(QUEUED) });
  m.ctx.sendCodes();
  assert.equal(m.calls.length, 1, 'one request to mail_take');
  assert.equal(m.calls[0].url, `${PROPS.SUPABASE_URL}/rest/v1/rpc/mail_take`);
  assert.deepEqual(m.calls[0].body, { p_key: KEY });
  // JSON copy: objects made inside the VM have another realm's prototype, which deepEqual compares.
  assert.deepEqual(JSON.parse(JSON.stringify(m.sent)), QUEUED.map((r) => ({ to: r.to, subject: r.subject, body: r.body, name: 'IPPE Attendance' })));
  assert.ok(m.sent.every((msg) => !('htmlBody' in msg)), 'plain text, no HTML');
});

test('an empty queue sends nothing, and the run makes only the one request', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: '[]' }) });
  m.ctx.sendCodes();
  assert.equal(m.calls.length, 1);
  assert.equal(m.sent.length, 0);
  assert.equal(m.logs.length, 0);
});

test('a network failure logs one short line and returns; the next run sends', () => {
  const m = mailWorld({ take: (n) => { if (n === 1) throw new Error('Network unreachable'); return { code: 200, text: JSON.stringify(QUEUED) }; } });
  assert.doesNotThrow(() => m.ctx.sendCodes());
  assert.equal(m.logs.length, 1);
  assert.equal(m.sent.length, 0);
  m.ctx.sendCodes();
  assert.equal(m.sent.length, 2, 'the next minute tries again and sends');
});

test('an HTTP 5xx logs one short line and returns', () => {
  const m = mailWorld({ take: () => ({ code: 503, text: '{"message":"unavailable"}' }) });
  assert.doesNotThrow(() => m.ctx.sendCodes());
  assert.equal(m.logs.length, 1);
  assert.equal(m.sent.length, 0);
});

test('rate_limited (the 120-an-hour budget) is not a failure: one short line, nothing sent, the next minute tries again', () => {
  const m = mailWorld({ take: () => ({ code: 400, text: '{"message":"rate_limited"}' }) });
  assert.doesNotThrow(() => m.ctx.sendCodes());
  assert.equal(m.logs.length, 1);
  assert.equal(m.sent.length, 0);
});

test('forbidden from the database throws with the short code, so the owner gets the failure email', () => {
  const m = mailWorld({ take: () => ({ code: 403, text: '{"message":"forbidden"}' }) });
  assert.throws(() => m.ctx.sendCodes(), (e) => e.message === 'mail_take failed: HTTP 403 forbidden.');
  assert.equal(m.sent.length, 0);
});

test('an unreadable reply throws a fixed message, so a JSON parse error cannot echo a code', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: 'not json 482913' }) });
  assert.throws(() => m.ctx.sendCodes(), (e) => e.message === 'mail_take returned an unreadable reply.' && !e.message.includes('482913'));
  assert.equal(m.sent.length, 0);
});

test('a missing Script Property throws before any request is made', () => {
  const m = mailWorld({ props: { ...PROPS, BACKUP_KEY: undefined } });
  assert.throws(() => m.ctx.sendCodes(), /Set these Script Properties first: BACKUP_KEY\./);
  assert.equal(m.calls.length, 0);
});

test('the daily quota caps the sends; the rest are not sent and one short line says so', () => {
  const m = mailWorld({ take: withRows(QUEUED), quota: 1 });
  assert.doesNotThrow(() => m.ctx.sendCodes());
  assert.equal(m.sent.length, 1);
  assert.equal(m.logs.length, 1);
});

test('a refused send does not stop the others; the run then throws a message with no address', () => {
  const m = mailWorld({ take: withRows(QUEUED), failTo: 'recipient-one' });
  assert.throws(() => m.ctx.sendCodes(), (e) => e.message === 'Could not send 1 code email(s).');
  assert.deepEqual(m.sent.map((x) => x.to), ['recipient-two']);
});

test('codes and addresses never reach the log or an error message, on any path', () => {
  const paths = [
    mailWorld({ take: () => { throw new Error(`Network failed for ${QUEUED[0].to} with ${QUEUED[0].body}`); } }),
    mailWorld({ take: withRows(QUEUED), failTo: 'recipient-one' }),
    mailWorld({ take: withRows(QUEUED), quota: 1 }),
  ];
  for (const m of paths) {
    try { m.ctx.sendCodes(); } catch (e) { m.logs.push(e.message); }
    const text = m.logs.join('\n');
    for (const secret of ['482913', '135790', 'recipient-one', 'recipient-two', KEY]) assert.ok(!text.includes(secret), `${secret} must not be logged`);
  }
});

test('doPost runs sendCodes once and answers plain-text ok', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: '[]' }) });
  const out = m.ctx.doPost({ postData: { contents: '' } });
  assert.equal(m.calls.length, 1, 'one mail_take call, the same as the trigger');
  assert.equal(out.getContent(), 'ok');
});

test('doPost never reads or echoes the request: any access to the request object throws, and the answer is still ok', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: '[]' }) });
  const hostile = new Proxy({}, { get() { throw new Error('request was read'); }, has() { throw new Error('request was read'); }, ownKeys() { throw new Error('request was read'); } });
  let out;
  assert.doesNotThrow(() => { out = m.ctx.doPost(hostile); });
  assert.equal(out.getContent(), 'ok');
});

test('doPost debounce: a second post within 60 seconds makes no fetch, and answers ok (T-166)', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: '[]' }) });
  m.ctx.doPost({});
  assert.equal(m.calls.length, 1, 'the first post fetches once');
  assert.deepEqual(m.cachePuts, [{ k: m.cachePuts[0].k, v: m.cachePuts[0].v, secs: 60 }], 'the guard is set for 60 seconds');
  const out = m.ctx.doPost({});
  assert.equal(m.calls.length, 1, 'the second post, inside the window, makes no fetch');
  assert.equal(out.getContent(), 'ok');
});

test('doPost debounce: the guard is checked and set before any fetch', () => {
  // Record inside the fake: an assert here would be swallowed by sendCodes' network-error handling.
  const seen = [];
  const m = mailWorld({ take: () => { seen.push(m.cachePuts.length); return { code: 200, text: '[]' }; } });
  m.ctx.doPost({});
  assert.equal(m.calls.length, 1);
  assert.deepEqual(seen, [1], 'the guard was set when the fetch ran');
});

test('the minute trigger ignores the post guard: it sends even while the guard is set', () => {
  const m = mailWorld({ take: withRows(QUEUED) });
  m.ctx.doPost({});                  // sets the guard, and sends
  const before = m.sent.length;
  m.ctx.sendCodes();                 // the trigger, inside the same minute
  assert.equal(m.calls.length, 2, 'the trigger fetched while the guard was set');
  assert.equal(m.cachePuts.length, 1, 'the trigger never sets the guard');
  assert.ok(m.sent.length >= before, 'the trigger ran its own send');
});

test('after the guard is evicted, the next post fetches again: eviction is harmless', () => {
  const m = mailWorld({ take: () => ({ code: 200, text: '[]' }) });
  m.ctx.doPost({});
  m.cacheStore.clear();
  m.ctx.doPost({});
  assert.equal(m.calls.length, 2);
});

test('doGet does not exist: only the POST from the database hook is accepted', () => {
  const m = mailWorld();
  assert.equal(typeof m.ctx.doGet, 'undefined');
});

test('two doPosts in a row send each code once: mail_take deletes what it returns', () => {
  // A stateful fake of mail_take: it returns the queue and empties it, as the database does.
  let queue = [...QUEUED];
  const m = mailWorld({ take: () => { const rows = queue; queue = []; return { code: 200, text: JSON.stringify(rows) }; } });
  m.ctx.doPost({});
  m.ctx.doPost({});
  assert.equal(m.sent.length, QUEUED.length, 'two posts, two codes: no code is sent twice');
  assert.deepEqual(m.sent.map((x) => x.to).sort(), QUEUED.map((r) => r.to).sort());
});

test('sendCodes reads no clock, so no real date or time can change its result', () => {
  const body = SRC.slice(SRC.indexOf('function sendCodes'), SRC.indexOf('\nfunction', SRC.indexOf('function sendCodes') + 10));
  assert.doesNotMatch(body, /\bDate\b|formatDate|Date\.now/);
});
