// The deploy copy and the Cloudflare headers. Reads the workflow and _headers as text; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const WORKFLOW = read('.github/workflows/ci-deploy.yml');
const HEADERS = read('_headers');

// The folders the site loads files from at run time: every css/, js/ or vendor/ path in the pages and modules.
function referencedFolders() {
  const files = ['index.html', ...readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
  const found = new Set();
  for (const f of files) {
    for (const m of read(f).matchAll(/(?:^|[^\w./-])\.?\/?(css|js|vendor)\//g)) found.add(m[1]);
  }
  return [...found].sort();
}

function copiedFolders() {
  const line = WORKFLOW.split('\n').find((l) => /^\s*cp -r index\.html/.test(l));
  assert.ok(line, 'the deploy copy line is present');
  return line.trim().split(/\s+/).slice(3, -1); // drop "cp", "-r", "index.html" and the destination
}

test('every folder the pages load from is in the deploy copy, and exists in the repo', () => {
  const copied = copiedFolders();
  const needed = referencedFolders();
  assert.ok(needed.includes('vendor'), 'the Leaflet files are loaded from vendor/');
  for (const folder of needed) {
    assert.ok(copied.includes(folder), `${folder}/ is loaded by the site but missing from the deploy copy (ci-deploy.yml)`);
    assert.ok(existsSync(join(ROOT, folder)) && statSync(join(ROOT, folder)).isDirectory(), `${folder}/ exists in the repo`);
  }
});

test('the deploy copy takes no folder the site does not use (tests, docs, scripts and SQL stay out)', () => {
  assert.deepEqual(copiedFolders(), ['css', 'js', 'vendor']); // index.html is a file; the test above slices it off the copy list
});

test('/vendor/* is cached for a year and marked immutable; the folder name carries the version', () => {
  const block = HEADERS.split('\n').indexOf('/vendor/*');
  assert.ok(block >= 0, 'a /vendor/* rule exists');
  const lines = HEADERS.split('\n');
  const rule = [];
  for (let i = block + 1; i < lines.length && /^\s/.test(lines[i]); i++) rule.push(lines[i].trim());
  assert.deepEqual(rule, ['Cache-Control: public, max-age=31536000, immutable']);
  assert.match(readdirSync(join(ROOT, 'vendor'))[0], /-\d+\.\d+\.\d+$/, 'the vendor folder name carries the version');
});

test('the /* security headers are exactly as before', () => {
  const lines = HEADERS.split('\n');
  const start = lines.indexOf('/*');
  const end = lines.indexOf('/vendor/*');
  const security = lines.slice(start + 1, end).map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(security, [
    "Content-Security-Policy: default-src 'none'; script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/ https://cdn.jsdelivr.net/npm/tslib@2.8.1/+esm https://cdn.jsdelivr.net/npm/iceberg-js@0.8.1/+esm https://challenges.cloudflare.com/turnstile/v0/api.js; connect-src 'self' https://vthxvazuzshcetnjihxy.supabase.co; frame-src https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options: nosniff',
    'Referrer-Policy: no-referrer',
    'Permissions-Policy: geolocation=(self), camera=(), microphone=(), payment=()',
    'Strict-Transport-Security: max-age=31536000',
  ]);
});
