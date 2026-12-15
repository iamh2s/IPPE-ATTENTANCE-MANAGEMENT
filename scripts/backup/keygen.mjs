// One-time key pair for the encrypted backup (docs/CONTRACT.md section 13): node scripts/backup/keygen.mjs [outDir]
// Node built-ins only: it runs without npm ci. Asks twice (not echoed) for a passphrase, then writes an RSA-4096 pair:
//   <outDir, default the home folder>/ippe-backup-private-key.pem   encrypted PKCS#8; keep it and the passphrase offline
//   scripts/backup/backup-public-key.pem                             commit this one; export.mjs encrypts for it
// Refuses an outDir inside the repository (it sits in a synced folder) and never overwrites a key file.
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askHidden } from './prompt.mjs';
import { makeKeyPair } from './seal.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const PUBLIC = fileURLToPath(new URL('./backup-public-key.pem', import.meta.url));
const outDir = resolve(process.argv[2] ?? homedir());
const PRIVATE = join(outDir, 'ippe-backup-private-key.pem');
const stop = (message) => { console.error(message); process.exit(1); };

const rel = relative(REPO, outDir);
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
