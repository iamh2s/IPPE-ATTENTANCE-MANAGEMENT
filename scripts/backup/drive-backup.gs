// Daily backup of the attendance database to Google Drive (Google Apps Script).
// The database side is backup_page (read) and backup_done (record). It never sees the Drive account, and Drive never sees the database.
// Script Properties: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (both public), BACKUP_KEY (secret, from private.new_backup_key()).
const TZ = 'Asia/Kolkata';
const FOLDER = 'IPPE Attendance backups';
const PAGE = 2000;

// Run once by hand. Removes any earlier daily trigger first, so there is always exactly one, between 01:00 and 02:00 India time.
function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (t.getHandlerFunction() === 'backup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backup').timeBased().everyDays(1).atHour(1).inTimezone(TZ).create();
}

function backup() {
  const cfg = config_();
  const head = rpc_(cfg, 'backup_page', { p_key: cfg.key });
  if (head.format !== 'ippe-backup-1') throw new Error('Unexpected backup format from the database.');
  const tables = {};
  let total = 0;
  head.tables.forEach((m) => {
    const rows = [];
    for (let after = null; ;) {
      const page = rpc_(cfg, 'backup_page', { p_key: cfg.key, p_table: m.table, p_after: after, p_limit: PAGE });
      rows.push(...page.rows);
      if (page.next == null) break;
      after = page.next;
    }
    if (rows.length !== m.rows) throw new Error(`${m.table}: read ${rows.length} rows, the manifest says ${m.rows}. Nothing was saved.`);
    tables[m.table] = rows;
    total += rows.length;
  });
  const day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const json = JSON.stringify({ format: head.format, taken_at: head.taken_at, manifest: head.tables, tables });
  const name = `ippe-attendance-${day}.json.gz`;
  const gz = Utilities.gzip(Utilities.newBlob(json, 'application/json'));
  const dir = folder_();
  listFiles_(dir).filter((f) => f.name === name).forEach((f) => Drive.Files.update({ trashed: true }, f.id)); // a second run the same day replaces that day's file
  Drive.Files.create({ name, parents: [dir] }, gz);
  prune_(dir, day);
  rpc_(cfg, 'backup_done', { p_key: cfg.key, p_total_rows: total });
}

// Keeps the last 30 daily files, and the 1st of each month for 12 months. Files with other names are left alone.
function prune_(dir, day) {
  const now = Date.parse(day);
  listFiles_(dir).forEach((f) => {
    const m = /^ippe-attendance-(\d{4}-\d{2}-(\d{2}))\.json\.gz$/.exec(f.name);
    if (!m) return;
    const age = (now - Date.parse(m[1])) / 864e5;
    if (!(age < 30 || (m[2] === '01' && age < 365))) Drive.Files.update({ trashed: true }, f.id);
  });
}

// Files in the backup folder, by id, so a renamed folder still works. Lists only what this app can see (drive.file).
function listFiles_(dir) {
  const out = [];
  let token = null;
  do {
    const args = { q: `'${dir}' in parents and trashed = false`, fields: 'nextPageToken, files(id, name)', pageSize: 1000 };
    if (token) args.pageToken = token;
    const r = Drive.Files.list(args);
    out.push(...(r.files || []));
    token = r.nextPageToken || null;
  } while (token);
  return out;
}

// The folder id is kept in Script Properties, so renaming the folder does not orphan old files.
// Uses the Advanced Drive service (Drive API v3): DriveApp needs the full drive scope, which this script does not ask for.
function folder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) {
    const f = Drive.Files.get(id, { fields: 'id, trashed' });
    if (f.trashed) throw new Error('The backup folder is in the Drive trash. Restore it, or clear FOLDER_ID to start a new one.');
    return id;
  }
  const created = Drive.Files.create({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' });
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

function rpc_(cfg, fn, body) {
  const res = UrlFetchApp.fetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { apikey: cfg.pub, Authorization: `Bearer ${cfg.pub}` },
    payload: JSON.stringify(body),
  });
  if (res.getResponseCode() !== 200) throw new Error(`${fn} failed: HTTP ${res.getResponseCode()}.`);
  return JSON.parse(res.getContentText());
}
