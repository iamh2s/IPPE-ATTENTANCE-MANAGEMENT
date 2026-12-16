// One-time key pair for the encrypted backup (docs/CONTRACT.md section 13): node scripts/backup/keygen.mjs [outDir]
// Node built-ins only: it runs without npm ci. Asks twice (not echoed) for a passphrase, then writes an RSA-4096 pair:
//   <outDir, default the home folder>/ippe-backup-private-key.pem   encrypted PKCS#8; keep it and the passphrase offline
//   scripts/backup/backup-public-key.pem                             commit this one; export.mjs encrypts for it
// Refuses an outDir inside the repository (it sits in a synced folder) and never overwrites a key file.
// node scripts/backup/keygen.mjs --check [keyfile]: asks for the passphrase (from paper) and says whether it opens the
// key file, by default <home>/ippe-backup-private-key.pem. It only reads.
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { askHidden } from './prompt.mjs';
import { checkKeyFile, makeKeyPair } from './seal.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const PUBLIC = fileURLToPath(new URL('./backup-public-key.pem', import.meta.url));
const KEY_NAME = 'ippe-backup-private-key.pem';
const stop = (message) => { console.error(message); process.exit(1); };

let args = null;
try { args = parseArgs({ allowPositionals: true, options: { check: { type: 'boolean', default: false } } }); } catch {}
if (!args || args.positionals.length > 1) {
  stop('Usage: node scripts/backup/keygen.mjs [folder]\n   or: node scripts/backup/keygen.mjs --check [key file]');
}
const [where] = args.positionals;

if (args.values.check) {
  try {
    const { ok, line } = await checkKeyFile(resolve(where ?? join(homedir(), KEY_NAME)), askHidden);
    console.log(line);
    process.exitCode = ok ? 0 : 1;
  } catch (e) {
    stop(e.message);
  }
} else {
  const outDir = resolve(where ?? homedir());
  const PRIVATE = join(outDir, KEY_NAME);
  if (!existsSync(outDir)) stop(`No folder at ${outDir}`);
  // Real paths, so a junction, link or 8.3 short name cannot lead into the repository (a synced folder).
  const rel = relative(realpathSync.native(REPO), realpathSync.native(outDir));
  if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))) {
    stop('Write the private key outside the repository, e.g.: node scripts/backup/keygen.mjs D:\\backup-keys');
  }
  for (const f of [PRIVATE, PUBLIC]) if (existsSync(f)) stop(`${f} already exists: keygen never overwrites a key.`);

  try {
    const passphrase = await askHidden('Generate the passphrase in your password manager (at least 16 characters), then paste it here: ');
    if (passphrase !== await askHidden('Paste it again: ')) stop('The two passphrases differ.');
    const { publicKey, privateKey } = makeKeyPair(passphrase);
    writeFileSync(PRIVATE, privateKey, { flag: 'wx', mode: 0o600 });
    writeFileSync(PUBLIC, publicKey, { flag: 'wx' });
    console.log(PRIVATE);
    console.log(PUBLIC);
  } catch (e) {
    stop(`keygen failed: ${e.message}`);
  }
}
