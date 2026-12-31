// Security agent: repo, CI/CD and dev-server attack cases (security/ATTACKS.md §12, CI-01..CI-10).
// Static checks over the files in this repo plus a live probe of scripts/serve.mjs.
// Runs in `npm test`. No workflow touches the database: the owner pastes supabase/schema.sql in the SQL Editor (ea462bf).
// Open findings are `todo` tests: they run and report but do not fail CI. Ids match security/REVIEW.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { createHash, generateKeyPairSync } from 'node:crypto';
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
// Spec S (D2): the APK workflow, the one place the Android signing secrets and a release upload are allowed (CI-02, CI-02b, CI-03, CI-16).
const APK_WF = 'android-apk.yml';
const ANDROID_SECRETS = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
const APK_PUBLISH = /^ +run: gh release create "v\$VERSION" "dist\/ippe-attendance-\$VERSION\.apk" dist\/version\.json --title "(?:[^"$`\\\n]|\$VERSION)*" --notes "(?:[^"$`\\\n]|\$VERSION)*"[ \t]*$/m;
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

// A PEM private key, encrypted or not: header, base64 body, footer. A bare header in a test's regex is not a key.
const PRIVATE_PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]{64,}-----END [A-Z ]*PRIVATE KEY-----/;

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
    if (PRIVATE_PEM.test(text)) hits.push(`${rel}: a private key (encrypted or not)`);
    // T-164: the doPost web app's URL is the only thing between the internet and a mail_take pull: it lives in the database alone.
    for (const [id] of text.matchAll(/script\.google\.com\/macros\/s\/([A-Za-z0-9_-]{20,})/g)) {
      if (!/^(?:x+|X+|0+|EXAMPLE\w*|TEST\w*|AKfycbx{10,}\w*)$/.test(id.split('/').pop())) hits.push(`${rel}: an Apps Script web app URL`);
    }
    // Real Turnstile site keys and secrets share the 0x4AAAAAAA prefix: only the TURNSTILE_SITE_KEY line of js/config.js may hold one.
    for (const line of text.split('\n')) {
      if (/0x4AAAAAAA[\w-]{10,}/.test(line) && !(rel === 'js/config.js' && /^export const TURNSTILE_SITE_KEY = /.test(line))) {
        hits.push(`${rel}: Turnstile key outside TURNSTILE_SITE_KEY (the secret belongs only in the Pages env TURNSTILE_SECRET)`);
      }
    }
    for (const [, pw, host] of text.matchAll(/postgres(?:ql)?:\/\/[^\s:'"`/@]+:([^\s'"`@]+)@([^\s:/'"`?]*)/g)) {
      if (/(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|org|net)$|^127\.\d+\.\d+\.\d+$|^\[::1\]$/i.test(host)) continue; // reserved or loopback fixture hosts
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

// The encrypted GitHub backup and its key pair are retired (13c1b91): no key file of any kind may sit in the repo.
test('CI-01e no key file in the repo (.pem, .key, .p12, .pfx, and the Android .jks, .keystore and key.properties, T-184)', () => {
  const keyFiles = [...walk(ROOT)].map((p) => relative(ROOT, p).replaceAll('\\', '/')).filter((rel) => KEY_FILE.test(rel));
  assert.deepEqual(keyFiles, []);
});

// shortcut: names only, not contents; a keystore renamed to .bin would pass, which CI-02's secret scope and the owner-only key cover.
const KEY_FILE = /\.(pem|key|p12|pfx|jks|keystore)$|(^|\/)key\.properties$/i;
test('CI-01e3 the key-file pattern finds an Android keystore and its properties file, and not ordinary files (self-check)', () => {
  for (const p of ['android/app/release.jks', 'upload.keystore', 'android/key.properties', 'x/IPPE.JKS']) assert.match(p, KEY_FILE, p);
  for (const p of ['android/gradle.properties', 'docs/keystore-setup.md', 'scripts/android/decode-keystore.sh']) assert.doesNotMatch(p, KEY_FILE, p);
});

test('CI-01e2 the private-key pattern finds a real key file but not a test that only names the header (self-check)', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'not-a-real-passphrase' } });
  assert.match(privateKey, PRIVATE_PEM);
  assert.match(privateKey.replace(/\n/g, '\r\n'), PRIVATE_PEM);
  assert.doesNotMatch("assert.match(keys.privateKey, /^-----BEGIN ENCRYPTED PRIVATE KEY-----/);", PRIVATE_PEM);
});

test('CI-01c .gitignore keeps .env files and local settings out of the repo', () => {
  const gi = read('.gitignore').split('\n');
  for (const line of ['.env', '.env.*', '.claude/settings.local.json']) assert.ok(gi.includes(line), line);
});

test('CI-01d .gitignore keeps .dev.vars out (wrangler pages dev reads TURNSTILE_SECRET from it)',
  () => {
    assert.ok(read('.gitignore').split('\n').includes('.dev.vars'));
  });

// ---------- CI-02 secret scope ----------
test('CI-02 secrets appear only in the two deploy jobs, as step env or action inputs', () => {
  const allowed = {
    'ci-deploy.yml': { deploy: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'] },
    [APK_WF]: { apk: ANDROID_SECRETS }, // Spec S (T-184): only the APK job, pinned step by step in CI-16
  };
  for (const { name, text } of workflows) {
    // Workflow-level env reaches every job and step, including third-party actions.
    assert.doesNotMatch(text.slice(0, text.search(/^jobs:\s*$/m)).replace(/^\s*#.*$/gm, ''), /secrets\./, `${name}: secrets above jobs:`);
    for (const [job, jt] of Object.entries(jobsOf(text))) {
      const got = [...new Set(secretsIn(jt))].sort();
      assert.deepEqual(got, allowed[name]?.[job] ?? [], `${name} job ${job}`);
      // Secrets reach a shell only through env:, never interpolated into run: (log and injection safety).
      for (const [, run] of jt.matchAll(/run:\s*(\|[\s\S]*?(?=\n\s+-\s|\n\s+\w[\w-]*:\s|$)|[^\n]*)/g)) {
        assert.doesNotMatch(run, /\$\{\{\s*(secrets\.|github\.event\.|inputs\.|github\.(?:ref_name|head_ref)\b)/, `${name} ${job}: expression inside run:`);
      }
    }
  }
});

// The repo is public: Actions logs are public and artifacts are downloadable by any signed-in GitHub user.
// The backup runs as a Google Apps Script in the owner's account (CI-14), so no workflow here reads data or stores anything.
test('CI-02b no workflow traces commands, prints a secret, saves an artifact, exports data or uploads anything', () => {
  for (const { name, text: raw } of workflows) {
    // The APK workflow's single `gh release create` (CI-16 pins it) is the only upload any workflow may make.
    const text = name === APK_WF ? raw.replace(APK_PUBLISH, '') : raw;
    assert.doesNotMatch(text, /set -x|set -o xtrace|bash -x|\bprintenv\b|^\s*env\s*$|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG/m, `${name}: tracing or an env dump`);
    assert.doesNotMatch(text, /\b(echo|printf)\b[^\n]*\$\{?\w*(DB_URL|PASSPHRASE|TOKEN|PASSWORD|ACCOUNT_ID|ACCESS_KEY|SECRET)/, `${name}: prints a secret`);
    assert.doesNotMatch(text, /upload-artifact|actions\/cache|download-artifact/, `${name}: artifacts or caches are public in a public repo`);
    assert.doesNotMatch(text, /pg_dump|pg_restore|\\copy|\bCOPY\b|scripts\/backup|backup\.ps1|put-object|\baws\b|r2\.cloudflarestorage|rclone|\b7z\b|gh release|SUPABASE_BACKUP_DB_URL/,
      `${name}: a public workflow exports data or uploads`);
  }
  const ci = wf('ci-deploy.yml');
  assert.match(ci, /cp -r index\.html css js(?: vendor)? _site\//, 'deploy stages only the static site (vendor/ is the pinned Leaflet, OM-02)');
  for (const [, cmd] of ci.matchAll(/command:\s*([^\n]*)/g)) if (/\bdeploy\b/.test(cmd)) assert.match(cmd, /pages deploy _site /);
});

test('CI-02c jobs that hold secrets run in a branch-locked environment and the secrets are environment secrets (G-20)', () => {
  for (const { name, text } of workflows) {
    for (const [job, jt] of Object.entries(jobsOf(text))) {
      if (secretsIn(jt).length) assert.match(jt, /^\s+environment:/m, `${name} job ${job}`);
    }
  }
  // No repository secrets at all: the GitHub backup repo is retired, and the deploy secrets are environment secrets.
  const readme = read('README.md');
  assert.doesNotMatch(readme, /New repository secret/, 'README tells the owner to add a repository secret');
  // The Drive backup key goes into Script Properties (and the owner's password manager), nowhere else.
  const at = readme.search(/new_backup_key\(\)/);
  assert.ok(at >= 0, 'README explains private.new_backup_key()');
  const setup = readme.slice(at, readme.indexOf('\n### ', at) > 0 ? readme.indexOf('\n### ', at) : undefined);
  assert.match(setup, /Script Properties/);
  assert.match(setup, /`BACKUP_KEY`/);
  assert.doesNotMatch(setup, /secret\b.*\b(GitHub|repository|environment)|\.env\b|config\.js[^\n]*BACKUP_KEY|e-?mail it|chat|WhatsApp|Slack/i, 'the backup key goes only into Script Properties');
});

test('CI-02d no workflow references the old backup secret or the export script (backups run in Google Apps Script)', () => {
  const hits = workflows.filter(({ text }) => /SUPABASE_BACKUP_DB_URL|export\.mjs/.test(text)).map(({ name }) => name);
  assert.deepEqual(hits, []);
});

// ---------- CI-14 the Google Drive backup (scripts/backup/drive-backup.gs + appsscript.json, THREAT_MODEL 5.28) ----------
// The script runs in the owner's Google account. Its only secret is BACKUP_KEY, read from Script Properties and sent only as
// p_key in a POST body (never a URL: Supabase's API logs keep the query string). Nothing is logged, and an error names only
// the function, the HTTP code or row counts, because Google emails the error text and the run log keeps it.
const GS = 'scripts/backup/drive-backup.gs';
const MANIFEST = 'scripts/backup/appsscript.json';
// script.send_mail is MailApp's own scope (Spec O14, T-163): it can only send, never read mail as gmail.* could.
const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/script.external_request',
  'https://www.googleapis.com/auth/script.scriptapp', 'https://www.googleapis.com/auth/script.send_mail'];
const driveBackupProblems = (gs, manifestText) => {
  const p = [];
  const code = gs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1'); // comments say what the code may not
  // No secret in either file: no JWT, sb_secret_ key, DB URL, or long random-looking literal a key could be.
  for (const [name, text] of [[GS, gs], [MANIFEST, manifestText]]) {
    if (/eyJ[\w-]{8,}\.eyJ/.test(text)) p.push(`${name}: a JWT`);
    if (new RegExp('sb_' + 'secret_').test(text)) p.push(`${name}: an sb_secret_ key`);
    if (/postgres(?:ql)?:\/\//.test(text)) p.push(`${name}: a database URL`);
    if (/['"`][A-Za-z0-9+/_=-]{32,}['"`]/.test(text.replace(/https:\/\/www\.googleapis\.com\/auth\/[\w.]+/g, ''))) p.push(`${name}: a long literal that could be a key`);
  }
  // Settings come only from Script Properties; the key is never written back, logged or sent anywhere but p_key.
  if (!/getProperty\(\s*names\.key\s*\)|getProperty\(\s*['"]BACKUP_KEY['"]\s*\)/.test(code)) p.push('BACKUP_KEY is read from Script Properties');
  if (/setProperty\(\s*['"]BACKUP_KEY|setProperties\(/.test(code)) p.push('the script never writes the key');
  const keyUses = [...code.matchAll(/(\w+\s*:\s*)?cfg\.key\b/g)];
  if (keyUses.some((m) => !/^p_key\s*:\s*$/.test(m[1] ?? ''))) p.push('cfg.key may only appear as p_key in an RPC body');
  // A log line is one plain literal (no ${}, no +): nothing it prints can be a code, an address, a key or a reply.
  if (/\b(Logger|console)\s*\.|\bprint\s*\(/.test(code.replace(/console\.log\('[^'\\\n]*'\);/g, ''))) p.push('nothing is logged but fixed text (no Logger, no console with a value)');
  // Spec O14: mail goes out only through MailApp, with exactly the fields mail_take returns; no GmailApp (reads mail).
  if (/\bGmailApp\b/.test(code)) p.push('no GmailApp');
  for (const [m] of code.matchAll(/MailApp\.sendEmail\([^)]*\)/g)) {
    if (!/^MailApp\.sendEmail\(\{ to: (\w+)\.to, subject: \1\.subject, body: \1\.body, name: '[^'$]*' \}\)$/.test(m)) p.push(`a mail other than mail_take's fields: ${m}`);
  }
  // T-165: the web app hook reads no input and answers fixed text; there is no doGet.
  if (/\bfunction doGet\b/.test(code)) p.push('no doGet');
  const post = code.match(/function doPost\(([^)]*)\)[\s\S]*?(?=\nfunction |$)/);
  if (post && post[1].trim()) p.push('doPost takes no request (it reads no input)');
  if (/\bpostData\b|\.parameters?\b|\bqueryString\b|\bcontentLength\b|\barguments\b/.test(code)) p.push('the request is never read');
  if (post && !/return ContentService\.createTextOutput\('[^'$]*'\)/.test(post[0])) p.push('doPost answers fixed text');
  // The one part of a reply an error may carry: errorCode_ keeps a bare database code such as forbidden, and drops anything else.
  const ecBody = code.match(/function errorCode_\(\w+\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  const codeOnly = (ecBody.match(/\breturn\b/g) ?? []).length === 1
    && /return \/\^\[a-z0-9_\]\{1,\d+\}\$\/\.test\((\w+)\) \? ` ?\$\{\1\}` : '';/.test(ecBody);
  for (const [, msg] of code.matchAll(/new Error\(([^;]*)\)\s*;/g)) {
    for (const [, expr] of msg.matchAll(/\$\{((?:[^}()]|\((?:[^()]|\([^()]*\))*\))*)\}/g)) {
      if (codeOnly && /^errorCode_\(res\.getContentText\(\)\)$/.test(expr.trim())) continue;
      if (/key|getContentText|getBlob|payload|body|headers|cfg\b|JSON|res\b(?!\.getResponseCode\(\))/.test(expr)) p.push(`an error message carries ${expr}`);
    }
    if (!/^[`'"]/.test(msg.trim())) p.push(`an error message is not a literal: ${msg}`);
  }
  // The request: POST with a JSON body, the key never in the URL, the reply body read only after a 200.
  const fetches = [...code.matchAll(/UrlFetchApp\.fetch\(([^,]*),\s*\{([\s\S]*?)\}\s*\)/g)];
  if (!fetches.length) p.push('the database is called through UrlFetchApp');
  for (const [, url, opts] of fetches) {
    if (/\?|key|p_/.test(url)) p.push(`the URL carries parameters: ${url}`);
    if (!/method:\s*['"]post['"]/.test(opts)) p.push('every call is a POST');
    if (/[`'"]Bearer\s*\$\{\s*cfg\.key/.test(opts) || /apikey:\s*cfg\.key/.test(opts)) p.push('the backup key is never sent as a header');
  }
  // Per function: a reply body is read (beyond errorCode_) only after that function's non-200 path has thrown or returned.
  for (const fn of code.split(/\n(?=function )/)) {
    const rest = fn.replace(/errorCode_\(res\.getContentText\(\)\)/g, '');
    const read = rest.search(/getContentText\(\)/);
    if (read < 0) continue;
    const gate = rest.match(/(?:getResponseCode\(\)|\bcode)\s*!==?\s*200\)\s*(?:throw\b|\{(?:[^{}]|\{[^{}]*\})*?\bthrow\b(?:[^{}]|\{[^{}]*\})*\})/);
    if (!gate || gate.index > read) p.push(`the reply body is read only after a 200 check (${fn.match(/function (\w+)/)?.[1] ?? '?'})`);
  }
  // The manifest: exactly the three scopes (no broader Drive scope), V8, and Drive as the only advanced service.
  let m;
  try { m = JSON.parse(manifestText); } catch { return [...p, `${MANIFEST} is not JSON`]; }
  const scopes = m.oauthScopes ?? [];
  if ([...scopes].sort().join() !== [...DRIVE_SCOPES].sort().join()) p.push(`oauthScopes must be exactly ${DRIVE_SCOPES.join(', ')} (found: ${scopes.join(', ') || 'none'})`);
  const services = (m.dependencies?.enabledAdvancedServices ?? []).map((s) => s.serviceId);
  if (services.join() !== (services.length ? 'drive' : '')) p.push(`the only advanced service is drive (found: ${services.join(', ')})`);
  if (m.dependencies?.libraries?.length) p.push('no Apps Script libraries: their code would run with the key');
  // The doPost hook needs a web app the database can reach (pg_net carries no Google sign-in), run as the owner; no API executable.
  if (m.webapp && !(m.webapp.executeAs === 'USER_DEPLOYING' && m.webapp.access === 'ANYONE_ANONYMOUS' && Object.keys(m.webapp).length === 2)) p.push('a web app only as the owner, for the doPost hook');
  if (m.executionApi) p.push('no API executable: its functions would be callable with the key\'s reach');
  if (m.runtimeVersion !== 'V8') p.push('runtimeVersion V8');
  return p;
};

test('CI-14 the Drive backup and code script and manifest: no secret, four scopes, fixed-text logs only, the key only as p_key in a POST body, a doPost that reads nothing', (t) => {
  if (!existsSync(join(ROOT, GS)) || !existsSync(join(ROOT, MANIFEST))) return t.todo(`pending: ${GS} and ${MANIFEST} not landed`);
  assert.deepEqual(driveBackupProblems(read(GS), read(MANIFEST)), []);
});

test('CI-14a the Drive backup check accepts a minimal script and catches each way to leak the key or widen access (self-check)', () => {
  const GOOD = `function config_() {
  const p = PropertiesService.getScriptProperties();
  const names = { url: 'SUPABASE_URL', pub: 'SUPABASE_PUBLISHABLE_KEY', key: 'BACKUP_KEY' };
  const cfg = { url: p.getProperty(names.url), pub: p.getProperty(names.pub), key: p.getProperty(names.key) };
  const missing = Object.keys(names).filter((k) => !cfg[k]).map((k) => names[k]);
  if (missing.length) throw new Error(\`Set these Script Properties first: \${missing.join(', ')}.\`);
  return cfg;
}
function backup() { const cfg = config_(); const head = rpc_(cfg, 'backup_page', { p_key: cfg.key }); if (!head) throw new Error('No manifest.'); }
function rpc_(cfg, fn, body) {
  const res = UrlFetchApp.fetch(\`\${cfg.url}/rest/v1/rpc/\${fn}\`, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { apikey: cfg.pub, Authorization: \`Bearer \${cfg.pub}\` },
    payload: JSON.stringify(body),
  });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error(\`\${fn} failed: HTTP \${code}\${errorCode_(res.getContentText())}.\`);
  return JSON.parse(res.getContentText());
}
function errorCode_(text) {
  let msg = '';
  try { msg = String(JSON.parse(text).message || ''); } catch (e) { msg = ''; }
  return /^[a-z0-9_]{1,100}$/.test(msg) ? \` \${msg}\` : '';
}
`;
  const MAN = JSON.stringify({ timeZone: 'Asia/Kolkata', dependencies: { enabledAdvancedServices: [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }] },
    runtimeVersion: 'V8', oauthScopes: DRIVE_SCOPES });
  assert.deepEqual(driveBackupProblems(GOOD, MAN), []);
  const r = (a, b) => GOOD.replace(a, () => b);
  const man = (f) => { const m = JSON.parse(MAN); f(m); return JSON.stringify(m); };
  const bad = {
    'logs the key': [r('  return cfg;', '  Logger.log(cfg.key);\n  return cfg;'), MAN],
    'console': [r('  return cfg;', '  console.log(cfg);\n  return cfg;'), MAN],
    'reply body in an error': [r('HTTP ${code}${errorCode_(res.getContentText())}.', 'HTTP ${code} ${res.getContentText()}'), MAN],
    'whole response in an error': [r('HTTP ${code}${errorCode_(res.getContentText())}.', '${res}'), MAN],
    'error code unfiltered': [r('return /^[a-z0-9_]{1,100}$/.test(msg) ? ` ${msg}` : \'\';', 'return ` ${msg}`;'), MAN],
    'error code filter too loose': [r('/^[a-z0-9_]{1,100}$/', '/^.{1,100}$/'), MAN],
    'request body in an error': [r('failed: HTTP', 'failed ${JSON.stringify(body)}: HTTP'), MAN],
    'computed error message': [r("throw new Error('No manifest.')", 'throw new Error(head)'), MAN],
    'key in the URL': [r('/rest/v1/rpc/${fn}`', '/rest/v1/rpc/${fn}?p_key=${cfg.key}`'), MAN],
    'GET': [r("method: 'post'", "method: 'get'"), MAN],
    'key as bearer': [r('Authorization: `Bearer ${cfg.pub}`', 'Authorization: `Bearer ${cfg.key}`'), MAN],
    'key sent elsewhere': [r("{ p_key: cfg.key }", "{ p_key: cfg.key, note: cfg.key }"), MAN],
    'key written back': [r('  return cfg;', "  p.setProperty('BACKUP_KEY', 'x');\n  return cfg;"), MAN],
    'hard-coded key': [r('key: p.getProperty(names.key) }', "key: 'q3Zr8Kx1VvB7pLw2Nn5Tt9Yy4Hh6Jj0MmAaSsDd' }"), MAN],
    'body before the status check': [r('  if (code !== 200)', '  const t = res.getContentText();\n  if (code !== 200)'), MAN],
    'full drive scope': [GOOD, man((m) => { m.oauthScopes[0] = 'https://www.googleapis.com/auth/drive'; })],
    'extra scope': [GOOD, man((m) => m.oauthScopes.push('https://www.googleapis.com/auth/gmail.send'))],
    'no scopes listed': [GOOD, man((m) => delete m.oauthScopes)],
    'another advanced service': [GOOD, man((m) => m.dependencies.enabledAdvancedServices.push({ userSymbol: 'Gmail', serviceId: 'gmail', version: 'v1' }))],
    'a library': [GOOD, man((m) => { m.dependencies.libraries = [{ userSymbol: 'L', libraryId: 'x', version: '1' }]; })],
    'web app run as the visitor': [GOOD, man((m) => { m.webapp = { access: 'ANYONE', executeAs: 'USER_ACCESSING' }; })],
    'API executable': [GOOD, man((m) => { m.executionApi = { access: 'ANYONE' }; })],
    'console with a value': [r('  return cfg;', '  console.log(`Codes: ${cfg.url}`);\n  return cfg;'), MAN],
    'console with a concatenation': [r('  return cfg;', "  console.log('Codes: ' + cfg.url);\n  return cfg;"), MAN],
    'GmailApp': [r('  return cfg;', "  GmailApp.getInboxThreads();\n  return cfg;"), MAN],
    'mail with more than its fields': [r('  return cfg;', "  [].forEach((x) => MailApp.sendEmail({ to: x.to, subject: x.subject, body: x.body + cfg.key, name: 'A' }));\n  return cfg;"), MAN],
    'mail to another address': [r('  return cfg;', "  [].forEach((x) => MailApp.sendEmail({ to: 'x@example.com', subject: x.subject, body: x.body, name: 'A' }));\n  return cfg;"), MAN],
    'doGet': [GOOD + "function doGet() { return ContentService.createTextOutput('ok'); }\n", MAN],
    'doPost reads the request': [GOOD + "function doPost(e) { backup(); return ContentService.createTextOutput('ok'); }\n", MAN],
    'doPost reads postData': [GOOD + "function doPost() { const b = arguments[0].postData; return ContentService.createTextOutput('ok'); }\n", MAN],
    'doPost echoes': [GOOD + "function doPost() { return ContentService.createTextOutput(String(Date.now())); }\n", MAN],
    'body read before the check in a block': [r('  if (code !== 200)', '  const t2 = res.getContentText();\n  if (code !== 200)'), MAN],
  };
  for (const [what, [gs, mt]] of Object.entries(bad)) {
    assert.ok(gs !== GOOD || mt !== MAN, `mutation "${what}" did not apply`);
    assert.ok(driveBackupProblems(gs, mt).length > 0, what);
  }
});

// T-164/T-166 (Spec O14 hook): the page never knows the web app, and a flood of posts cannot spend mail_take's budget or UrlFetch.
test('CI-14c the browser never names the Apps Script web app; only the database posts to it', () => {
  const browser = [...walk(ROOT)].map((p) => relative(ROOT, p).replaceAll('\\', '/'))
    .filter((rel) => /^(index\.html|_headers|js\/|css\/|functions\/)/.test(rel));
  const hits = browser.filter((rel) => /script\.google(?:usercontent)?\.com/.test(read(rel)));
  assert.deepEqual(hits, []);
});

test('CI-14d doPost is debounced before any fetch, so posts and the minute trigger together stay inside mail_take\'s 120 an hour (T-166)', (t) => {
  const gs = existsSync(join(ROOT, GS)) ? read(GS) : '';
  const post = gs.match(/function doPost\(\)[\s\S]*?(?=\nfunction |$)/)?.[0];
  if (!post) return t.todo('no doPost');
  if (!/CacheService|LockService/.test(post)) return t.todo('T-166 open: doPost pulls on every post; a 60 s CacheService guard before sendCodes() is proposed');
  const guard = post.search(/CacheService|LockService/), pull = post.search(/sendCodes\(\)/);
  assert.ok(guard >= 0 && guard < pull, 'the guard comes before the pull');
  const secs = Number(post.match(/\.put\([^,]+,[^,]+,\s*(\d+)\s*\)/)?.[1]);
  assert.ok(secs >= 60, `at most one pull a minute from posts (60 + the trigger's 60 = 120), found ${secs} s`);
});

// T-140: UrlFetch is limited to the Supabase host, so an edited script cannot send the key anywhere else (5eca431).
test('CI-14b appsscript.json limits UrlFetchApp to the Supabase host (urlFetchWhitelist)', () => {
  const list = JSON.parse(read(MANIFEST)).urlFetchWhitelist;
  assert.ok(Array.isArray(list) && list.length && list.every((u) => /^https:\/\/[a-z0-9-]+\.supabase\.co\/$/.test(u)), `urlFetchWhitelist: ${list}`);
});

// ---------- CI-15 the restore (scripts/backup/restore.mjs + lib.mjs + prompt.mjs, THREAT_MODEL T-142) ----------
// The restore runs on the owner's PC with the new project's database URL typed at a hidden prompt. That URL and the rows must
// never reach a log, the connection uses TLS, nothing is written to disk, and every table name or key in its SQL comes from
// lib.mjs's own TABLES list: a planted manifest.json can choose none of them.
const BACKUP_MJS = ['restore.mjs', 'lib.mjs', 'prompt.mjs'];
const backupMjsProblems = (files) => {
  const p = [];
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
  const code = (line) => line.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, (m) => (m.match(/\$\{[^}]*\}/g) ?? []).join(' '));
  for (const [f, raw] of Object.entries(files)) {
    const src = strip(raw);
    for (const line of src.split('\n')) {
      if (!/console\.\w+\(|process\.(stdout|stderr)\.write\(/.test(line)) continue;
      const c = code(line);
      const ids = [...c.matchAll(/\b\w*(url|uri|dsn|conn\w*|pass\w*|secret|private\w*|token|row\w*|backup|doc)\b/gi)].map((m) => m[0]);
      if (/process\.env/.test(c) || ids.length) p.push(`${f}: logs a secret or data: ${line.trim()}`);
      if (/(console\.\w+|\.write)\((?:[^()]*,\s*)?(e|err|error)\s*\)/.test(c)) p.push(`${f}: logs a whole error object (may carry the query, parameters or URL): ${line.trim()}`);
    }
    if (/ssl:\s*(false|'(disable|allow|prefer)')|rejectUnauthorized:\s*false|sslmode=(disable|allow|prefer)/.test(src)) p.push(`${f}: TLS is optional or unverified-by-choice`);
    if (/\bpostgres\(/.test(src) && !/ssl:\s*('require'|'verify-full'|\{[^}]*\bca\b)/.test(src)) p.push(`${f}: postgres() without ssl: 'require' (or verify-full / a ca)`);
    if (/process\.(argv|env)[^\n]*(url|passphrase|password)|(url|password)\w*\s*=\s*process\.(argv|env)/i.test(src)) p.push(`${f}: the database URL or a password from argv or env (shell history, process list)`);
    if (PRIVATE_PEM.test(raw)) p.push(`${f}: holds a private key`);
    if (/\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|cpSync|mkdtempSync|mkdtemp|tmpdir)\s*\(/.test(src)) p.push(`${f}: writes a file: restore works in memory`);
    // SQL text takes only TABLES names (the loop variable table) and the force flag; every value goes in as a parameter.
    for (const [, sql] of src.matchAll(/\.exec\(\s*`((?:\\.|[^`\\])*)`/g)) {
      for (const [, expr] of sql.matchAll(/\$\{([^}]*)\}/g)) {
        if (!/^(table|force \? 1 : 0)$/.test(expr.trim())) p.push(`${f}: SQL built from ${expr.trim()}`);
      }
    }
    for (const [, args] of src.matchAll(/\bcolumnsOf\(([^)]*)\)/g)) if (!/^\s*t,\s*table\s*$/.test(args) && !/^\s*t,\s*table\s*$/.test(args.replace(/async \(|\)$/g, ''))) p.push(`${f}: columnsOf(${args})`);
    for (const [, , v] of src.matchAll(/for \(const \[(\w+)\] of ([\w.]+)\)/g)) if (v !== 'TABLES') p.push(`${f}: a SQL loop over ${v}, not TABLES`);
    for (const [, v] of src.matchAll(/\.\.\.([\w.]+)\.map\(\(\[table\]\)/g)) if (v !== 'TABLES') p.push(`${f}: restore steps from ${v}, not TABLES`);
  }
  const lib = strip(files['lib.mjs'] ?? '');
  if (!/\.map\(\(x\) => x\.table\)\.sort\(\)\.join\(\) !== \[\.\.\.names\]\.sort\(\)\.join\(\)/.test(lib) || !/const names = TABLES\.map/.test(lib)) p.push("lib.mjs: readDriveFolder must refuse a manifest whose tables are not exactly TABLES");
  if (!/Object\.keys\(r\)\.sort\(\)\.join\(\) !== want/.test(lib)) p.push("lib.mjs: every row must have exactly this database's columns");
  if (!/update r_profiles set user_id = null/.test(lib)) p.push('lib.mjs: restored profiles must drop user_id (people re-link through link_profile)');
  return p;
};
const GOOD_MJS = {
  'restore.mjs': `import { connectUrl, pgTransport, readDriveFolder, restoreFile, restoreFailLine } from './lib.mjs';
import { askHidden, askLine } from './prompt.mjs';
let sql;
try {
  const backup = readDriveFolder(dir);
  const done = await restoreFile(backup, {
    ask: askLine,
    print: (text) => console.log(text),
    open: async () => pgTransport(sql = connectUrl(await askHidden('Database URL of the new project (postgresql://...): '))),
  });
  if (done) console.log('Restore complete.');
} catch (e) {
  console.error(restoreFailLine(e));
}
`,
  'lib.mjs': `import postgres from 'postgres';
export const TABLES = [['profiles', 'id'], ['attendance', 'id']];
const LOAD = \`do $$ begin update r_profiles set user_id = null; end $$\`;
const columnsOf = async (t, table) => (await t.exec(\`select 1 from information_schema.columns where table_name = '\${table}'\`))[0];
async function staging(t, force) {
  await t.exec(\`set local restore.force = '\${force ? 1 : 0}'\`);
  for (const [table] of TABLES) await t.exec(\`create temp table r_\${table} (like public.\${table}) on commit drop\`);
}
export function readDriveFolder(dir) {
  const names = TABLES.map(([t]) => t);
  if (m.tables.map((x) => x.table).sort().join() !== [...names].sort().join()) throw new Error('tables differ');
}
export const runRestore = (t, doc) => steps(t, [
  ...TABLES.map(([table]) => [table, async () => {
    const want = (await columnsOf(t, table)).split(',').sort().join();
    if (doc.tables[table].some((r) => Object.keys(r).sort().join() !== want)) throw new Error('columns');
    await t.exec(\`insert into r_\${table} select * from jsonb_populate_recordset(null::r_\${table}, $1::jsonb)\`, [JSON.stringify(doc.tables[table])]);
  }]),
  ['manifest', () => t.exec(\`insert into r_manifest select * from jsonb_to_recordset($1::jsonb) m("table" text, rows bigint)\`, [JSON.stringify(doc.manifest)])],
]);
const OPTIONS = { ssl: 'require', max: 1 };
export const connectUrl = (url) => postgres(url, OPTIONS);
`,
  'prompt.mjs': `export const askLine = (q) => q;
`,
};

test('CI-15 the restore never logs the URL or data, uses TLS, writes no file, and builds SQL only from its own TABLES', (t) => {
  const missing = BACKUP_MJS.filter((f) => !existsSync(join(ROOT, 'scripts/backup', f)));
  if (missing.length) return t.todo(`pending: ${missing.join(', ')} not landed`);
  const all = readdirSync(join(ROOT, 'scripts/backup')).filter((f) => f.endsWith('.mjs'));
  assert.deepEqual(backupMjsProblems(Object.fromEntries(all.map((f) => [f, read(`scripts/backup/${f}`)]))), []);
});

// T-73: restore shows the backup and asks before it connects; the URL is asked for only then, at a hidden prompt.
test('CI-15c restore asks "yes" before it connects, and the database URL comes only from a hidden prompt', () => {
  const rs = read('scripts/backup/restore.mjs').replace(/^\s*\/\/[^\n]*$/gm, '');
  assert.match(rs, /\brestoreFile\(/, 'restore.mjs must go through restoreFile (summary, then "yes")');
  assert.doesNotMatch(rs, /\brunRestore\(/, 'restore.mjs must restore only through restoreFile');
  // The connection (and its URL prompt) lives only in restoreFile's open(), which runs after "yes".
  const connects = rs.split('\n').filter((l) => /\b(connect|connectUrl|postgres)\(/.test(l));
  assert.ok(connects.length > 0 && connects.every((l) => /^\s*open:/.test(l)), `restore.mjs connects outside open(): ${connects.join(' | ')}`);
  assert.ok(connects.every((l) => /connectUrl\(await askHidden\(/.test(l)), 'the database URL comes only from askHidden');
  assert.match(read('scripts/backup/lib.mjs'), /trim\(\) !== 'yes'\) return false;\s*await runRestore\(await open\(\)/, 'the answer is checked before open() connects');
});

test('CI-15b the restore check accepts the reference scripts and catches each leak or loose input (self-check)', () => {
  assert.deepEqual(backupMjsProblems(GOOD_MJS), []);
  const m = (file, from, to) => ({ ...GOOD_MJS, [file]: GOOD_MJS[file].replace(from, () => to) });
  const bad = {
    'URL printed': m('restore.mjs', "if (done) console.log('Restore complete.');", "if (done) console.log(`Restored into ${url}`);"),
    'env dumped': m('restore.mjs', "if (done) console.log('Restore complete.');", 'console.log(process.env.DATABASE_URL);'),
    'whole error logged': m('restore.mjs', 'console.error(restoreFailLine(e));', 'console.error(e);'),
    'rows logged': m('restore.mjs', "if (done) console.log('Restore complete.');", 'console.log(backup.tables);'),
    'URL from argv': m('restore.mjs', 'let sql;', 'const url = process.argv[3];\nlet sql;'),
    'ssl prefer': m('lib.mjs', "ssl: 'require'", "ssl: 'prefer'"),
    'no ssl': m('lib.mjs', "{ ssl: 'require', max: 1 }", '{ max: 1 }'),
    'cert check off': m('lib.mjs', 'max: 1 }', 'max: 1, rejectUnauthorized: false }'),
    'plaintext written': m('lib.mjs', 'const OPTIONS', "writeFileSync('people.json', '[]');\nconst OPTIONS"),
    'temp dir': m('lib.mjs', 'const OPTIONS', "mkdtempSync('x');\nconst OPTIONS"),
    'table from the manifest': m('lib.mjs', '...TABLES.map(([table])', '...doc.manifest.map(([table])'),
    'staging loop over the manifest': m('lib.mjs', 'for (const [table] of TABLES)', 'for (const [table] of doc.manifest)'),
    'key from the manifest in SQL': m('lib.mjs', "await t.exec(`insert into r_${table} select", "await t.exec(`delete from r_${table} where ${x.key} is null`);\n    await t.exec(`insert into r_${table} select"),
    'value spliced into SQL': m('lib.mjs', 'jsonb_to_recordset($1::jsonb)', "jsonb_to_recordset('${JSON.stringify(doc.manifest)}'::jsonb)"),
    'manifest tables not checked': m('lib.mjs', "  if (m.tables.map((x) => x.table).sort().join() !== [...names].sort().join()) throw new Error('tables differ');\n", ''),
    'columns not checked': m('lib.mjs', "    if (doc.tables[table].some((r) => Object.keys(r).sort().join() !== want)) throw new Error('columns');\n", ''),
    'user_id kept': m('lib.mjs', 'update r_profiles set user_id = null; ', ''),
  };
  for (const [what, files] of Object.entries(bad)) {
    assert.notDeepEqual(files, GOOD_MJS, `mutation "${what}" did not apply`);
    assert.ok(backupMjsProblems(files).length > 0, what);
  }
});

// ---------- CI-13 Pages Functions: every file is a public route ----------
// wrangler pages deploy turns each file under functions/ into a live endpoint (and _middleware.js runs on every one),
// and a _worker.js or _routes.json in the site would take over routing. Only the Turnstile check may exist (S-05).
test('CI-13 functions/ holds only api/verify.js, and no _worker.js or _routes.json replaces Pages routing', () => {
  const files = existsSync(join(ROOT, 'functions')) ? [...walk(join(ROOT, 'functions'))].map((p) => relative(ROOT, p).split('\\').join('/')) : [];
  assert.deepEqual(files.sort(), ['functions/api/verify.js']);
  const routing = [...walk(ROOT)].map((p) => relative(ROOT, p).split('\\').join('/')).filter((p) => /(^|\/)(_worker\.js|_routes\.json)$/.test(p));
  assert.deepEqual(routing, []);
});

// ---------- CI-03 permissions ----------
test('CI-03 every workflow sets top-level contents: read; write scopes only where needed', () => {
  const allowed = { 'codeql.yml': ['security-events'], [APK_WF]: ['contents'] };
  for (const { name, text } of workflows) {
    assert.match(text, /^permissions:\s*\n\s+contents: read\s*$/m, name);
    // The APK job alone may write contents, to create its release (CI-16); never at the top level, never write-all.
    const t = name === APK_WF ? text.replace(/^ {4}permissions:\n {6}contents: write\n/m, '') : text;
    assert.doesNotMatch(t, /write-all|read-all|contents: write/, name);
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

// ---------- CI-16 the Android APK workflow (Spec S, THREAT_MODEL T-184, T-192) ----------
// The only job that holds the signing key and the only one that may write to the repo (a release). It runs only for a v* tag or
// by hand, in the android environment (whose deployment rule the owner locks to main and v* tags). Each secret reaches only the
// step that needs it; the keystore file is removed before the one step that holds the token; the release is new, never replaced.
test('CI-16 android-apk.yml: v* tag or manual only, one job in the android environment, each secret only where needed, keystore gone before the token', (t) => {
  if (!existsSync(join(ROOT, WF_DIR, APK_WF))) return t.todo('pending Spec S: .github/workflows/android-apk.yml is not in the repo yet');
  const text = wf(APK_WF);
  const on = text.slice(text.search(/^on:\s*$/m), text.search(/^permissions:/m));
  assert.match(on, /^ {2}push:\n {4}tags: \['v\*'\]\n {2}workflow_dispatch:/m, 'a v* tag push or a manual run');
  assert.doesNotMatch(on, /pull_request|branches|schedule|workflow_call|repository_dispatch/, 'no other trigger');
  const jobs = jobsOf(text);
  assert.deepEqual(Object.keys(jobs), ['apk'], 'one job');
  assert.match(jobs.apk, /^ {4}environment: android\s*$/m);
  const steps = stepsOfJob(jobs.apk);
  const at = (re) => steps.findIndex((st) => re.test(st));
  const holding = (name) => steps.map((st, i) => (new RegExp(`secrets\\.${name}\\b`).test(st) ? i : -1)).filter((i) => i >= 0);
  const check = at(/run: bash scripts\/android\/check-signing\.sh\s*$/m);
  const decode = at(/run: bash scripts\/android\/decode-keystore\.sh\s*$/m);
  const build = at(/run: \.\/gradlew --no-daemon assembleRelease\s*$/m);
  const remove = at(/run: rm -f "\$ANDROID_KEYSTORE_PATH"\s*$/m);
  const publish = at(APK_PUBLISH);
  assert.ok(check >= 0 && decode > check && build > decode && remove > build && publish > remove, 'check, decode, build, remove the keystore, then publish');
  assert.equal(publish, steps.length - 1, 'publishing is the last step');
  assert.match(steps[remove], /^\s+if: always\(\)\s*$/m, 'the keystore is removed even when the build fails');
  assert.deepEqual(holding('ANDROID_KEYSTORE_BASE64'), [check, decode], 'the keystore itself only reaches the check and the decode');
  for (const n of ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) assert.deepEqual(holding(n), [check, build], `${n} only reaches the check and Gradle`);
  assert.deepEqual(steps.map((st, i) => (/github\.token|GITHUB_TOKEN|GH_TOKEN/.test(st) ? i : -1)).filter((i) => i >= 0), [publish], 'the token only in the publish step');
  assert.doesNotMatch(text, /--clobber|gh release (?:upload|edit|delete)|gh api|git push|git tag/, 'a release is created, never replaced or edited');
  // Log masking covers the secret strings, not the decoded keystore: only Gradle (through GITHUB_ENV) and the rm may touch the file.
  assert.equal(text.match(/ANDROID_KEYSTORE_PATH/g)?.length, 1, 'the keystore path is named only by the removal step');
  assert.doesNotMatch(text, /\b(base64|xxd|hexdump|od|keytool|tee)\b|\.jks\b/, 'no step decodes, dumps or copies the keystore (decode-keystore.sh does that)');
  // The version names the release and goes into GITHUB_ENV, so it must be digits and dots only.
  // printf %b builds the value inside bash: Windows drops a newline passed straight in argv.
  const version = (v) => spawnSync('bash', ['-c', 'bash scripts/android/version.sh "$(printf %b "$1")"', '_', v], { cwd: ROOT, encoding: 'utf8' });
  for (const bad of ['1.0', 'v1.0.3-x', '1.0.3\\nX=1', '../1.0.3', '1.0.3 ', '']) assert.notEqual(version(bad).status, 0, JSON.stringify(bad));
  assert.equal(version('v1.0.3').stdout, '1.0.3\n');
  // Gradle runs with the passwords in its environment, so the wrapper it downloads and runs must be the one Gradle published.
  if (existsSync(join(ROOT, 'android/gradlew'))) {
    const v = at(/uses: gradle\/actions\/wrapper-validation@/);
    assert.ok(v >= 0 && v < build, 'the Gradle wrapper is validated before the build');
    assert.match(read('android/gradle/wrapper/gradle-wrapper.properties'), /^distributionSha256Sum=[0-9a-f]{64}\s*$/m, 'the Gradle download is pinned by hash');
  }
});

// ---------- CI-07 / CI-08 / CI-09 the schema is applied by hand, never by CI (ea462bf) ----------
// The owner pastes supabase/schema.sql in the SQL Editor and the master checks it by fingerprint. So no workflow may hold a
// database URL or password (one leak would expose every row), and no doc may ask the owner to put one into GitHub.
const DB_SECRET = /\b[A-Z][A-Z0-9_]*(?:DB|DATABASE|POSTGRES|PG)_?(?:URL|URI|DSN|PASSWORD|PASS)\b/;
const dbUrlAsks = (text) => text.split('\n').filter((l) => DB_SECRET.test(l) || /postgres(?:ql)?:\/\/[^\s'"`]*@/.test(l)
  || (/\b(secret|environment|GitHub|Actions)\b/i.test(l) && /\b(database|DB) (URL|password|connection string)\b/i.test(l) && !/\b(never|not|no)\b/i.test(l)));

test('CI-07 no workflow applies the schema or connects to the database; schema.sql stays one all-or-nothing transaction', () => {
  assert.deepEqual(workflows.filter(({ text }) => /\bpsql\b|supabase\s+(db|migration)\b|schema\.sql|\bpg_(dump|restore)\b|postgres(ql)?:\/\//.test(text)).map(({ name }) => name), []);
  const schema = read('supabase/schema.sql').replace(/--[^\n]*/g, '');
  assert.ok(/^\s*begin\s*;/i.test(schema) && /commit\s*;\s*$/i.test(schema), 'schema.sql must be all-or-nothing when pasted');
});

test('CI-07b no workflow, README, .env.example or CONTRACT names or asks for a database URL or password secret', () => {
  for (const { name, text } of workflows) assert.deepEqual(dbUrlAsks(text), [], name);
  for (const doc of ['README.md', '.env.example', 'docs/CONTRACT.md']) if (existsSync(join(ROOT, doc))) assert.deepEqual(dbUrlAsks(read(doc)), [], doc);
  // The rule itself (self-check): it catches the old secret and the 03b2e28 error text, and lets the "never" rule stand.
  assert.ok(dbUrlAsks('SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}').length && dbUrlAsks('BACKUP_DATABASE_URI=x').length);
  assert.ok(dbUrlAsks('Add the database URL as a GitHub environment secret.').length);
  assert.deepEqual(dbUrlAsks('Never put the service_role key, the database password or a connection string anywhere in the repo.'), []);
});

const stepsOfJob = (job) => (job.split(/^\s+steps:\s*$/m)[1] ?? '').split(/\n\s+- (?=[\w-]+:)/).slice(1);
test('CI-09 ci-deploy.yml goes red, never silently green, when a Cloudflare secret is missing', () => {
  const deploy = jobsOf(wf('ci-deploy.yml')).deploy ?? '';
  const check = stepsOfJob(deploy).find((st) => /CLOUDFLARE_API_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN/.test(st) && /\brun:/.test(st));
  assert.ok(check, 'a step checks the Cloudflare secrets before deploying');
  assert.match(check, /-z "\$CLOUDFLARE_API_TOKEN"/);
  assert.match(check, /-z "\$CLOUDFLARE_ACCOUNT_ID"/);
  assert.match(check, /::error::[^\n]*\n\s*exit 1/, 'a missing secret fails the run');
  assert.doesNotMatch(wf('ci-deploy.yml'), /ready=false|::warning::[^\n]*secret/i, 'no green skip path');
  assert.ok(mainOnly(deploy), 'the secrets are only on main');
});

// What runs at deploy time: everything except function bodies (their DELETEs act on single rows at run time).
// DO blocks run at deploy time, so they are scanned too; there `drop constraint if exists <name>` is the one allowed drop.
function deployProblems(sql) {
  const top = sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\bcreate\s+(?:or\s+replace\s+)?function\b[\s\S]*?\bas\s+\$(\w*)\$[\s\S]*?\$\1\$/gi, '')
    .replace(/\bdo\s+\$(\w*)\$[\s\S]*?\$\1\$/gi, (doBlock) => doBlock.replace(/\bdrop\s+constraint\s+if\s+exists\s+\w+/gi, ''));
  return [...top.matchAll(/\b(drop\s+(?!(?:policy|function|trigger|view)\s+if\s+exists)\w+(?:\s+\w+)?|truncate\b|delete\s+from|alter\s+table\s+[\w.]+\s+(?:drop|alter\s+column\s+\w+\s+type)|update\s+[\w.]+\s+set)/gi)]
    .map((m) => m[0].replace(/\s+/g, ' '));
}

test('CI-08 schema.sql has no destructive statement outside function bodies (deploy guard)', () => {
  assert.deepEqual(deployProblems(read('supabase/schema.sql')), [], 'a destructive change needs a reviewed migration, not a silent deploy');
});

test('CI-08b the guard also reads DO blocks, and still lets function bodies delete rows', () => {
  const real = read('supabase/schema.sql');
  const doBlock = (body) => `${real}\ndo $$\nbegin\n  ${body}\nend $$;\n`;
  assert.deepEqual(deployProblems(doBlock('delete from public.attendance;')), ['delete from']);
  assert.deepEqual(deployProblems(doBlock('truncate public.attendance;')), ['truncate']);
  assert.deepEqual(deployProblems(doBlock("update public.profiles set role = 'hr';")), ['update public.profiles set']);
  assert.deepEqual(deployProblems(doBlock('alter table public.attendance drop constraint if exists some_check;')), []);
  assert.equal(deployProblems(doBlock('alter table public.attendance drop column status;')).length, 1);
  assert.equal(deployProblems(real + '\nalter table public.attendance drop constraint if exists some_check;').length, 1, 'outside a DO block it is still refused');
  const fn = real + '\ncreate or replace function public.x() returns void language plpgsql as $f$ begin delete from public.attendance; end $f$;';
  assert.deepEqual(deployProblems(fn), []);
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
  // serve.mjs imports these, so the copy cannot start without them
  for (const f of ['scripts/serve-test-mode.mjs', 'js/config.js']) writeFileSync(join(site, f), read(f));
  for (const f of ['.env', '.git/config', 'js/a.js']) writeFileSync(join(site, f), 'x');
  writeFileSync(join(site, 'package.json'), '{"type":"module"}'); // must parse: node reads it to load js/config.js
  writeFileSync(join(tmp, 'outside.txt'), 'SECRET');
  const srv = spawn(process.execPath, [join(site, 'scripts/serve.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    // an exit that already happened would never fire again and hang the suite
    const gone = srv.exitCode !== null || srv.signalCode !== null ? null : new Promise((ok) => srv.once('exit', ok));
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
