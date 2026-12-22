// Restore a backup (docs/CONTRACT.md section 13), as postgres into a new project after supabase/schema.sql:
//   node scripts/backup/restore.mjs <ippe-attendance-YYYY-MM-DD folder> [--force]     the daily Google Drive backup, downloaded and unzipped
//   node scripts/backup/restore.mjs <ippe-attendance-YYYY-MM-DD.bin> --key <ippe-backup-private-key.pem> [--force]   the older encrypted file
// Reads and checks the whole backup in memory first (a .bin is decrypted with the key's passphrase), shows its date, rows per
// table and HR emails, and goes on only if you type yes (a planted backup is well formed, so a person must look). Then it
// connects: for a folder, to the database URL you paste (not echoed); for a .bin, from PGHOST, PGPORT, PGUSER, PGPASSWORD,
// PGDATABASE (asking for the password, not echoed, if PGPASSWORD is unset). One transaction: all or nothing.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { connect, connectUrl, pgTransport, readDriveFolder, restoreFile, restoreFailLine } from './lib.mjs';
import { askHidden, askLine } from './prompt.mjs';
import { loadPrivateKey, unpack } from './seal.mjs';

let args = null;
try {
  args = parseArgs({ allowPositionals: true, options: { key: { type: 'string' }, force: { type: 'boolean', default: false } } });
} catch {}
const [file] = args?.positionals ?? [];
const drive = args?.positionals.length === 1 && existsSync(file) && statSync(file).isDirectory();
if (args?.positionals.length !== 1 || !existsSync(file) || (!drive && (!args.values.key || !existsSync(args.values.key)))) {
  console.error('Usage: node scripts/backup/restore.mjs <day folder from Google Drive, unzipped> [--force]');
  console.error('   or: node scripts/backup/restore.mjs <backup .bin file> --key <private key .pem> [--force]');
  process.exit(1);
}

let sql;
try {
  // read and check the backup before touching the database
  const backup = drive ? readDriveFolder(file)
    : unpack(readFileSync(file), loadPrivateKey(readFileSync(args.values.key), await askHidden('Passphrase for the private key: ')));
  const done = await restoreFile(backup, {
    ask: askLine,
    print: (text) => console.log(text),
    force: args.values.force,
    open: async () => pgTransport(sql = drive ? connectUrl(await askHidden('Database URL of the new project (postgresql://...): ')) : connect(process.env.PGPASSWORD ?? await askHidden('Database password: ')), drive ? new Map() : backup),
  });
  if (done) console.log('Restore complete.');
  else { process.exitCode = 1; console.error('Restore cancelled: nothing was written.'); }
} catch (e) {
  process.exitCode = 1;
  console.error(restoreFailLine(e));
} finally {
  await sql?.end({ timeout: 5 }).catch(() => {});
}
