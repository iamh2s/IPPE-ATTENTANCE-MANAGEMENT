import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTestArgs, testText } from '../scripts/serve-test-mode.mjs';
import { SUPABASE_URL as LIVE_URL } from '../js/config.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const TEST_KEY = 'sb_publishable_TestKey-123_abc';
const LIVE_HOST = LIVE_URL.replace('https://', '');
const TEST_HOST = TEST_URL.replace('https://', '');

// ---- pure checks -------------------------------------------------------

test('a well-formed test URL and publishable key are accepted', () => {
  assert.deepEqual(checkTestArgs(TEST_URL, TEST_KEY, LIVE_URL), { url: TEST_URL, key: TEST_KEY });
});

test('refusals: bad URL, the live project, secret or service keys, a bad key; none echoes the value', () => {
  const badUrl = 'https://not-a-ref.example.com/evil';
  const cases = [
    [checkTestArgs(badUrl, TEST_KEY, LIVE_URL), /must look like/],
    [checkTestArgs(LIVE_URL, TEST_KEY, LIVE_URL), /test project only/],
    [checkTestArgs(TEST_URL, 'sb_secret_abc123', LIVE_URL), /secret or service key/],
    [checkTestArgs(TEST_URL, 'eyJhbGciOiJIUzI1NiJ9.payload.sig', LIVE_URL), /secret or service key/],
    [checkTestArgs(TEST_URL, 'anon-key-without-prefix', LIVE_URL), /must start with sb_publishable_/],
    [checkTestArgs(TEST_URL, undefined, LIVE_URL), /must follow the URL/],
  ];
  for (const [result, pattern] of cases) {
    assert.match(result.error, pattern);
    assert.equal(result.error.includes('evil'), false);
    assert.equal(result.error.includes('anon-key'), false);
    assert.equal(result.error.includes('sb_secret_abc123'), false, 'a refused key is never printed');
  }
});

test('config.js gets the test URL, the test key and an empty Turnstile key, and no live value', () => {
  const src = readFileSync(resolve(ROOT, 'js/config.js'), 'utf8');
  const out = testText('config', src, { url: TEST_URL, key: TEST_KEY }, LIVE_URL);
  assert.match(out, new RegExp(`SUPABASE_URL = '${TEST_URL}'`));
  assert.match(out, new RegExp(`SUPABASE_ANON_KEY = '${TEST_KEY}'`));
  assert.match(out, /TURNSTILE_SITE_KEY = ''/);
  assert.equal(out.includes(LIVE_HOST), false);
});

test('index.html gets the test host in its CSP and a TEST prefix on its title, and no live host', () => {
  const src = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
  const out = testText('index', src, { url: TEST_URL, key: TEST_KEY }, LIVE_URL);
  assert.equal(out.includes(LIVE_HOST), false);
  assert.match(out, new RegExp(`connect-src 'self' https://${TEST_HOST}`));
  assert.match(out, /<title>TEST · IPPE Attendance<\/title>/);
});

test('a file that does not hold the expected lines is refused, never served as is', () => {
  assert.throws(() => testText('config', 'export const OTHER = 1;', { url: TEST_URL, key: TEST_KEY }, LIVE_URL), /could not rewrite config\.js/);
  assert.throws(() => testText('index', '<title>x</title>', { url: TEST_URL, key: TEST_KEY }, LIVE_URL), /could not rewrite index\.html/);
});

// ---- the real server ---------------------------------------------------

// Starts scripts/serve.mjs with args; resolves once it prints "Serving", or when it exits.
function start(args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['scripts/serve.mjs', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('Serving')) done({ child, out: () => out });
    });
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => done({ code, out: () => out }));
  });
}
const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:5173${path}`, { headers: { Host: 'localhost:5173' } });
  return res.text();
};
// Resolves once the child has exited, so the next test can bind port 5173 again.
const stop = (child) => new Promise((done) => { child.once('exit', done); child.kill(); });

test('test mode serves the test values, prints the notice, and leaves the files on disk unchanged', async () => {
  const before = { cfg: await readFile(resolve(ROOT, 'js/config.js'), 'utf8'), html: await readFile(resolve(ROOT, 'index.html'), 'utf8') };
  const s = await start(['--test', TEST_URL, TEST_KEY]);
  try {
    assert.match(s.out(), /TEST MODE: using https:\/\/abcdefghijklmnopqrst\.supabase\.co\. Files on disk are unchanged\./);
    const cfg = await get('/js/config.js');
    assert.match(cfg, new RegExp(`SUPABASE_URL = '${TEST_URL}'`));
    assert.match(cfg, /TURNSTILE_SITE_KEY = ''/);
    assert.equal(cfg.includes(LIVE_HOST), false);
    for (const path of ['/', '/index.html']) {
      const html = await get(path);
      assert.equal(html.includes(LIVE_HOST), false);
      assert.match(html, /<title>TEST · IPPE Attendance<\/title>/);
    }
  } finally {
    await stop(s.child);
  }
  assert.equal(await readFile(resolve(ROOT, 'js/config.js'), 'utf8'), before.cfg, 'config.js on disk is unchanged');
  assert.equal(await readFile(resolve(ROOT, 'index.html'), 'utf8'), before.html, 'index.html on disk is unchanged');
});

test('normal mode serves the files exactly as they are on disk', async () => {
  const s = await start([]);
  try {
    assert.equal(await get('/js/config.js'), readFileSync(resolve(ROOT, 'js/config.js'), 'utf8'));
    assert.equal(await get('/index.html'), readFileSync(resolve(ROOT, 'index.html'), 'utf8'));
  } finally {
    await stop(s.child);
  }
});

test('a refused --test run exits with an error and prints neither the bad key nor a server line', async () => {
  const s = await start(['--test', LIVE_URL, TEST_KEY]);
  assert.equal(s.code, 1);
  assert.match(s.out(), /test project only/);
  assert.equal(s.out().includes(TEST_KEY), false);
  assert.equal(s.out().includes('Serving'), false);
});
