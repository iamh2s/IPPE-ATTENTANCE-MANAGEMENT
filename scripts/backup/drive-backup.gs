// Daily backup of the attendance database to Google Drive (Google Apps Script).
// The database side is backup_page (read) and backup_done (record). It never sees the Drive account, and Drive never sees the database.
// Each day is one folder: a gzip file per part of each table, and manifest.json written last. The folder is renamed from "(incomplete)" only when it is whole.
// Script Properties: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (both public), BACKUP_KEY (secret, from private.new_backup_key()), FOLDER_ID (set by the first run).
// Uses the Advanced Drive service (Drive API v3) with drive.file: DriveApp needs the full drive scope, which this script does not ask for.
const TZ = 'Asia/Kolkata';
const FOLDER = 'IPPE Attendance backups';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const PAGE = 5000;   // rows per database call
const PART = 50000;  // rows per file; a multiple of PAGE, so a part fills exactly and only one is held in memory
const KEEP_DAYS = 30;
const KEEP_MONTHS = 365;

// Run once by hand. Removes any earlier backup or code trigger first, so there is exactly one of each: the backup between 01:00 and 02:00 India time, and the code sender every minute.
function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (['backup', 'sendCodes'].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backup').timeBased().everyDays(1).atHour(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('sendCodes').timeBased().everyMinutes(1).create();
}

// Sends the delete-zone codes the database queued (O14). An idle run makes one request and sends nothing.
// Logs only fixed text: a code, an address or a row is never printed, and a thrown message never carries one.
function sendCodes() {
  const cfg = config_();
  let res;
  try {
    res = post_(cfg, 'mail_take', { p_key: cfg.key });
  } catch (e) {
    console.log('Codes: the database could not be reached; the next run tries again.');
    return;
  }
  const code = res.getResponseCode();
  if (code >= 500) { console.log('Codes: the database is unavailable; the next run tries again.'); return; }
  if (code !== 200) {
    const why = errorCode_(res.getContentText());
    if (why === ' rate_limited') { console.log('Codes: the database budget is used up for now; the next run tries again.'); return; }
    throw new Error(`mail_take failed: HTTP ${code}${why}.`);
  }
  let rows;
  try { rows = JSON.parse(res.getContentText()); } catch (e) { throw new Error('mail_take returned an unreadable reply.'); }
  if (!Array.isArray(rows)) throw new Error('mail_take returned an unexpected reply.');
  let quota = MailApp.getRemainingDailyQuota();
  let unsent = 0;
  let failed = 0;
  rows.forEach((r) => {
    if (quota < 1) { unsent++; return; }
    try {
      MailApp.sendEmail({ to: r.to, subject: r.subject, body: r.body, name: 'IPPE Attendance' });
      quota--;
    } catch (e) { failed++; }
  });
  if (unsent) console.log('Codes: the daily email quota ran out; some codes were not sent.');
  if (failed) throw new Error(`Could not send ${failed} code email(s).`);
}

// Web app hook: the database POSTs here right after a code is queued, so it goes out in seconds. The request is never read or echoed; mail_take deletes what it returns, so two posts cannot send a code twice. A post within 60 s of the last one does nothing (T-166): the minute trigger still sends, so the budget holds.
function doPost() {
  const cache = CacheService.getScriptCache();
  if (!cache.get('codes-debounce')) {
    cache.put('codes-debounce', '1', 60);
    sendCodes();
  }
  return ContentService.createTextOutput('ok').setMimeType(ContentService.MimeType.TEXT);
}

function backup() {
  const cfg = config_();
  const head = rpc_(cfg, 'backup_page', { p_key: cfg.key });
  if (head.format !== 'ippe-backup-1') throw new Error('Unexpected backup format from the database.');
  const day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const root = folder_();
  const dir = Drive.Files.create({ name: `ippe-attendance-${day} (incomplete)`, mimeType: FOLDER_MIME, parents: [root] }).id;
  const tables = [];
  let total = 0;
  head.tables.forEach((m) => {
    let got = writeTable_(cfg, dir, m);
    if (got.rows !== m.rows) { // read the table once more, after clearing its parts
      trashParts_(dir, m.table);
      got = writeTable_(cfg, dir, m);
      if (got.rows !== m.rows) throw new Error(`${m.table}: read ${got.rows} rows, the manifest says ${m.rows}. The day stays incomplete.`);
    }
    tables.push({ table: m.table, key: m.key, rows: got.rows, parts: got.parts });
    total += got.rows;
  });
  const manifest = { format: head.format, taken_at: head.taken_at, tables };
  Drive.Files.create({ name: 'manifest.json', parents: [dir] }, Utilities.newBlob(JSON.stringify(manifest), 'application/json'));
  Drive.Files.update({ name: `ippe-attendance-${day}` }, dir);
  cleanup_(root, day, dir);
  rpc_(cfg, 'backup_done', { p_key: cfg.key, p_rows: total });
}

// Reads one table in key order, writing a part every PART rows. Returns the row count and the number of parts.
function writeTable_(cfg, dir, m) {
  let rows = 0;
  let parts = 0;
  let buf = [];
  let after = null;
  let page;
  do {
    page = rpc_(cfg, 'backup_page', { p_key: cfg.key, p_table: m.table, p_after: after, p_limit: PAGE });
    buf.push(...page.rows);
    rows += page.rows.length;
    if (buf.length === PART) { writePart_(dir, m.table, ++parts, buf); buf = []; }
    after = page.next;
  } while (page.next != null);
  if (buf.length) writePart_(dir, m.table, ++parts, buf);
  return { rows, parts };
}

function writePart_(dir, table, n, rows) {
  const blob = Utilities.gzip(Utilities.newBlob(JSON.stringify(rows), 'application/json'));
  Drive.Files.create({ name: `${table}-${n}.json.gz`, parents: [dir] }, blob);
}

function trashParts_(dir, table) {
  const re = new RegExp(`^${table}-\\d+\\.json\\.gz$`);
  listFiles_(dir).filter((f) => re.test(f.name)).forEach((f) => trash_(f.id));
}

// Earlier unfinished days and earlier runs of today are trashed. Complete days: the last 30 days are kept, then the earliest complete day of each month for 12 months. Anything else in the folder is left alone.
function cleanup_(root, day, current) {
  const complete = [];
  listFiles_(root).forEach((f) => {
    if (f.mimeType !== FOLDER_MIME || f.id === current) return;
    if (/ \(incomplete\)$/.test(f.name)) return trash_(f.id);
    const m = /^ippe-attendance-(\d{4}-\d{2}-\d{2})$/.exec(f.name);
    if (!m) return;
    if (m[1] === day) return trash_(f.id);
    complete.push({ id: f.id, day: m[1] });
  });
  const now = Date.parse(day);
  const keptMonth = {};
  complete.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).forEach((f) => {
    const age = (now - Date.parse(f.day)) / 864e5;
    if (age < KEEP_DAYS) return;
    if (age < KEEP_MONTHS && !keptMonth[f.day.slice(0, 7)]) { keptMonth[f.day.slice(0, 7)] = true; return; }
    trash_(f.id);
  });
}

// Files and folders in a folder, by id, so a renamed folder still works. Lists only what this app can see (drive.file).
function listFiles_(dir) {
  const out = [];
  let token = null;
  do {
    const args = { q: `'${dir}' in parents and trashed = false`, fields: 'nextPageToken, files(id, name, mimeType)', pageSize: 1000 };
    if (token) args.pageToken = token;
    const r = Drive.Files.list(args);
    out.push(...(r.files || []));
    token = r.nextPageToken || null;
  } while (token);
  return out;
}

function trash_(id) {
  Drive.Files.update({ trashed: true }, id);
}

// The folder id is kept in Script Properties, so renaming the folder does not orphan old files.
function folder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) {
    const f = Drive.Files.get(id, { fields: 'id, trashed' });
    if (f.trashed) throw new Error('The backup folder is in the Drive trash. Restore it, or clear FOLDER_ID to start a new one.');
    return id;
  }
  const created = Drive.Files.create({ name: FOLDER, mimeType: FOLDER_MIME });
  props.setProperty('FOLDER_ID', created.id);
  return created.id;
}

function config_() {
  const p = PropertiesService.getScriptProperties();
  const names = { url: 'SUPABASE_URL', pub: 'SUPABASE_PUBLISHABLE_KEY', key: 'BACKUP_KEY' };
  const cfg = { url: p.getProperty(names.url), pub: p.getProperty(names.pub), key: p.getProperty(names.key) };
  const missing = Object.keys(names).filter((k) => !cfg[k]).map((k) => names[k]);
  if (missing.length) throw new Error(`Set these Script Properties first: ${missing.join(', ')}.`);
  return cfg;
}

function post_(cfg, fn, body) {
  return UrlFetchApp.fetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { apikey: cfg.pub, Authorization: `Bearer ${cfg.pub}` },
    payload: JSON.stringify(body),
  });
}

function rpc_(cfg, fn, body) {
  const res = post_(cfg, fn, body);
  const code = res.getResponseCode();
  if (code !== 200) throw new Error(`${fn} failed: HTTP ${code}${errorCode_(res.getContentText())}.`);
  return JSON.parse(res.getContentText());
}

// The short error code the database returns (for example "forbidden"). Only a plain code is kept; the request is never included.
function errorCode_(text) {
  let msg = '';
  try { msg = String(JSON.parse(text).message || ''); } catch (e) { msg = ''; }
  return /^[a-z0-9_]{1,100}$/.test(msg) ? ` ${msg}` : '';
}
