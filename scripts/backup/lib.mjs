// The restore of the daily Google Drive backup (docs/CONTRACT.md section 13): every statement restore.mjs runs, in one place.
// It reads and checks the day folder in memory, then goes through a transport { exec(sql, params) -> rows }: postgres.js in
// production (pgTransport below), PGlite in tests/db/drive_backup.test.js.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import postgres from 'postgres';

// The tables the backup saves, and the key backup_page pages each by: private.backup_tables() in supabase/schema.sql (a test keeps them equal).
// Children first (T-141): the tables are read one after another, so each is read before the tables it points to, and a row
// added during the backup never points at a parent the backup missed. LOAD below inserts parents first.
export const TABLES = [['attendance_audit', 'id'], ['attendance', 'id'], ['checkins', 'id'], ['correction_requests', 'id'], ['holidays', 'id'], ['work_rules', 'effective_from'], ['leave_requests', 'id'], ['overtime_requests', 'id'], ['od_requests', 'id'], ['leave_adjustments', 'id'], ['permission_requests', 'id'], ['policies', 'key'], ['holiday_work_requests', 'id'], ['zone_people', 'id'], ['zones', 'id'], ['status_codes', 'code'], ['profiles', 'id'], ['departments', 'id']];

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
  delete from public.zone_people;  -- before the zones and profiles it points at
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
  insert into public.zone_people overriding system value select * from r_zone_people;  -- after the zones and profiles it points at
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
  perform setval(pg_get_serial_sequence('public.zone_people', 'id'), coalesce(max(id), 0) + 1, false) from public.zone_people;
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
                      ('checkins', (select count(*) from public.checkins)), ('zones', (select count(*) from public.zones)), ('zone_people', (select count(*) from public.zone_people)),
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
  if v_bad is not null then raise exception 'restore: row counts do not match the manifest (%)', v_bad; end if;
end $$`;

/** The table's columns in this database, comma separated, in order. */
const columnsOf = async (t, table) => (await t.exec(`select string_agg(column_name::text, ',' order by ordinal_position) as columns
    from information_schema.columns where table_schema = 'public' and table_name = '${table}'`))[0]?.columns;

const columnsDiffer = (table) => Object.assign(new Error(`the backup's columns for ${table} don't match this database; set it up with schema.sql and restore.mjs from the release in use on the backup's date, then run today's schema.sql`),
  { code: 'COLUMNS_DIFFER' });

/** The restore loads into these temp tables, then LOAD moves them in. */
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
  if (m?.format !== DRIVE_FORMAT || !Array.isArray(m.tables) || !m.tables.every((x) => Number.isSafeInteger(x?.parts) && x.parts >= 0 && Number.isSafeInteger(x.rows) && x.rows >= 0)) {
    throw new Error(`manifest.json is not an attendance backup (${DRIVE_FORMAT})`);
  }
  // Table names and keys come from TABLES, never from the file: the manifest must name exactly these, with these keys.
  const names = TABLES.map(([t]) => t);
  if (m.tables.map((x) => x.table).sort().join() !== [...names].sort().join() || TABLES.some(([t, key]) => m.tables.find((x) => x.table === t).key !== key)) {
    throw new Error("the backup's tables don't match this restore; use restore.mjs from the release that made the backup");
  }
  const listed = new Set(m.tables.flatMap((x) => Array.from({ length: x.parts }, (_, i) => `${x.table}-${i + 1}.json.gz`)));
  const stray = readdirSync(dir).find((f) => /^\w+-\d+\.json\.gz$/.test(f) && !listed.has(f));
  if (stray) throw new Error(`${visible(stray)} is not in the manifest: the folder mixes two backups`);
  const tables = {};
  const manifest = TABLES.map(([table, key]) => {
    const { rows: count, parts } = m.tables.find((x) => x.table === table);
    let rows = [];
    for (let n = 1; n <= parts; n++) {
      const part = `${table}-${n}.json.gz`;
      if (!existsSync(join(dir, part))) throw new Error(`${part} is missing: download the whole day folder again`);
      const got = JSON.parse(gunzipSync(readFileSync(join(dir, part))).toString('utf8'));
      if (!Array.isArray(got)) throw new Error(`${part} is not an attendance backup part`);
      rows = rows.concat(got); // a part is up to 50,000 rows: too many to spread into push()
    }
    if (rows.length !== count) throw new Error(`${table}: ${rows.length} rows, the manifest says ${count}`);
    tables[table] = rows;
    return { table, key, rows: count };
  });
  return { format: m.format, taken_at: m.taken_at, manifest, tables };
}

/** Loads a backup (readDriveFolder's result) in one transaction: each table's rows into its staging table with
 *  jsonb_populate_recordset, after checking every row has exactly this database's columns, then LOAD, which checks the
 *  counts against the manifest. A target that already has data is refused unless force is true. */
export const runRestore = (t, doc, { force = false } = {}) => steps(t, [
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

// A planted backup could carry terminal escapes or bidi marks to redraw the summary: show them as \uXXXX.
const visible = (s) => s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}`);

/** What the owner checks before a restore: when the backup was made, its rows per table and its HR emails. */
export function summarize(doc) {
  const hr = doc.tables.profiles.filter((p) => p.role === 'hr').map((p) => `  ${p.email}`);
  return [`Backup made: ${doc.taken_at}`, ...doc.manifest.map((m) => `  ${m.table}: ${m.rows} rows`), `HR profiles (${hr.length}):`, ...hr]
    .map((line) => visible(String(line))).join('\n');
}

/** Shows the summary and restores only if the answer is "yes". open() connects; nothing calls it otherwise. */
export async function restoreFile(backup, { ask, print, open, force = false }) {
  print(summarize(backup));
  if ((await ask('Type yes to restore this backup, anything else to stop: ')).trim() !== 'yes') return false;
  await runRestore(await open(), backup, { force });
  return true;
}

const OPTIONS = {
  // shortcut: 'require' encrypts but does not verify the server certificate; switch to verify-full with Supabase's CA after the first real run.
  ssl: 'require', // an explicit option wins over any sslmode in a URL
  max: 1, // one connection, so begin ... commit hold
  onnotice: () => {},
};

/** The restore's connection: the new project's database URL, typed by the owner at restore time. */
export const connectUrl = (url) => postgres(url, OPTIONS);

/** The production transport. */
export const pgTransport = (sql) => ({ exec: (q, params) => (params ? sql.unsafe(q, params) : sql.unsafe(q)) });

/** "<what> failed at <step> (<code>)": the step and an error code only, never a message (it can name the host or user). */
export function failLine(what, e) {
  const code = typeof e?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(e.code) ? e.code : 'ERROR';
  return `${what} failed at ${e?.step ?? 'start'} (${code})`;
}

/** restore.mjs's error line. Folder problems are plain messages; server errors and the column check say what to do;
 *  a connection error can name the host: code only. */
export const restoreFailLine = (e) => (e?.step === undefined ? `restore failed: ${e?.message}`
  : e instanceof postgres.PostgresError || e?.code === 'COLUMNS_DIFFER' ? `restore failed at ${e.step}: ${e.message}`
  : failLine('restore', e));
