// Security agent: repo, CI/CD and dev-server attack cases (security/ATTACKS.md §12, CI-01..CI-10).
// Static checks over the files in this repo plus a live probe of scripts/serve.mjs.
// Runs in `npm test`, so it also guards the DB deploy job (db-deploy.yml runs npm test first).
// Open findings are `todo` tests: they run and report but do not fail CI. Ids match security/REVIEW.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { connect } from 'node:net';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const WF_DIR = '.github/workflows';
const workflows = readdirSync(join(ROOT, WF_DIR)).filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ name: f, text: read(`${WF_DIR}/${f}`) }));
const wf = (name) => workflows.find((w) => w.name === name)?.text ?? '';

// Split a workflow into its jobs: { jobName: jobText }. Jobs are the 2-space keys under `jobs:`.
const jobsOf = (text) => {
  const body = text.slice(text.search(/^jobs:\s*$/m));
  const parts = body.split(/^ {2}(?=[\w-]+:\s*$)/m).slice(1);
  return Object.fromEntries(parts.map((p) => [p.slice(0, p.indexOf(':')), p]));
};
const secretsIn = (text) => [...text.matchAll(/\$\{\{\s*secrets\.(\w+)/g)].map((m) => m[1]);
const triggeredByPR = (text) => /^\s+pull_request:/m.test(text);
const mainOnly = (job) => /^\s+if:[^\n]*github\.ref == 'refs\/heads\/main'/m.test(job);

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'graphify-out', 'coverage', '_site'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (statSync(p).size < 2_000_000) yield p;
  }
}
const jwtPayload = (t) => {
  try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
};

// ---------- CI-01 secrets in the repo ----------
test('CI-01 no secret in any repo file: no non-anon JWT, sb_secret_ key or DB URL with a real password', () => {
  const hits = [];
  for (const file of walk(ROOT)) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    if (rel === 'security/ci.attack.test.js') continue; // this file names the patterns
    const text = readFileSync(file, 'utf8');
    for (const [jwt] of text.matchAll(/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g)) {
      const role = jwtPayload(jwt)?.role;
      if (role !== 'anon') hits.push(`${rel}: JWT with role ${role}`);
    }
    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(text)) hits.push(`${rel}: sb_secret_ key`);
    for (const [, pw] of text.matchAll(/postgres(?:ql)?:\/\/[^\s:'"`/@]+:([^\s'"`@]+)@/g)) {
      if (!/^\[.*\]$|^<.*>$|^\$|YOUR|PASSWORD|password|\*\*\*/.test(pw)) hits.push(`${rel}: connection string with a password`);
    }
  }
  assert.deepEqual(hits, []);
});

// Allowlist for the browser key: the exact placeholder, a legacy anon JWT, or a publishable key. Everything else is refused,
// in particular sb_secret_ keys and service_role JWTs, which bypass RLS.
const browserKeyOk = (k) =>
  k === 'YOUR_SUPABASE_ANON_KEY'
  || /^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(k)
  || (/^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/.test(k) && jwtPayload(k)?.role === 'anon');

test('CI-01b js/config.js holds only the placeholder, an anon JWT or an sb_publishable_ key', async () => {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = await import(new URL('../js/config.js', import.meta.url).href);
  assert.ok(browserKeyOk(SUPABASE_ANON_KEY), 'SUPABASE_ANON_KEY is not a browser-safe key');
  assert.match(SUPABASE_URL, /^(YOUR_SUPABASE_URL|https:\/\/[a-z0-9]+\.supabase\.co\/?)$/);
  // Code only: the file's own comments warn against these keys by name.
  const code = read('js/config.js').replace(/^\s*\/\/[^\n]*$/gm, '');
  assert.doesNotMatch(code, /service_role|sb_secret_/, 'a secret key appears in config.js code');
});

test('CI-01b2 the key allowlist refuses secret, service-role and malformed keys (self-check)', () => {
  const jwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;
  for (const good of ['YOUR_SUPABASE_ANON_KEY', 'sb_publishable_RZKi4nI91lmf9_labtDCZw_JOQOVEJR', jwt({ role: 'anon' })]) {
    assert.ok(browserKeyOk(good), good);
  }
  for (const bad of [['sb', 'secret', 'not-a-real-key'].join('_'), jwt({ role: 'service_role' }), jwt({ role: 'authenticated' }),
    jwt({}), 'eyJ.eyJ.x', 'sb_publishable_', 'sb_publishable_short', ' sb_publishable_RZKi4nI91lmf9_labtDCZw_JOQOVEJR',
    'sb_publishable_RZKi4nI91lmf9_labtDCZw_JOQOVEJR\n', 'YOUR_SUPABASE_URL', '', 'anon', undefined, null]) {
    assert.ok(!browserKeyOk(bad), String(bad));
  }
});

test('CI-01c .gitignore keeps .env files and local settings out of the repo', () => {
  const gi = read('.gitignore').split('\n');
  for (const line of ['.env', '.env.*', '.claude/settings.local.json']) assert.ok(gi.includes(line), line);
});

// ---------- CI-02 secret scope ----------
test('CI-02 secrets appear only in the two deploy jobs, as step env or action inputs', () => {
  const allowed = {
    'db-deploy.yml': { deploy: ['SUPABASE_DB_URL'] },
    'ci-deploy.yml': { deploy: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'] },
  };
  for (const { name, text } of workflows) {
    for (const [job, jt] of Object.entries(jobsOf(text))) {
      const got = [...new Set(secretsIn(jt))].sort();
      assert.deepEqual(got, allowed[name]?.[job] ?? [], `${name} job ${job}`);
      // Secrets reach a shell only through env:, never interpolated into run: (log and injection safety).
      for (const [, run] of jt.matchAll(/run:\s*(\|[\s\S]*?(?=\n\s+-\s|\n\s+\w[\w-]*:\s|$)|[^\n]*)/g)) {
        assert.doesNotMatch(run, /\$\{\{\s*(secrets|github\.event)\./, `${name} ${job}: expression inside run:`);
      }
    }
  }
});

test('CI-02b no workflow prints the DB URL, dumps the database or uploads anything but the static site', () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /echo[^\n]*\$\{?(SUPABASE_DB_URL|CLOUDFLARE_API_TOKEN)|set -x|pg_dump|ACTIONS_STEP_DEBUG|upload-artifact/, name);
  }
  const ci = wf('ci-deploy.yml');
  assert.match(ci, /cp -r index\.html css js _site\//, 'deploy stages only the static site');
  for (const [, cmd] of ci.matchAll(/command:\s*([^\n]*)/g)) if (/\bdeploy\b/.test(cmd)) assert.match(cmd, /pages deploy _site /);
});

test('CI-02c jobs that hold secrets run in a branch-locked environment and the secrets are environment secrets (G-20)', () => {
  for (const { name, text } of workflows) {
    for (const [job, jt] of Object.entries(jobsOf(text))) {
      if (secretsIn(jt).length) assert.match(jt, /^\s+environment:/m, `${name} job ${job}`);
    }
  }
  assert.doesNotMatch(read('README.md'), /New repository secret/, 'README tells the owner to add repository secrets');
});

// ---------- CI-03 permissions ----------
test('CI-03 every workflow sets top-level contents: read; write scopes only where needed', () => {
  const allowed = { 'codeql.yml': ['security-events'] };
  for (const { name, text } of workflows) {
    assert.match(text, /^permissions:\s*\n\s+contents: read\s*$/m, name);
    assert.doesNotMatch(text, /write-all|read-all|contents: write/, name);
    const writes = [...text.matchAll(/^\s+([\w-]+): write\s*$/gm)].map((m) => m[1]).sort();
    assert.deepEqual(writes, allowed[name] ?? [], name);
  }
});

// ---------- CI-04 triggers ----------
test('CI-04 no pull_request_target or workflow_run; in PR-triggered workflows only main-only jobs see secrets', () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /pull_request_target|workflow_run/, name);
    if (!triggeredByPR(text)) continue;
    for (const [job, jt] of Object.entries(jobsOf(text))) {
      if (secretsIn(jt).length) assert.ok(mainOnly(jt), `${name} job ${job} holds secrets but can run for a PR`);
    }
  }
  // The schema deploy must not be reachable from a PR at all.
  assert.ok(!triggeredByPR(wf('db-deploy.yml')));
});

// ---------- CI-05 pinning ----------
test('CI-05 every third-party action is pinned to a full commit SHA', () => {
  for (const { name, text } of workflows) {
    for (const [, ref] of text.matchAll(/uses:\s*([^\s#]+)/g)) {
      if (ref.startsWith('./')) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref}`);
    }
  }
});

test('CI-05b the wrangler CLI that wrangler-action installs (and hands the token to) is pinned to an exact version (F-15)', () => {
  for (const { name, text } of workflows) {
    const steps = text.split(/\n\s+- /).filter((s) => /uses:\s*cloudflare\/wrangler-action@/.test(s));
    for (const s of steps) assert.match(s, /wranglerVersion:\s*['"]?\d+\.\d+\.\d+['"]?/, name);
  }
});

// ---------- CI-06 checkout token ----------
test('CI-06 every checkout sets persist-credentials: false', () => {
  for (const { name, text } of workflows) {
    const checkouts = text.match(/actions\/checkout@/g)?.length ?? 0;
    const off = text.match(/persist-credentials: false/g)?.length ?? 0;
    assert.equal(off, checkouts, name);
  }
});

// ---------- CI-07 / CI-08 / CI-09 DB deploy ----------
const psqlLine = wf('db-deploy.yml').split('\n').find((l) => /\bpsql\s+"/.test(l)) ?? '';

test('CI-07 psql stops on the first error and the schema applies as one transaction', () => {
  assert.match(psqlLine, /-v ON_ERROR_STOP=1/);
  const schema = read('supabase/schema.sql').replace(/--[^\n]*/g, '');
  const singleTx = /(?:^|\s)(?:-1|--single-transaction)(?:\s|$)/.test(psqlLine)
    || (/^\s*begin\s*;/i.test(schema) && /commit\s*;\s*$/i.test(schema));
  assert.ok(singleTx, 'schema.sql must be all-or-nothing');
});

test('CI-07b psql error output must not echo SQL or row data into the public log (G-16)', () => {
  assert.match(psqlLine, /VERBOSITY=terse/);
});

test('CI-08 schema.sql has no destructive statement outside function bodies (deploy guard)', () => {
  // Function bodies ($$...$$ or $tag$...$tag$) and comments are stripped: their DELETEs act on single rows at run time.
  const top = read('supabase/schema.sql')
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '')
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [...top.matchAll(/\b(drop\s+(?!(?:policy|function|trigger|view)\s+if\s+exists)\w+(?:\s+\w+)?|truncate\b|delete\s+from|alter\s+table\s+[\w.]+\s+(?:drop|alter\s+column\s+\w+\s+type)|update\s+[\w.]+\s+set)/gi)]
    .map((m) => m[0].replace(/\s+/g, ' '));
  assert.deepEqual(bad, [], 'a destructive change needs a reviewed migration, not a silent deploy');
});

test('CI-09 the DB deploy runs only from main, after tests, behind the production environment', () => {
  const db = wf('db-deploy.yml');
  const deploy = jobsOf(db).deploy ?? '';
  assert.match(deploy, /needs: test/);
  assert.ok(mainOnly(deploy));
  assert.match(deploy, /environment: production/);
  assert.match(db, /concurrency:\s*\n\s+group: db-deploy\s*\n\s+cancel-in-progress: false/);
  assert.doesNotMatch(db, /-f supabase\/first_hr/);
});

// ---------- CI-10 scripts/serve.mjs (live) ----------
// Runs the real serve.mjs code from a temp copy on port 5199, so a dev server on 5173 does not block the test
// and the file outside its root is ours: <tmp>/outside.txt must never be served from <tmp>/site.
const PORT = 5199;
const portBusy = () => new Promise((ok) => {
  const s = connect(PORT, '127.0.0.1');
  s.once('connect', () => { s.destroy(); ok(true); });
  s.once('error', () => ok(false));
});
const get = (path, { method = 'GET', host } = {}) => new Promise((ok, fail) => {
  const req = request({ host: '127.0.0.1', port: PORT, path, method, headers: host ? { host } : {} }, (res) => {
    res.resume(); res.on('end', () => ok(res.statusCode));
  });
  req.on('error', fail); req.end();
});
async function startServe(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'serve-attack-'));
  const site = join(tmp, 'site');
  for (const d of ['scripts', 'js', '.git']) mkdirSync(join(site, d), { recursive: true });
  const src = read('scripts/serve.mjs');
  assert.match(src, /const PORT = 5173;/, 'serve.mjs changed: update this test');
  writeFileSync(join(site, 'scripts/serve.mjs'), src.replace('const PORT = 5173;', `const PORT = ${PORT};`));
  for (const f of ['package.json', '.env', '.git/config', 'js/a.js']) writeFileSync(join(site, f), 'x');
  writeFileSync(join(tmp, 'outside.txt'), 'SECRET');
  const srv = spawn(process.execPath, [join(site, 'scripts/serve.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    const gone = new Promise((ok) => srv.once('exit', ok));
    srv.kill(); await gone; // free the port before the next test
    rmSync(tmp, { recursive: true, force: true });
  });
  await new Promise((ok, fail) => {
    srv.stdout.on('data', (d) => String(d).includes('Serving') && ok());
    srv.once('exit', (c) => fail(new Error(`serve.mjs exited ${c}`)));
  });
}

test('CI-10 serve.mjs: traversal, dotfiles and odd encodings never leave the site root', async (t) => {
  if (await portBusy()) return t.skip(`port ${PORT} is in use`);
  await startServe(t);
  const cases = {
    '/../outside.txt': 403,
    '/%2e%2e/outside.txt': 403,
    '/%2E%2E%2Foutside.txt': 403,
    '/js/%2e%2e/%2e%2e/outside.txt': 403,
    '/js/.%2e/.%2e/outside.txt': 403,
    '/..%2f..%2foutside.txt': 403,
    '/%5c..%5coutside.txt': 403,
    '/js%5c..%5c..%5coutside.txt': 403,
    '/js/../../outside.txt': 403,
    '/C:%5cWindows%5cwin.ini': 403,
    '/.git/config': 403,
    '/.env': 403,
    '/%00': 400,
    '/js/a.js%00.html': 400,
    '/%E0%A4%A': 400,
    '/C:/Windows/win.ini': 404,
    '//etc/passwd': 404,
  };
  for (const [path, code] of Object.entries(cases)) assert.equal(await get(path), code, path);
  assert.equal(await get('/package.json', { method: 'POST' }), 405);
  assert.equal(await get('/js/a.js'), 200, 'positive control');
});

test('CI-10b serve.mjs rejects a foreign Host header (DNS rebinding, G-18)', async (t) => {
  if (await portBusy()) return t.skip(`port ${PORT} is in use`);
  await startServe(t);
  assert.notEqual(await get('/js/a.js', { host: 'attacker.example' }), 200);
});
