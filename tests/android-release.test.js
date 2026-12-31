// Spec S (D2): the Android signing and version helpers. Runs the scripts on fake values (never a real key). No network, no Android SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = (name) => join(ROOT, 'scripts/android', name);
const FAKE = { ANDROID_KEYSTORE_BASE64: 'RkFLRQ==', ANDROID_KEYSTORE_PASSWORD: 'FAKE-store-pw', ANDROID_KEY_ALIAS: 'FAKE-alias', ANDROID_KEY_PASSWORD: 'FAKE-key-pw' };

function run(script, args, env = {}) {
  const base = { ...process.env };
  for (const k of Object.keys(FAKE)) delete base[k];
  return spawnSync('bash', [SCRIPT(script), ...args], { env: { ...base, ...env }, encoding: 'utf8' });
}

test('check-signing passes when all four secrets are set', () => {
  assert.equal(run('check-signing.sh', [], FAKE).status, 0);
});

for (const missing of Object.keys(FAKE)) {
  test(`check-signing fails red and names ${missing} when it is missing, without printing any value`, () => {
    const env = { ...FAKE };
    delete env[missing];
    const r = run('check-signing.sh', [], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, new RegExp(`::error::.*${missing}`));
    for (const v of Object.values(FAKE)) assert.ok(!(r.stdout + r.stderr).includes(v), 'no secret value is printed');
  });
}

test('check-signing names every missing secret at once', () => {
  const r = run('check-signing.sh', [], {});
  assert.equal(r.status, 1);
  for (const k of Object.keys(FAKE)) assert.match(r.stdout + r.stderr, new RegExp(k));
});

test('decode-keystore writes the keystore to a private file and exports its path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apk-decode-'));
  const envFile = join(dir, 'github_env');
  const r = run('decode-keystore.sh', [], { ...FAKE, RUNNER_TEMP: dir, GITHUB_ENV: envFile });
  assert.equal(r.status, 0, r.stderr);
  const path = join(dir, 'ippe-release.jks');
  assert.equal(readFileSync(path, 'utf8'), 'FAKE');
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0, 'readable by its owner only');
  assert.match(readFileSync(envFile, 'utf8'), /^ANDROID_KEYSTORE_PATH=.*ippe-release\.jks$/m); // Git Bash may print slashes differently
});

test('decode-keystore refuses a value that is not base64, without printing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apk-decode-'));
  const r = run('decode-keystore.sh', [], { ...FAKE, ANDROID_KEYSTORE_BASE64: '!!bad!!', RUNNER_TEMP: dir, GITHUB_ENV: join(dir, 'e') });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /::error::.*base64/);
  assert.ok(!(r.stdout + r.stderr).includes('!!bad!!'));
});

test('version.sh turns v1.0.3 and 1.0.3 into 1.0.3', () => {
  assert.equal(run('version.sh', ['v1.0.3']).stdout.trim(), '1.0.3');
  assert.equal(run('version.sh', ['1.0.3']).stdout.trim(), '1.0.3');
});

for (const bad of ['', 'v1', '1.0.3-beta', '1.0.3; rm -rf /', '1.0.x']) {
  test(`version.sh refuses ${JSON.stringify(bad)}`, () => {
    const r = run('version.sh', [bad]);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /::error::/);
  });
}
