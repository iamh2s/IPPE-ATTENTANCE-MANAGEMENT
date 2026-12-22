// Nightly backup v1 (docs/CONTRACT.md section 13): every statement export.mjs and restore.mjs run, in one place.
// They go through a transport { exec(sql) -> rows, copyOut(sql, file), copyIn(sql, file), text(file) } over a Map of file name -> text:
// postgres.js streams in production (pgTransport below), PGlite in tests/db/backup.test.js. Nothing touches the disk.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gunzipSync } from 'node:zlib';
import postgres from 'postgres';

export const TABLES = [['profiles', 'id'], ['status_codes', 'code'], ['attendance', 'id'], ['zones', 'id'], ['checkins', 'id'], ['correction_requests', 'id'], ['holidays', 'id'], ['work_rules', 'effective_from'], ['leave_requests', 'id'], ['overtime_requests', 'id'], ['od_requests', 'id'], ['leave_adjustments', 'id'], ['permission_requests', 'id'], ['policies', 'key'], ['holiday_work_requests', 'id'], ['departments', 'id'], ['attendance_audit', 'id']];
const CSV_OUT = 'with (format csv, header)';
const CSV_IN = 'with (format csv, header match)'; // a file whose columns differ from the table's fails before anything changes

// Base tables of public that TABLES does not save. pg_catalog, not information_schema, which hides tables this role can't read.
const UNSAVED = `select string_agg(c.relname::text, ', ' order by c.relname) as tables
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
   and c.relname not in (${TABLES.map(([table]) => `'${table}'`).join(', ')})`;

// A role still under row level security would get a silently partial backup: stop instead.
const RLS_GUARD = `do $$
begin
  if row_security_active('public.profiles') or row_security_active('public.status_codes')
     or row_security_active('public.attendance') or row_security_active('public.attendance_audit')
     or row_security_active('public.checkins') or row_security_active('public.zones')
     or row_security_active('public.correction_requests') or row_security_active('public.holidays')
     or row_security_active('public.work_rules')
     or row_security_active('public.leave_requests') or row_security_active('public.overtime_requests')
     or row_security_active('public.od_requests') or row_security_active('public.leave_adjustments')
     or row_security_active('public.permission_requests') or row_security_active('public.policies')
     or row_security_active('public.holiday_work_requests') then
    raise exception 'export: role % is subject to row level security, so the backup would miss rows (it needs BYPASSRLS)', current_user;
  end if;
end $$`;

const MANIFEST = `copy (select 'profiles' as "table", count(*) as row_count from public.profiles
  union all select 'status_codes', count(*) from public.status_codes
  union all select 'attendance', count(*) from public.attendance
  union all select 'attendance_audit', count(*) from public.attendance_audit
  union all select 'checkins', count(*) from public.checkins
  union all select 'zones', count(*) from public.zones
  union all select 'correction_requests', count(*) from public.correction_requests
  union all select 'holidays', count(*) from public.holidays
  union all select 'work_rules', count(*) from public.work_rules
  union all select 'leave_requests', count(*) from public.leave_requests
  union all select 'overtime_requests', count(*) from public.overtime_requests
  union all select 'od_requests', count(*) from public.od_requests
  union all select 'leave_adjustments', count(*) from public.leave_adjustments
  union all select 'permission_requests', count(*) from public.permission_requests
  union all select 'policies', count(*) from public.policies
  union all select 'holiday_work_requests', count(*) from public.holiday_work_requests
  union all select 'departments', count(*) from public.departments) to stdout ${CSV_OUT}`;

// Runs after the staging tables are loaded. Refuses a target with data unless restore.force is '1'.
const LOAD = `do $$
declare v_bad text;
begin
  if current_setting('restore.force') <> '1'
     and (exists (select 1 from public.profiles) or exists (select 1 from public.attendance)
          or exists (select 1 from public.attendance_audit) or exists (select 1 from public.checkins)) then
    raise exception 'restore: the database already has data; re-run with --force to replace it with the backup';
  end if;
  alter table public.attendance disable trigger audit_changes;  -- restored history is not a new edit
  delete from public.attendance_audit;
  delete from public.attendance;
  delete from public.checkins;
  delete from public.zones;
  delete from public.correction_requests;
  delete from public.holidays;
  delete from public.work_rules;  -- schema.sql seeds a first rule; the backup holds the live ones
  delete from public.leave_requests;
  delete from public.overtime_requests;
  delete from public.od_requests;
  delete from public.leave_adjustments;
  delete from public.permission_requests;
  delete from public.holiday_work_requests;
  delete from public.policies;  -- schema.sql seeds the two keys; the backup holds the live text
  delete from public.profiles;
  delete from public.departments;  -- after the profiles that name them; schema.sql seeds three
  delete from public.status_codes;  -- schema.sql's seed; the backup holds the live codes
  insert into public.status_codes select * from r_status_codes;
  insert into public.departments overriding system value select * from r_departments;  -- before the profiles that name them
  update r_profiles set user_id = null;  -- Auth users are not in the backup: people re-link through link_profile
  insert into public.profiles select * from r_profiles;  -- one statement, so supervisor_id may point to a later row
  insert into public.zones overriding system value select * from r_zones;  -- before the check-ins that point at them
  insert into public.checkins overriding system value select * from r_checkins;
  insert into public.correction_requests overriding system value select * from r_correction_requests;
  insert into public.holidays overriding system value select * from r_holidays;
  insert into public.work_rules select * from r_work_rules;
  insert into public.leave_requests overriding system value select * from r_leave_requests;
  insert into public.overtime_requests overriding system value select * from r_overtime_requests;
  insert into public.od_requests overriding system value select * from r_od_requests;
  insert into public.leave_adjustments overriding system value select * from r_leave_adjustments;
  insert into public.permission_requests overriding system value select * from r_permission_requests;
  insert into public.holiday_work_requests overriding system value select * from r_holiday_work_requests;
  insert into public.policies select * from r_policies;
  insert into public.attendance overriding system value select * from r_attendance;
  insert into public.attendance_audit overriding system value select * from r_attendance_audit;
  perform setval(pg_get_serial_sequence('public.attendance', 'id'), coalesce(max(id), 0) + 1, false) from public.attendance;
  perform setval(pg_get_serial_sequence('public.attendance_audit', 'id'), coalesce(max(id), 0) + 1, false) from public.attendance_audit;
  perform setval(pg_get_serial_sequence('public.checkins', 'id'), coalesce(max(id), 0) + 1, false) from public.checkins;
  perform setval(pg_get_serial_sequence('public.zones', 'id'), coalesce(max(id), 0) + 1, false) from public.zones;
  perform setval(pg_get_serial_sequence('public.correction_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.correction_requests;
  perform setval(pg_get_serial_sequence('public.holidays', 'id'), coalesce(max(id), 0) + 1, false) from public.holidays;
  perform setval(pg_get_serial_sequence('public.leave_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.leave_requests;
  perform setval(pg_get_serial_sequence('public.overtime_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.overtime_requests;
  perform setval(pg_get_serial_sequence('public.od_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.od_requests;
  perform setval(pg_get_serial_sequence('public.leave_adjustments', 'id'), coalesce(max(id), 0) + 1, false) from public.leave_adjustments;
  perform setval(pg_get_serial_sequence('public.permission_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.permission_requests;
  perform setval(pg_get_serial_sequence('public.holiday_work_requests', 'id'), coalesce(max(id), 0) + 1, false) from public.holiday_work_requests;
  perform setval(pg_get_serial_sequence('public.departments', 'id'), coalesce(max(id), 0) + 1, false) from public.departments;
  alter table public.attendance enable trigger audit_changes;
  select string_agg(format('%s: manifest %s, restored %s', coalesce(m."table", a.t), m.row_count, a.n), '; ')
    into v_bad
    from r_manifest m
    full join (values ('profiles', (select count(*) from public.profiles)), ('status_codes', (select count(*) from public.status_codes)),
                      ('attendance', (select count(*) from public.attendance)), ('attendance_audit', (select count(*) from public.attendance_audit)),
                      ('checkins', (select count(*) from public.checkins)), ('zones', (select count(*) from public.zones)),
                      ('correction_requests', (select count(*) from public.correction_requests)), ('holidays', (select count(*) from public.holidays)),
                      ('work_rules', (select count(*) from public.work_rules)),
                      ('leave_requests', (select count(*) from public.leave_requests)),
                      ('overtime_requests', (select count(*) from public.overtime_requests)), ('od_requests', (select count(*) from public.od_requests)),
                      ('leave_adjustments', (select count(*) from public.leave_adjustments)),
                      ('permission_requests', (select count(*) from public.permission_requests)), ('policies', (select count(*) from public.policies)),
                      ('holiday_work_requests', (select count(*) from public.holiday_work_requests)),
                      ('departments', (select count(*) from public.departments))) a(t, n)
      on a.t = m."table"
   where m.row_count is distinct from a.n;
  if v_bad is not null then raise exception 'restore: row counts do not match manifest.csv (%)', v_bad; end if;
end $$`;

// postgres.js reconnects silently after a dropped connection; what follows would then run outside the snapshot.
const SNAPSHOT_GUARD = `do $$
begin
  if current_setting('transaction_isolation') <> 'repeatable read' or current_setting('transaction_read_only') <> 'on' then
    raise exception 'export: the snapshot was lost (did the connection drop?), so the files may not belong together';
  end if;
end $$`;

/** The table's columns in this database, comma separated, in order. */
const columnsOf = async (t, table) => (await t.exec(`select string_agg(column_name::text, ',' order by ordinal_position) as columns
    from information_schema.columns where table_schema = 'public' and table_name = '${table}'`))[0]?.columns;

const columnsDiffer = (table) => Object.assign(new Error(`the backup's columns for ${table} don't match this database; use schema.sql and restore.mjs from the commit the summary shows, then run today's schema.sql`),
  { code: 'COLUMNS_DIFFER' });

/** The backup's CSV header must name the table's columns, in order: otherwise say so before COPY does, and what to do. */
async function sameColumns(t, table) {
  const text = t.text(`${table}.csv`) ?? '';
  const header = (text.includes('\n') ? text.slice(0, text.indexOf('\n')) : text).replace(/\r$/, '');
  if (header !== await columnsOf(t, table)) throw columnsDiffer(table);
}

/** Both restores load into these temp tables, then LOAD moves them in. */
async function staging(t, force) {
  await t.exec(`set local restore.force = '${force ? 1 : 0}'`);
  for (const [table] of TABLES) await t.exec(`create temp table r_${table} (like public.${table}) on commit drop`);
  await t.exec(`create temp table r_manifest ("table" text, row_count bigint) on commit drop`);
}

/** Runs named steps in order; on failure rolls back an open transaction and tags the error with the step's name. */
async function steps(t, list) {
  let open = false;
  for (const [name, run] of list) {
    try {
      await run();
      if (name === 'begin') open = true;
    } catch (e) {
      if (open) await t.exec('rollback').catch(() => {});
      if (e && typeof e === 'object') e.step ??= name;
      throw e;
    }
  }
}

/** Writes one CSV per table in TABLES (profiles.csv … attendance_audit.csv) and manifest.csv from one snapshot. */
export const runExport = (t) => steps(t, [
  ['connect', () => t.exec(`set client_encoding = 'UTF8'`)],
  ['begin', () => t.exec('begin isolation level repeatable read read only')],
  ['table check', async () => { // pinned code must not quietly skip a table that a later release added
    const [{ tables } = {}] = await t.exec(UNSAVED);
    if (tables) {
      throw Object.assign(new Error(`The database has tables this backup does not save: ${visible(tables)}. Update CODE_REF to a release that backs them up.`),
        { code: 'TABLES_MISSING' });
    }
  }],
  ['rls check', () => t.exec(RLS_GUARD)],
  ...TABLES.map(([table, key]) => [`${table}.csv`,
    () => t.copyOut(`copy (select * from public.${table} order by ${key}) to stdout ${CSV_OUT}`, `${table}.csv`)]),
  ['manifest.csv', () => t.copyOut(MANIFEST, 'manifest.csv')],
  ['snapshot check', () => t.exec(SNAPSHOT_GUARD)],
  ['commit', () => t.exec('commit')],
]);

/** Loads a backup in one transaction. A target that already has data is refused unless force is true.
 *  With drive (readDriveFolder's result) it loads that instead of the CSV files. */
export const runRestore = (t, { force = false, drive = null } = {}) => (drive ? runRestoreJson(t, drive, { force }) : steps(t, [
  ['connect', () => t.exec(`set client_encoding = 'UTF8'`)],
  ['begin', () => t.exec('begin')],
  ['staging tables', () => staging(t, force)],
  ...[...TABLES.map(([table]) => table), 'manifest'].map((name) => [`${name}.csv`, async () => {
    if (name !== 'manifest') await sameColumns(t, name);
    await t.copyIn(`copy r_${name} from stdin ${CSV_IN}`, `${name}.csv`);
  }]),
  ['load', () => t.exec(LOAD)],
  ['commit', () => t.exec('commit')],
]));

// The daily Google Drive backup (scripts/backup/drive-backup.gs): one folder per day, unzipped from Drive's download,
// holding <table>-<n>.json.gz parts (each a JSON array of rows as stored) and manifest.json {format, taken_at, tables: [{table, key, rows, parts}]}.
const DRIVE_FORMAT = 'ippe-backup-1';

/** Reads and checks a day folder before any connection: this format, exactly the saved tables, every part and no other,
 *  and each table's row count. Returns {format, taken_at, manifest: [{table, key, rows}], tables: {name: [rows]}}. */
export function readDriveFolder(dir) {
  const file = join(dir, 'manifest.json');
  if (!existsSync(file)) throw new Error('the folder has no manifest.json: it is not a whole day of the backup');
  let m = null;
  try { m = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  if (m?.format !== DRIVE_FORMAT || !Array.isArray(m.tables) || !m.tables.every((x) => Number.isSafeInteger(x?.parts) && x.parts >= 0 && Number.isSafeInteger(x.rows))) {
    throw new Error(`manifest.json is not an attendance backup (${DRIVE_FORMAT})`);
  }
  const names = TABLES.map(([t]) => t);
  if (m.tables.map((x) => x.table).sort().join() !== [...names].sort().join()) {
    throw new Error("the backup's tables don't match this restore; use restore.mjs from the release that made the backup");
  }
  const listed = new Set(m.tables.flatMap((x) => Array.from({ length: x.parts }, (_, i) => `${x.table}-${i + 1}.json.gz`)));
  const stray = readdirSync(dir).find((f) => /^\w+-\d+\.json\.gz$/.test(f) && !listed.has(f));
  if (stray) throw new Error(`${visible(stray)} is not in the manifest: the folder mixes two backups`);
  const tables = {};
  for (const x of m.tables) {
    let rows = [];
    for (let n = 1; n <= x.parts; n++) {
      const part = `${x.table}-${n}.json.gz`;
      if (!existsSync(join(dir, part))) throw new Error(`${part} is missing: download the whole day folder again`);
      const got = JSON.parse(gunzipSync(readFileSync(join(dir, part))).toString('utf8'));
      if (!Array.isArray(got)) throw new Error(`${part} is not an attendance backup part`);
      rows = rows.concat(got); // a part is up to 50,000 rows: too many to spread into push()
    }
    if (rows.length !== x.rows) throw new Error(`${x.table}: ${rows.length} rows, the manifest says ${x.rows}`);
    tables[x.table] = rows;
  }
  return { format: m.format, taken_at: m.taken_at, manifest: m.tables.map(({ table, key, rows }) => ({ table, key, rows })), tables };
}

/** Loads a Drive backup (readDriveFolder's result) in one transaction: each table's rows into its staging table with
 *  jsonb_populate_recordset, after checking every row has exactly this database's columns, then the same LOAD as the CSV
 *  restore, which checks the counts against the manifest. */
export const runRestoreJson = (t, doc, { force = false } = {}) => steps(t, [
  ['connect', () => t.exec(`set client_encoding = 'UTF8'`)],
  ['begin', () => t.exec('begin')],
  ['staging tables', () => staging(t, force)],
  ...TABLES.map(([table]) => [table, async () => {
    const want = (await columnsOf(t, table)).split(',').sort().join();
    const rows = doc.tables[table];
    if (rows.some((r) => r === null || typeof r !== 'object' || Object.keys(r).sort().join() !== want)) throw columnsDiffer(table);
    for (let i = 0; i < rows.length; i += 5000) { // one parameter per 5000 rows
      await t.exec(`insert into r_${table} select * from jsonb_populate_recordset(null::r_${table}, $1::jsonb)`, [JSON.stringify(rows.slice(i, i + 5000))]);
    }
  }]),
  ['manifest', () => t.exec(`insert into r_manifest select m."table", m.rows from jsonb_to_recordset($1::jsonb) m("table" text, rows bigint)`, [JSON.stringify(doc.manifest)])],
  ['load', () => t.exec(LOAD)],
  ['commit', () => t.exec('commit')],
]);

/** Rows of a CSV as COPY writes it: quoted fields may hold commas, doubled quotes and newlines. */
function parseCsv(text = '') {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// A planted file could carry terminal escapes or bidi marks to redraw the summary: show them as \uXXXX.
const visible = (s) => s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}`);

/** What the owner checks before a restore: when the backup was made, its rows per table and its HR emails. */
export function summarize(files) {
  const made = /^created_utc (.+)$/m.exec(files.get('VERSION.txt') ?? '')?.[1] ?? 'unknown';
  const commit = /^git_commit (.+)$/m.exec(files.get('VERSION.txt') ?? '')?.[1] ?? 'unknown';
  const [, ...counts] = parseCsv(files.get('manifest.csv'));
  const [head = [], ...people] = parseCsv(files.get('profiles.csv'));
  const email = head.indexOf('email'), role = head.indexOf('role');
  const hr = people.filter((p) => p[role] === 'hr').map((p) => `  ${p[email]}`);
  return [`Backup made: ${made}`, `Code commit: ${commit}`, ...counts.map(([table, n]) => `  ${table}: ${n} rows`), `HR profiles (${hr.length}):`, ...hr]
    .map(visible).join('\n');
}

/** The same check for a Drive backup (readDriveFolder's result). */
export function summarizeDrive(doc) {
  const hr = doc.tables.profiles.filter((p) => p.role === 'hr').map((p) => `  ${p.email}`);
  return [`Backup made: ${doc.taken_at}`, ...doc.manifest.map((m) => `  ${m.table}: ${m.rows} rows`), `HR profiles (${hr.length}):`, ...hr]
    .map((line) => visible(String(line))).join('\n');
}

/** Shows the summary and restores only if the answer is "yes". open() connects; nothing calls it otherwise.
 *  backup is the decrypted files (a Map, the older encrypted backup) or a Drive backup (readDriveFolder). */
export async function restoreFile(backup, { ask, print, open, force = false }) {
  const csv = backup instanceof Map;
  print(csv ? summarize(backup) : summarizeDrive(backup));
  if ((await ask('Type yes to restore this backup, anything else to stop: ')).trim() !== 'yes') return false;
  await runRestore(await open(), { force, drive: csv ? null : backup });
  return true;
}

const OPTIONS = {
  // shortcut: 'require' encrypts but does not verify the server certificate; switch to verify-full with Supabase's CA after the first real run.
  ssl: 'require', // an explicit option wins over any sslmode in a URL
  max: 1, // one connection, so begin ... commit hold
  onnotice: () => {},
};

/** The export's connection: backup_reader's session-pooler URL (BACKUP_DB_URL). */
export const connectUrl = (url) => postgres(url, OPTIONS);

/** The restore's connection, from the PG* environment variables. */
export const connect = (pass = process.env.PGPASSWORD) => postgres({
  host: process.env.PGHOST, port: process.env.PGPORT, database: process.env.PGDATABASE, user: process.env.PGUSER, pass, ...OPTIONS,
});

/** The production transport: COPY data streamed between the server and the in-memory files. */
export const pgTransport = (sql, files) => ({
  exec: (q, params) => (params ? sql.unsafe(q, params) : sql.unsafe(q)),
  async copyOut(q, file) {
    const chunks = [];
    for await (const chunk of await sql.unsafe(q).readable()) chunks.push(Buffer.from(chunk));
    files.set(file, Buffer.concat(chunks).toString('utf8'));
  },
  async copyIn(q, file) {
    if (!files.has(file)) throw new Error(`the backup has no ${file}`);
    // postgres.js 3.4.11 settles the COPY query with the stream, and only CommandComplete ends that stream. When the server
    // refuses the data after the last row, its error goes to query.reject (a no-op by then) and pipeline() waits forever.
    // So catch it there. tests/db/backup.test.js ("refuses the COPY data") hangs, and fails, if an upgrade changes this.
    const query = sql.unsafe(q);
    const refused = new Promise((_, fail) => { const reject = query.reject; query.reject = (e) => (fail(e), reject(e)); });
    const sent = query.writable().then((w) => pipeline(Readable.from([Buffer.from(files.get(file), 'utf8')]), w));
    await Promise.race([sent, refused]);
  },
  text: (file) => files.get(file),
});

/** "<what> failed at <step> (<code>)": the step and an error code only, never a message (it can name the host or user). */
export function failLine(what, e) {
  const code = typeof e?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(e.code) ? e.code : 'ERROR';
  return `${what} failed at ${e?.step ?? 'start'} (${code})`;
}

/** export.mjs's stderr line: step and code only (a connection error can name the host), except the table check's names. */
export const exportFailLine = (e) => (e?.code === 'TABLES_MISSING' ? `export failed at ${e.step}: ${e.message}` : failLine('export', e));

/** restore.mjs's error line. Key and file errors are plain messages; server errors and the column check say what to do;
 *  a connection error can name the host: code only. */
export const restoreFailLine = (e) => (e?.step === undefined ? `restore failed: ${e?.message}`
  : e instanceof postgres.PostgresError || e?.code === 'COLUMNS_DIFFER' ? `restore failed at ${e.step}: ${e.message}`
  : failLine('restore', e));
