// The encrypted backup file, format ippe-backup-1 (docs/CONTRACT.md section 13). node:crypto and node:zlib only.
//
//   offset 0   8 bytes   magic "IPPEBKUP"
//          8   1 byte    file version (1)
//          9   2 bytes   wrapped key length n, big-endian (512 for RSA-4096)
//         11   n bytes   the AES key, wrapped with RSA-OAEP (SHA-256) for backup-public-key.pem
//       11+n  12 bytes   AES-256-GCM IV (random)
//       23+n  16 bytes   GCM tag; every byte before it is the GCM additional data, so the header is authenticated too
//       39+n  rest       ciphertext of gzip(JSON {format: 'ippe-backup-1', files: {name: utf8 text}})
//
// The writer (GitHub Actions) holds only the public key, so nothing it holds can decrypt a backup.
// shortcut: anyone with the public key can also make a valid file, so the tag catches damage, not forgery (restore.mjs
// shows a summary and asks a person to confirm);
// add a signature if write access to the backup repo is ever held by someone who should not be able to plant a backup.
import { constants, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync,
  privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const FORMAT = 'ippe-backup-1';
const MAGIC = Buffer.from('IPPEBKUP', 'ascii');
const VERSION = 1;
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
const REQUIRED = ['profiles.csv', 'status_codes.csv', 'attendance.csv', 'attendance_audit.csv', 'manifest.csv'];
const MAX_BUNDLE = 512 * 1024 * 1024; // gunzip stops here rather than filling memory

const DAMAGED = 'the backup file is damaged or was changed';
const fail = (message) => { throw new Error(message); };

export const MIN_PASSPHRASE = 16; // the PKCS#8 key derivation is cheap, so length is the real protection

/** A new RSA-4096 pair: public key as SPKI PEM, private key as PKCS#8 PEM encrypted with aes-256-cbc and the passphrase. */
export function makeKeyPair(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) fail(`the passphrase needs at least ${MIN_PASSPHRASE} characters`);
  return generateKeyPairSync('rsa', {
    modulusLength: 4096,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  });
}

/** The public key as a KeyObject; refuses anything but RSA of at least 4096 bits. */
export function checkPublicKey(pem) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 4096) {
    fail('the public key must be RSA with at least 4096 bits');
  }
  return key;
}

export function loadPrivateKey(pem, passphrase) {
  try { return createPrivateKey({ key: pem, format: 'pem', passphrase }); } catch {
    return fail('cannot open the private key: wrong passphrase, or not a key file');
  }
}

/** keygen --check: true only if the passphrase opens this encrypted RSA-4096 key and every part of the key agrees. */
export function opensKey(pem, passphrase) {
  if (!String(pem).includes('-----BEGIN ENCRYPTED PRIVATE KEY-----')) return false; // a plain key "opens" with any passphrase
  try {
    const key = createPrivateKey({ key: pem, format: 'pem', passphrase });
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 4096) return false;
    // OpenSSL loads a key with a damaged modulus, and quietly works around a damaged d, p, q or CRT value: check them all.
    const jwk = key.export({ format: 'jwk' });
    const [n, e, d, p, q, dp, dq, qi] = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi']
      .map((k) => BigInt(`0x${Buffer.from(jwk[k], 'base64url').toString('hex')}`));
    const one = (a, m) => a % m === 1n;
    return p * q === n && one(e * d, p - 1n) && one(e * d, q - 1n) && one(e * dp, p - 1n) && one(e * dq, q - 1n) && one(qi * q, p);
  } catch {
    return false;
  }
}

/** keygen --check on a file: reads it (and nothing else), asks once, and says OK or NO. The passphrase is never returned. */
export async function checkKeyFile(path, ask) {
  let pem;
  try { pem = readFileSync(path, 'utf8'); } catch (e) {
    throw new Error(e?.code === 'ENOENT' ? `No key file at ${path}` : `Cannot read ${path} (${e?.code ?? 'ERROR'})`);
  }
  return opensKey(pem, await ask('Type the passphrase from paper: '))
    ? { ok: true, line: 'OK: this passphrase opens the private key.' }
    : { ok: false, line: 'NO: this passphrase does not open the private key.' };
}

/** Encrypts bytes into the file layout above. */
export function seal(plain, publicKeyPem) {
  const pub = checkPublicKey(publicKeyPem);
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const wrapped = publicEncrypt({ key: pub, ...OAEP }, key);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(wrapped.length);
  const head = Buffer.concat([MAGIC, Buffer.from([VERSION]), length, wrapped, iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(head);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([head, cipher.getAuthTag(), body]);
}

/** Decrypts a sealed file, or throws one of four plain messages. */
export function open(file, privateKey) {
  if (file.length < 11 || !file.subarray(0, 8).equals(MAGIC)) fail('not an ippe backup file');
  if (file[8] !== VERSION) fail(`unsupported backup version ${file[8]}`);
  const ivAt = 11 + file.readUInt16BE(9);
  const tagAt = ivAt + 12;
  const bodyAt = tagAt + 16;
  if (file.length < bodyAt) fail(DAMAGED);
  let key;
  try { key = privateDecrypt({ key: privateKey, ...OAEP }, file.subarray(11, ivAt)); } catch {
    fail('the backup file does not match this key, or is damaged');
  }
  if (key.length !== 32) fail(DAMAGED);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(ivAt, tagAt), { authTagLength: 16 });
    decipher.setAAD(file.subarray(0, tagAt));
    decipher.setAuthTag(file.subarray(tagAt, bodyAt));
    return Buffer.concat([decipher.update(file.subarray(bodyAt)), decipher.final()]);
  } catch {
    return fail(DAMAGED);
  }
}

/** Map of file name -> text  ->  encrypted file bytes. */
export const pack = (files, publicKeyPem) =>
  seal(gzipSync(JSON.stringify({ format: FORMAT, files: Object.fromEntries(files) })), publicKeyPem);

/** Encrypted file bytes  ->  Map of file name -> text, after checking the bundle's format and files. */
export function unpack(file, privateKey) {
  const plain = open(file, privateKey);
  let bundle;
  try { bundle = JSON.parse(gunzipSync(plain, { maxOutputLength: MAX_BUNDLE }).toString('utf8')); } catch { bundle = null; }
  if (bundle?.format !== FORMAT || typeof bundle.files !== 'object' || bundle.files === null) fail(`not an ${FORMAT} bundle`);
  for (const name of REQUIRED) if (typeof bundle.files[name] !== 'string') fail(`the backup has no ${name}`);
  return new Map(Object.entries(bundle.files).filter(([, text]) => typeof text === 'string'));
}

/** VERSION.txt: what made this backup. CODE_REF is the pinned commit of this repo the job ran; GITHUB_SHA would name the backup repo's. */
export const versionText = (now, commit = process.env.CODE_REF) =>
  `format ${FORMAT}\ncreated_utc ${now.toISOString()}\ngit_commit ${commit || 'unknown'}\n`;

/** Writes the one backup file, ippe-attendance-YYYY-MM-DD.bin (UTC date), into dir. Never overwrites. Returns its name. */
export function writeBackup(dir, files, publicKeyPem, now = new Date()) {
  const name = `ippe-attendance-${now.toISOString().slice(0, 10)}.bin`;
  writeFileSync(join(dir, name), pack(files, publicKeyPem), { flag: 'wx' });
  return name;
}
