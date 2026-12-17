// Nightly backup export (docs/CONTRACT.md section 13): node scripts/backup/export.mjs [--public-key <pem>]
// Connects with BACKUP_DB_URL (backup_reader's session-pooler URL), reads every table in TABLES (lib.mjs) and the manifest from one snapshot
// into memory, and writes exactly one file into the cwd: ippe-attendance-YYYY-MM-DD.bin (UTC), encrypted for
// backup-public-key.pem. No plaintext touches the disk. Exit 0 and no output only when that file is complete;
// otherwise exit 1 and one line on stderr naming the step and an error code (or the tables it would leave out), never the
// URL, host, user or data.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connectUrl, pgTransport, runExport, exportFailLine } from './lib.mjs';
import { checkPublicKey, versionText, writeBackup } from './seal.mjs';

const step = (name, run) => { try { return run(); } catch (e) { if (e && typeof e === 'object') e.step ??= name; throw e; } };
let sql;
try {
  const now = new Date();
  const { values } = step('config', () => parseArgs({ options: { 'public-key': { type: 'string' } } }));
  const url = process.env.BACKUP_DB_URL;
  if (!url) throw Object.assign(new Error('BACKUP_DB_URL is not set'), { step: 'config', code: 'NO_BACKUP_DB_URL' });
  const publicKey = step('public key', () => {
    const pem = readFileSync(values['public-key'] ?? fileURLToPath(new URL('./backup-public-key.pem', import.meta.url)), 'utf8');
    checkPublicKey(pem);
    return pem;
  });
  sql = connectUrl(url);
  const files = new Map();
  await runExport(pgTransport(sql, files));
  files.set('VERSION.txt', versionText(now));
  step('write', () => writeBackup(process.cwd(), files, publicKey, now));
} catch (e) {
  process.exitCode = 1;
  process.stderr.write(exportFailLine(e) + '\n');
} finally {
  await sql?.end({ timeout: 5 }).catch(() => {});
}
