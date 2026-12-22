// Restore the daily Google Drive backup (docs/CONTRACT.md section 13), as postgres into a new project after supabase/schema.sql:
//   node scripts/backup/restore.mjs <ippe-attendance-YYYY-MM-DD folder> [--force]
// The folder is the day's folder from Drive, downloaded and unzipped. It reads and checks the whole backup in memory first,
// shows its date, rows per table and HR emails, and goes on only if you type yes (a planted backup is well formed, so a
// person must look). Then it asks for the new project's database URL (not echoed) and loads everything in one transaction.
import { existsSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { connectUrl, pgTransport, readDriveFolder, restoreFile, restoreFailLine } from './lib.mjs';
import { askHidden, askLine } from './prompt.mjs';

let args = null;
try {
  args = parseArgs({ allowPositionals: true, options: { force: { type: 'boolean', default: false } } });
} catch {}
const [dir] = args?.positionals ?? [];
if (args?.positionals.length !== 1 || !existsSync(dir) || !statSync(dir).isDirectory()) {
  console.error('Usage: node scripts/backup/restore.mjs <day folder from Google Drive, unzipped> [--force]');
  process.exit(1);
}

let sql;
try {
  const backup = readDriveFolder(dir); // read and check the backup before touching the database
  const done = await restoreFile(backup, {
    ask: askLine,
    print: (text) => console.log(text),
    force: args.values.force,
    open: async () => pgTransport(sql = connectUrl(await askHidden('Database URL of the new project (postgresql://...): '))),
  });
  if (done) console.log('Restore complete.');
  else { process.exitCode = 1; console.error('Restore cancelled: nothing was written.'); }
} catch (e) {
  process.exitCode = 1;
  console.error(restoreFailLine(e));
} finally {
  await sql?.end({ timeout: 5 }).catch(() => {});
}
