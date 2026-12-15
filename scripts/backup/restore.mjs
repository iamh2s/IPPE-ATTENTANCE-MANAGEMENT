// Restore a backup (docs/CONTRACT.md section 13):
//   node scripts/backup/restore.mjs <ippe-attendance-YYYY-MM-DD.bin> --key <ippe-backup-private-key.pem> [--force]
// Run as postgres against a new project after supabase/schema.sql. Asks for the key's passphrase, decrypts and checks the
// file in memory, shows its date, rows per table and HR emails, and goes on only if you type yes (a planted file is
// well formed, so a person must look). Then it connects from PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE (asking for
// the password, not echoed, if PGPASSWORD is unset). One transaction: all or nothing.
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { connect, pgTransport, restoreFile, failLine } from './lib.mjs';
import { askHidden, askLine } from './prompt.mjs';
import { loadPrivateKey, unpack } from './seal.mjs';

let args = null;
try {
  args = parseArgs({ allowPositionals: true, options: { key: { type: 'string' }, force: { type: 'boolean', default: false } } });
} catch {}
const [file] = args?.positionals ?? [];
if (args?.positionals.length !== 1 || !args.values.key || !existsSync(file) || !existsSync(args.values.key)) {
  console.error('Usage: node scripts/backup/restore.mjs <backup .bin file> --key <private key .pem> [--force]');
  process.exit(1);
}

let sql;
try {
  const key = loadPrivateKey(readFileSync(args.values.key), await askHidden('Passphrase for the private key: '));
  const files = unpack(readFileSync(file), key); // decrypt and check before touching the database
  const done = await restoreFile(files, {
    ask: askLine,
    print: (text) => console.log(text),
    force: args.values.force,
    open: async () => pgTransport(sql = connect(process.env.PGPASSWORD ?? await askHidden('Database password: ')), files),
  });
  if (done) console.log('Restore complete.');
  else { process.exitCode = 1; console.error('Restore cancelled: nothing was written.'); }
} catch (e) {
  process.exitCode = 1;
  // Key and file errors are plain messages; server errors say what to do; a connection error can name the host: code only.
  console.error(e?.step === undefined ? `restore failed: ${e?.message}`
    : e instanceof postgres.PostgresError ? `restore failed at ${e.step}: ${e.message}` : failLine('restore', e));
} finally {
  await sql?.end({ timeout: 5 }).catch(() => {});
}
