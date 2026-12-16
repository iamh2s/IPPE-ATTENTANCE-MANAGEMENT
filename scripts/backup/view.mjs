// Opens a backup file into CSV files Excel reads, to look at the data. Read only: no database, no network.
//   node scripts/backup/view.mjs <backup .bin> --key <private key .pem> --out <new folder>
// Asks for the key's passphrase, decrypts and checks every file, and only then creates the folder.
// Node built-ins plus seal.mjs and prompt.mjs only, so it runs on a fresh checkout without npm ci.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { askHidden } from './prompt.mjs';
import { loadPrivateKey, unpack } from './seal.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const ONEDRIVE = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'];
const NAME = /^(?:[a-z0-9_]+\.csv|VERSION\.txt)$/; // a planted name like ../x.csv must not leave the folder
// Excel runs a cell that starts with one of these as a formula (CSV injection); the full-width forms too.
const FORMULA = /^[=+\-@\t\r＝＋－＠]/;

// A planted file could carry terminal escapes or bidi marks: show them as \uXXXX.
const visible = (s) => s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}`);

// The real path of the nearest folder that exists, plus the rest: a link or short name can't hide where files land.
function real(path) {
  let p = resolve(path);
  const rest = [];
  while (!existsSync(p) && dirname(p) !== p) { rest.unshift(basename(p)); p = dirname(p); }
  return join(realpathSync.native(p), ...rest);
}
// relative() compares case-blind on Windows, as its paths are.
function inside(path, folder) {
  const r = relative(folder, path);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/** The folder to write to, as an absolute path. Refused inside this repo or OneDrive (both get copied elsewhere), or when it holds anything. */
export function checkOut(out, env = process.env) {
  if (!out) throw new Error('--out is required: a new folder for the CSV files, outside this repo and OneDrive');
  const where = real(out);
  if (inside(where, real(REPO))) throw new Error(`--out ${out} is inside this repo, where the files could be committed or synced; choose a folder outside it`);
  for (const name of ONEDRIVE) {
    if (env[name] && inside(where, real(env[name]))) throw new Error(`--out ${out} is inside OneDrive (${name}), which would upload the files; choose a folder outside it`);
  }
  if (existsSync(where)) {
    if (!statSync(where).isDirectory()) throw new Error(`--out ${out} is a file, not a folder`);
    if (readdirSync(where).length) throw new Error(`--out ${out} is not empty; give a new or empty folder`);
  }
  return resolve(out);
}

// Reads COPY's CSV, keeping null (an empty unquoted cell) apart from '' (""). Not lib.mjs's parseCsv: lib.mjs loads postgres.
function parseCsv(text, name) {
  const rows = [];
  let row = [], cell = '', quoted = false, open = false;
  const end = () => { row.push(quoted || cell ? cell : null); cell = ''; quoted = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (open) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else open = false;
    } else if (c === '"') open = quoted = true;
    else if (c === ',') end();
    else if (c === '\n') { end(); rows.push(row); row = []; }
    else if (c !== '\r') cell += c;
  }
  if (open) throw new Error(`${visible(name)} is damaged: a quoted value never ends`);
  if (cell || quoted || row.length) { end(); rows.push(row); }
  return rows;
}

function excelCell(value) {
  if (value === null) return '';
  const s = FORMULA.test(value) ? `'${value}` : value;
  return s === '' || /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
// The BOM tells Excel the file is UTF-8, so Tamil and Hindi names show as written.
const toExcel = (rows) => `\uFEFF${rows.map((row) => `${row.map(excelCell).join(',')}\n`).join('')}`;

/** PowerShell's line to delete the folder; every quote PowerShell knows (' and the curly ones) is doubled inside '...'. */
export const deleteCommand = (folder) => `Remove-Item -Recurse -Force '${folder.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;

/** Command Prompt's line to delete the folder, or null when the path holds a character cmd reads specially (" % ^ & | < >). */
export const cmdDeleteCommand = (folder) => (/["%^&|<>]/.test(folder) ? null : `rmdir /s /q "${folder}"`);

/** Decrypts and checks the backup, then writes each CSV, Excel-safe, and VERSION.txt into a new folder.
 *  Returns the manifest's counts, the rows actually written per table, and a warning for each difference between the two. */
export function view(bin, keyPem, passphrase, out, env = process.env) {
  const files = unpack(bin, loadPrivateKey(keyPem, passphrase));
  const odd = [...files.keys()].find((name) => !NAME.test(name));
  if (odd !== undefined) throw new Error(`the backup holds a file this viewer does not open: ${visible(JSON.stringify(odd))}`);
  const written = [];
  const texts = [...files].map(([name, text]) => {
    if (!name.endsWith('.csv')) return [name, text];
    const rows = parseCsv(text, name);
    if (name !== 'manifest.csv') written.push([name.slice(0, -4), String(Math.max(rows.length - 1, 0))]);
    return [name, toExcel(rows)];
  });
  const folder = checkOut(out, env); // again: the folder may have changed while the passphrase was typed
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of texts) writeFileSync(join(folder, name), text, { flag: 'wx' });
  const [, ...counts] = parseCsv(files.get('manifest.csv'), 'manifest.csv');
  const warnings = [];
  const have = new Map(written);
  for (const [table, n] of counts) {
    if (!have.has(table)) warnings.push(`the manifest lists ${table} (${n} rows) but the backup has no file for it`);
    else if (have.get(table) !== n) warnings.push(`${table}: ${have.get(table)} rows were written but the manifest says ${n}`);
  }
  const listed = new Set(counts.map(([table]) => table));
  for (const [table, n] of written) if (!listed.has(table)) warnings.push(`${table} has ${n} rows but the manifest does not list it`);
  return { folder, counts, written, warnings };
}

async function main() {
  const { values: { key, out }, positionals } = parseArgs({ options: { key: { type: 'string' }, out: { type: 'string' } }, allowPositionals: true });
  if (positionals.length !== 1 || !key) throw new Error('usage: node scripts/backup/view.mjs <backup .bin> --key <private key .pem> --out <new folder>');
  checkOut(out); // before the passphrase, so a refused folder costs no typing
  const bin = readFileSync(positionals[0]), pem = readFileSync(key);
  const { folder, written, warnings } = view(bin, pem, await askHidden('Passphrase for the private key: '), out);
  console.log('Rows written per table:');
  for (const [table, n] of written) console.log(visible(`  ${table}: ${n}`));
  for (const w of warnings) console.log(visible(`WARNING: ${w}. Do not rely on this backup until you know why.`));
  console.log(`\nThe files are in ${folder}`);
  console.log('These files hold personal data in plain text. Delete the folder when you are done:');
  console.log(`PowerShell:      ${deleteCommand(folder)}`);
  const cmd = cmdDeleteCommand(folder);
  console.log(cmd ? `Command Prompt:  ${cmd}` : 'Command Prompt: this folder name has a character it reads specially, so delete the folder from File Explorer or PowerShell.');
}

const same = (a, b) => relative(a, b) === '';
if (process.argv[1] && same(realpathSync(process.argv[1]), fileURLToPath(import.meta.url))) {
  main().catch((e) => { console.error(`view failed: ${e.message}`); process.exitCode = 1; });
}
