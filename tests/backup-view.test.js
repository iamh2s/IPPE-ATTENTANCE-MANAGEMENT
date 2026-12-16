// scripts/backup/view.mjs: a backup file opened into Excel-safe CSV files to look at, read only. No database.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeKeyPair, writeBackup } from '../scripts/backup/seal.mjs';
import { cmdDeleteCommand, deleteCommand, view } from '../scripts/backup/view.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const VIEW = fileURLToPath(new URL('../scripts/backup/view.mjs', import.meta.url));
const PASS = 'correct horse battery staple';
let root, keys, keyFile, made = 0;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'backup-view-'));
  keys = makeKeyPair(PASS);
  writeFileSync(keyFile = join(root, 'private.pem'), keys.privateKey);
});
after(() => rmSync(root, { recursive: true, force: true }));

/** A backup file made the way the nightly job makes one, in a folder of its own. */
function backupFile(files) {
  const dir = join(root, `bin-${made++}`);
  mkdirSync(dir);
  return join(dir, writeBackup(dir, Object.entries(files), keys.publicKey));
}
const open = (files, out, passphrase = PASS) => view(readFileSync(backupFile(files)), keys.privateKey, passphrase, out);

// COPY's CSV: an empty unquoted cell is null, "" an empty string; a value with a comma, quote or newline is quoted.
const OLD = {
  'profiles.csv': 'id,full_name,email,phone,role,user_id\n'
    + 'a1,முருகன் செல்வம்,murugan@example.com,+91 98400 12345,employee,\n'
    + 'b2,राजेश कुमार,rajesh@example.com,"",supervisor,\n'
    + 'c3,"Rao, ""Chinna"" Anand",anand@example.com,,hr,\n',
  'status_codes.csv': 'code,label\nP,Present\nA,Absent\n',
  'attendance.csv': 'id,employee_id,att_date,status\n1,a1,2026-11-02,P\n',
  'attendance_audit.csv': 'id,changed_at,old_row,new_row\n1,2026-11-02 10:00:00+00,,"{""status"": ""P""}"\n',
  'manifest.csv': 'table,row_count\nprofiles,3\nstatus_codes,2\nattendance,1\nattendance_audit,1\n',
};
const CSV = {
  ...OLD,
  'zones.csv': 'id,name,lat,lng,radius_m,scope,active,created_by\n1,Head office,12.9716,77.5946,150,everyone,t,c3\n',
  'checkins.csv': 'id,employee_id,att_date,check_in,in_zone_id\n1,a1,2026-11-02,2026-11-02 03:31:00+00,1\n',
  'correction_requests.csv': 'id,employee_id,field,reason,status\n1,a1,check_out,"Phone died, back by ""1:30""\nsorry",pending\n',
  'manifest.csv': 'table,row_count\nprofiles,3\nstatus_codes,2\nattendance,1\nattendance_audit,1\nzones,1\ncheckins,1\ncorrection_requests,1\n',
};
const VERSION = 'format ippe-backup-1\ncreated_utc 2026-12-16T00:30:00.000Z\ngit_commit c062925\n';

test('a 7-table backup opens into one Excel-safe CSV per table and VERSION.txt, every value as it was', () => {
  const out = join(root, 'new');
  const { folder, counts } = open({ ...CSV, 'VERSION.txt': VERSION }, out);
  assert.equal(folder, out);
  assert.deepEqual(readdirSync(out).sort(), [...Object.keys(CSV), 'VERSION.txt'].sort());
  assert.deepEqual([...readFileSync(join(out, 'profiles.csv')).subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a UTF-8 BOM, so Excel shows Tamil and Hindi names');
  // Byte for byte, so every parsed cell is too: the quoted reason with commas, quotes and a newline, null vs "", the names.
  for (const [name, text] of Object.entries(CSV)) {
    const want = name === 'profiles.csv' ? text.replace('+91 98400 12345', "'+91 98400 12345") : text;
    assert.equal(readFileSync(join(out, name), 'utf8'), `\uFEFF${want}`, name);
  }
  assert.equal(readFileSync(join(out, 'VERSION.txt'), 'utf8'), VERSION);
  assert.deepEqual(counts, [['profiles', '3'], ['status_codes', '2'], ['attendance', '1'], ['attendance_audit', '1'],
    ['zones', '1'], ['checkins', '1'], ['correction_requests', '1']]);
});

test('an old 4-table backup without VERSION.txt opens too, into an existing empty folder', () => {
  const out = join(root, 'old');
  mkdirSync(out);
  open(OLD, out);
  assert.deepEqual(readdirSync(out).sort(), Object.keys(OLD).sort());
});

test('a cell Excel would run as a formula gets a leading apostrophe; plain text and every other value stay as they were', () => {
  const out = join(root, 'formulas');
  open({
    ...OLD,
    'profiles.csv': 'id,full_name,phone,note\n'
      + '1,=1+1,+91 98400 12345,Plain text\n'
      + '2,@SUM(A1:A2),-2+3,a=b\n'
      + '3,\ttab first,"\rcr first",＝1+1\n'
      + "4,+cmd|' /C calc'!A0,,\"\"\n",
  }, out);
  assert.equal(readFileSync(join(out, 'profiles.csv'), 'utf8'), '\uFEFFid,full_name,phone,note\n'
    + "1,'=1+1,'+91 98400 12345,Plain text\n"
    + "2,'@SUM(A1:A2),'-2+3,a=b\n"
    + "3,'\ttab first,\"'\rcr first\",'＝1+1\n"
    + "4,'+cmd|' /C calc'!A0,,\"\"\n");
});

test('a wrong passphrase stops it before the folder exists', () => {
  const out = join(root, 'wrong');
  assert.throws(() => open(CSV, out, 'not the right passphrase'), /wrong passphrase/);
  assert.equal(existsSync(out), false);
});

test('a planted backup with a file name that leaves the folder, or a broken CSV, writes nothing', () => {
  const out = join(root, 'planted');
  assert.throws(() => open({ ...CSV, '../escape.csv': 'x\n' }, out), /does not open: "\.\.\/escape\.csv"/);
  assert.throws(() => open({ ...CSV, 'zones.csv': 'id,name\n1,"never closed\n' }, out), /zones\.csv is damaged/);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(join(root, 'escape.csv')), false);
});

const run = (out, env = process.env) =>
  spawnSync(process.execPath, [VIEW, backupFile(CSV), '--key', keyFile, ...(out ? ['--out', out] : [])], { env, encoding: 'utf8' });
function refused(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.doesNotMatch(result.stderr, /Passphrase/, 'refused before it asks for the passphrase');
}

test('refuses, writing nothing, with no --out, or an --out inside this repo or OneDrive', () => {
  refused(run(), /--out is required/);
  const inRepo = join(REPO, `view-test-${process.pid}`);
  refused(run(inRepo), /inside this repo/);
  assert.equal(existsSync(inRepo), false);
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    // A folder that doesn't exist yet keeps the case it is given: upper case, so on Windows only a case-blind compare matches.
    const cloud = join(root, `cloud-${name}`), out = join(cloud, 'view');
    refused(run(out, { ...process.env, [name]: process.platform === 'win32' ? cloud.toUpperCase() : cloud }), new RegExp(`inside OneDrive \\(${name}\\)`));
    assert.equal(existsSync(out), false);
  }
});

test('refuses a folder that is not empty, or a file, leaving it as it was; view() checks again after the passphrase', () => {
  const full = join(root, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'keep.txt'), 'mine');
  refused(run(full), /not empty/);
  assert.throws(() => open(CSV, full), /not empty/);
  refused(run(join(full, 'keep.txt')), /not a folder/);
  assert.deepEqual(readdirSync(full), ['keep.txt']);
  assert.equal(readFileSync(join(full, 'keep.txt'), 'utf8'), 'mine');
});

test('the delete line quotes the folder for PowerShell, doubling an apostrophe', () => {
  assert.equal(deleteCommand("C:\\Users\\O'Brien\\backup-view"), "Remove-Item -Recurse -Force 'C:\\Users\\O''Brien\\backup-view'");
});

test('the PowerShell delete line doubles every quote character PowerShell recognises, curly ones included', () => {
  assert.equal(deleteCommand('C:\\Users\\O\u2019Brien\\x'), "Remove-Item -Recurse -Force 'C:\\Users\\O\u2019\u2019Brien\\x'");
  assert.equal(deleteCommand('a\u2018b\u201ac\u201bd'), "Remove-Item -Recurse -Force 'a\u2018\u2018b\u201a\u201ac\u201b\u201bd'");
  const { folder } = open({ ...CSV, 'VERSION.txt': VERSION }, join(root, 'O\u2019Brien-out'));
  assert.equal(deleteCommand(folder), `Remove-Item -Recurse -Force '${folder.replace('\u2019', '\u2019\u2019')}'`);
});

test('the Command Prompt delete line is rmdir /s /q in double quotes, or a note when cmd would read the path specially', () => {
  assert.equal(cmdDeleteCommand('C:\\Users\\x\\backup view'), 'rmdir /s /q "C:\\Users\\x\\backup view"');
  for (const bad of ['a"b', 'a%b', 'a^b', 'a&b', 'a|b', 'a<b', 'a>b']) assert.equal(cmdDeleteCommand(`C:\\${bad}`), null, bad);
});

test('the rows actually written are counted per table, and a manifest that disagrees is reported', () => {
  const good = open({ ...CSV, 'VERSION.txt': VERSION }, join(root, 'count-ok'));
  assert.deepEqual(good.written, good.counts);
  assert.deepEqual(good.warnings, []);
  // profiles.csv has 3 rows; the manifest claims 5. A manifest table with no file, and a file the manifest omits, are reported too.
  const lie = { ...CSV, 'manifest.csv': CSV['manifest.csv'].replace('profiles,3', 'profiles,5').replace('zones,1', 'ghosts,2') };
  const bad = open(lie, join(root, 'count-bad'));
  assert.deepEqual(bad.written.find(([t]) => t === 'profiles'), ['profiles', '3']);
  assert.equal(bad.warnings.length, 3);
  assert.match(bad.warnings.join('\n'), /profiles.*3.*5/);
  assert.match(bad.warnings.join('\n'), /ghosts/);
  assert.match(bad.warnings.join('\n'), /zones/, 'a file the manifest never mentions');
});

test('view.mjs and the two files it imports load only node: built-ins (no lib.mjs, no postgres), so it runs without npm ci', () => {
  const imports = (file) => {
    const text = readFileSync(new URL(`../scripts/backup/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /\bimport\(|\brequire\(/, `${file} loads nothing at run time`);
    return [...text.matchAll(/^import\s[^;]*?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  };
  const own = imports('view.mjs');
  assert.ok(own.includes('./seal.mjs') && own.includes('./prompt.mjs'), `view.mjs imports ${own}`);
  assert.ok(own.every((s) => s.startsWith('node:') || s === './seal.mjs' || s === './prompt.mjs'), `view.mjs imports ${own}`);
  for (const file of ['seal.mjs', 'prompt.mjs']) {
    const theirs = imports(file);
    assert.ok(theirs.length && theirs.every((s) => s.startsWith('node:')), `${file} imports ${theirs}`);
  }
});
