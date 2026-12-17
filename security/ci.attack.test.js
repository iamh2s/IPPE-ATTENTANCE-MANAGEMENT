// Security agent: repo, CI/CD and dev-server attack cases (security/ATTACKS.md §12, CI-01..CI-10).
// Static checks over the files in this repo plus a live probe of scripts/serve.mjs.
// Runs in `npm test`, so it also guards the DB deploy job (db-deploy.yml runs npm test first).
// Open findings are `todo` tests: they run and report but do not fail CI. Ids match security/REVIEW.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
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

// The backup key pair (THREAT_MODEL T-69): no key file may sit in the repo, and .gitignore names the one keygen.mjs writes.
test('CI-01e no private-key file in the repo, and .gitignore covers the file keygen.mjs writes', (t) => {
  const keyFiles = [...walk(ROOT)].map((p) => relative(ROOT, p).replaceAll('\\', '/'))
    .filter((rel) => /\.(pem|key|p12|pfx)$/i.test(rel) && rel !== 'scripts/backup/backup-public-key.pem');
  assert.deepEqual(keyFiles, []);
  // Pinned: a swapped public key would send every future backup to someone else. A new key means a new hash here, in review.
  const pubFile = join(ROOT, 'scripts/backup/backup-public-key.pem');
  assert.ok(existsSync(pubFile), 'scripts/backup/backup-public-key.pem is missing');
  assert.match(read('scripts/backup/backup-public-key.pem'), /^-----BEGIN PUBLIC KEY-----/, 'the public key file holds something else');
  assert.doesNotMatch(read('scripts/backup/backup-public-key.pem'), /PRIVATE/, 'the public key file holds a private key');
  assert.equal(createHash('sha256').update(readFileSync(pubFile)).digest('hex'),
    'eb57308a6ebf736bb6e88d27f75df80d1b1375674e966a7a63587f588091aed5', 'the backup public key is not the pinned one');
  if (!existsSync(join(ROOT, 'scripts/backup/keygen.mjs'))) return t.todo('keygen.mjs not landed');
  const name = read('scripts/backup/keygen.mjs').match(/['"`]([\w.-]*private-key[\w.-]*\.pem)['"`]/)?.[1];
  assert.ok(name, 'keygen.mjs names no private-key file');
  const gi = read('.gitignore').split('\n').map((l) => l.trim());
  assert.ok(gi.includes(name), `.gitignore must name ${name}`);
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
    'db-deploy.yml': { deploy: ['SUPABASE_DB_URL'] },
    'ci-deploy.yml': { deploy: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'] },
  };
  for (const { name, text } of workflows) {
    // Workflow-level env reaches every job and step, including third-party actions.
    assert.doesNotMatch(text.slice(0, text.search(/^jobs:\s*$/m)), /secrets\./, `${name}: secrets above jobs:`);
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

// The repo is public: Actions logs are public and artifacts are downloadable by any signed-in GitHub user.
// The backup runs in a separate PRIVATE repo (CI-14 checks its template), so no workflow here reads data or stores anything.
test('CI-02b no workflow traces commands, prints a secret, saves an artifact, exports data or uploads anything', () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /set -x|set -o xtrace|bash -x|\bprintenv\b|^\s*env\s*$|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG/m, `${name}: tracing or an env dump`);
    assert.doesNotMatch(text, /\b(echo|printf)\b[^\n]*\$\{?\w*(DB_URL|PASSPHRASE|TOKEN|PASSWORD|ACCOUNT_ID|ACCESS_KEY|SECRET)/, `${name}: prints a secret`);
    assert.doesNotMatch(text, /upload-artifact|actions\/cache|download-artifact/, `${name}: artifacts or caches are public in a public repo`);
    assert.doesNotMatch(text, /pg_dump|pg_restore|\\copy|\bCOPY\b|scripts\/backup|backup\.ps1|put-object|\baws\b|r2\.cloudflarestorage|rclone|\b7z\b|gh release|SUPABASE_BACKUP_DB_URL/,
      `${name}: a public workflow exports data or uploads`);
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
  // Repository secrets are fine only in the private backup repo (Free private repos have no environments).
  const readme = read('README.md');
  for (const m of readme.matchAll(/New repository secret/g)) {
    assert.match(readme.slice(Math.max(0, m.index - 1500), m.index + 300), /ippe-attendance-backups/, 'README tells the owner to add a repository secret to the public repo');
  }
});

test('CI-02d no public workflow references the backup secret or the export script (the job lives in the private repo)', () => {
  const hits = workflows.filter(({ text }) => /SUPABASE_BACKUP_DB_URL|export\.mjs/.test(text)).map(({ name }) => name);
  assert.deepEqual(hits, []);
});

const BACKUP_DB_SECRET = 'SUPABASE_BACKUP_DB_URL';
const stepsOf = (job) => (job.split(/^\s+steps:\s*$/m)[1] ?? '').split(/\n\s+- (?=[\w-]+:)/).slice(1);
const SHA = 'a'.repeat(40);

// ---------- CI-14 the backup job template for the PRIVATE repo (scripts/backup/backup-repo-workflow.yml, THREAT_MODEL 5.17) ----------
// The owner copies this file into iamh2s/ippe-attendance-backups as .github/workflows/backup.yml. It is not a workflow here.
// Contract: schedule (+ manual) only; contents: write and nothing else; GitHub's own SHA-pinned actions; the public code checked out at
// a full commit SHA without credentials; the DB URL only in the export step and the token only in gh steps; releases only for .bin
// files under daily-/monthly- tags, and deletes only of such tags.
const TEMPLATE = 'scripts/backup/backup-repo-workflow.yml';
const tokens = (cmd) => [...cmd.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|[^\s"']+/g)].map((m) => m[0].replace(/^["']|["']$/g, ''));
const segments = (run) => run.replace(/\\\n\s*/g, ' ').split(/\n|;|&&|\|\||\bthen\b|\bdo\b|\belse\b/).map((s) => s.trim()).filter(Boolean);
const PRUNE_PATTERNS = ['^daily-[0-9]{4}-[0-9]{2}-[0-9]{2}$', '^monthly-[0-9]{4}-[0-9]{2}$'];
const backupTemplateProblems = (raw) => {
  const p = [];
  const text = raw.replace(/^\s*#[^\n]*\n/gm, '').replace(/\s+#[^\n'"]*$/gm, ''); // YAML comments (not ${#arr[@]} or quoted #)
  const on = text.match(/^on:\s*\n((?: {2,}[^\n]*\n|\s*\n)+)/m)?.[1] ?? '';
  const triggers = [...on.matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
  if (!triggers.includes('schedule') || triggers.some((t) => !['schedule', 'workflow_dispatch'].includes(t))) p.push(`triggers must be schedule (+ workflow_dispatch) only: ${triggers}`);
  if (/^\s+inputs:/m.test(on)) p.push('workflow_dispatch inputs are attacker-chosen text');
  const perms = [...text.matchAll(/^\s*permissions:\s*(.*)\n((?:\s{2,}[\w-]+:\s*\w+\s*\n)*)/gm)];
  const scopes = perms.flatMap((m) => [m[1].trim(), ...[...m[2].matchAll(/([\w-]+):\s*(\w+)/g)].map((s) => `${s[1]}: ${s[2]}`)]).filter(Boolean);
  if (!perms.length || scopes.some((s) => s !== 'contents: write')) p.push(`permissions must be exactly contents: write (found: ${scopes.join(', ') || 'none'})`);
  const jobs = Object.entries(jobsOf(text));
  if (jobs.length !== 1) p.push(`exactly one job: ${jobs.map(([j]) => j)}`);
  const job = jobs[0]?.[1] ?? '';
  if (!/^\s+runs-on:\s*ubuntu-[\w.]+\s*$/m.test(job)) p.push('GitHub-hosted ubuntu runner only');
  if (/if:\s*\$?\{?\{?\s*(always|failure)\(\)|continue-on-error:\s*true/.test(text)) p.push('no step may run after a failure (pruning must follow a stored backup)');
  for (const [, ref, sha] of text.matchAll(/uses:\s*([^\s@#]+)@?(\S*)/g)) {
    if (!['actions/checkout', 'actions/setup-node'].includes(ref)) p.push(`action not allowed: ${ref}`);
    if (!/^[0-9a-f]{40}$/.test(sha)) p.push(`${ref} is not pinned to a full commit SHA`);
  }
  const checkouts = stepsOf(job).filter((s) => /uses:\s*actions\/checkout@/.test(s));
  if (!checkouts.length || checkouts.some((s) => !/persist-credentials:\s*false/.test(s))) p.push('every checkout needs persist-credentials: false');
  const code = checkouts.find((s) => /repository:\s*iamh2s\/IPPE-ATTENTANCE-MANAGEMENT\s*$/m.test(s));
  // The ref is a literal SHA, or ${{ env.X }} where X is set in env and a step before the checkout insists on 40 hex characters.
  const refVar = code?.match(/^\s+ref:\s*\$\{\{\s*env\.(\w+)\s*\}\}\s*$/m)?.[1];
  const steps = stepsOf(job);
  const refOk = code && (/^\s+ref:\s*['"]?[0-9a-f]{40}['"]?\s*$/m.test(code) || (refVar && new RegExp(`^\\s+${refVar}:\\s*\\S+`, 'm').test(text)
    && steps.slice(0, steps.indexOf(code)).some((st) => new RegExp(`"\\$${refVar}"\\s*=~\\s*\\^\\[0-9a-f\\]\\{40\\}\\$`).test(st) && /exit 1/.test(st))));
  if (!refOk || !/^\s+path:\s*code\s*$/m.test(code)) p.push('the public code is checked out at a full 40-hex commit SHA into code/');
  if (secretsIn(job.split(/^\s+steps:\s*$/m)[0]).length || /^ {2}env:/m.test(text.slice(0, text.search(/^jobs:\s*$/m)))) p.push('no workflow- or job-level env: each secret reaches only its own step');
  const all = [...new Set(secretsIn(text))];
  if (all.join() !== BACKUP_DB_SECRET) p.push(`the only secret is ${BACKUP_DB_SECRET} (found: ${all.join(', ') || 'none'}); the token is github.token`);
  const dbStepLine = /^(set -euo pipefail|if \[ -z "\$\w+" \]; then|fi|exit 1|echo "::error::[\w ]*"|(mkdir -p|cd) "\$RUNNER_TEMP\/[\w/-]*"|node "?(\$GITHUB_WORKSPACE\/)?code\/scripts\/backup\/export\.mjs"?( >\s*\/dev\/null)?|\|)$/;
  for (const step of stepsOf(job)) {
    const run = step.match(/run:\s*(\|[\s\S]*|[^\n]*)/)?.[1] ?? '';
    const hasDb = secretsIn(step).includes(BACKUP_DB_SECRET);
    const hasTok = /\$\{\{\s*(github\.token|secrets\.GITHUB_TOKEN)\s*\}\}/.test(step);
    if (hasDb && /\bnpm\b/.test(run)) p.push('npm runs in the step that holds the DB URL: every install script would see it');
    if (hasDb && (hasTok || !/code\/scripts\/backup\/export\.mjs/.test(run) || run.split('\n').map((l) => l.trim()).some((l) => l && !/\bnpm\b/.test(l) && !dbStepLine.test(l)))) p.push('the DB URL may only reach a step that runs code/scripts/backup/export.mjs and nothing else');
    if (hasTok && (/\bnode\b|\bnpm\b|\bnpx\b/.test(run) || !/\bgh release\b/.test(run))) p.push('the token may only reach gh release steps, never node or npm');
    const varOf = (x) => x.replace(/^"|"$/g, '').match(/^\$\{?(\w+)(?:\[\d+\])?\}?$/)?.[1];
    // A variable's values, following plain copies (file="${files[0]}") a few hops.
    const assigned = (v, depth = 3) => [...run.matchAll(new RegExp(`(?:^|\\s)${v}=([^\\n]*)`, 'g'))].map((m) => m[1].trim())
      .flatMap((a) => (depth && varOf(a) && varOf(a) !== v ? assigned(varOf(a), depth - 1) : [a]));
    for (const [, sub] of run.matchAll(/\bgh\s+(\S+(?:\s+\S+)?)/g)) {
      if (!/^(release (create|upload|delete|list|view)|api)\b/.test(sub)) p.push(`gh may only manage releases: gh ${sub}`);
    }
    const ownTags = [], deleteVars = [];
    for (const seg of segments(run)) {
      if (/\bgh api\b/.test(seg) && (/\s(-X|--method|-f|-F|--field|--raw-field|--input)\b/.test(seg) || !/"?repos\/\$\{?\w+\}?\/releases"?(\s|$)/.test(seg))) p.push(`gh api may only GET the release list: ${seg}`);
      const at = seg.search(/\bgh release (create|upload|delete)\b/);
      if (at < 0) continue;
      const [, , verb, ...rest] = tokens(seg.slice(at));
      const args = [];
      for (let i = 0; i < rest.length; i++) {
        if (/^(--repo|-R|--title|-t|--notes|-n|--target)$/.test(rest[i])) i++;
        else if (!rest[i].startsWith('-') && !/^(\d|&)?>/.test(rest[i]) && rest[i] !== '/dev/null') args.push(rest[i]);
      }
      const [tag, ...files] = args;
      if (/--notes-file|-F\b/.test(seg)) p.push('release notes come from a file: data could land in the notes');
      const tv = varOf(tag ?? '');
      const guarded = tv && new RegExp(`\\[\\[\\s*"?\\$\\{?${tv}\\}?"?\\s*=~\\s*\\^\\(?(daily|monthly)`).test(run);
      if (!/^(daily|monthly)-/.test(tag ?? '') && !guarded) p.push(`gh release ${verb} only on daily-/monthly- tags: ${tag}`);
      if (verb === 'delete' && files.length) p.push(`gh release delete takes one tag: ${args}`);
      if (verb === 'create') ownTags.push(tag ?? '');
      if (verb === 'delete') {
        // Prune only full daily-YYYY-MM-DD / monthly-YYYY-MM tags, and never this run's own releases.
        const pats = tv ? [...run.matchAll(new RegExp(`"\\$\\{?${tv}\\}?"\\s*=~\\s*(\\S+)`, 'g'))].map((m) => m[1]) : [];
        if (!pats.length || pats.some((x) => !PRUNE_PATTERNS.includes(x))) p.push(`prune deletes only exact daily-YYYY-MM-DD or monthly-YYYY-MM tags: ${pats.join(' ') || tag}`);
        if (tv) deleteVars.push(tv);
      }
      // Replacing an asset (--clobber) is only for a same-day re-run: never on a monthly- release.
      const dailyGuard = tv && new RegExp(`\\[\\[\\s*"?\\$\\{?${tv}\\}?"?\\s*=~\\s*\\^daily-`).test(run);
      if ((verb === 'upload' || /--clobber/.test(seg)) && !/^daily-/.test(tag ?? '') && !dailyGuard) p.push(`gh release upload/--clobber only on daily- tags: ${tag}`);
      if (verb !== 'delete' && (!files.length || files.some((f) => { const v = varOf(f); return v ? !(assigned(v).length && assigned(v).every((a) => /\.bin\b/.test(a))) : !/\.bin$/.test(f); }))) {
        p.push(`only .bin files may be stored: ${files.join(' ') || '(none)'}`);
      }
    }
    for (const tv of deleteVars) {
      const skip = run.split('\n').find((l) => /\bcontinue\b/.test(l) && ownTags.every((t) => l.includes(`"$${tv}" == "${t}"`)));
      if (!ownTags.length || !skip) p.push(`prune must skip this run's own releases (${ownTags.join(', ') || 'none created'})`);
    }
  }
  // Every backup release points at the same setup commit, so created_at/published_at would age them all together (D-10).
  if (/created_?at|published_?at/i.test(text)) p.push('releases are aged by the date in their tag, never by created_at or published_at');
  if (!/npm ci --omit=dev --ignore-scripts/.test(text) || /npm (install|i)\b|\bnpx\b/.test(text)) p.push('install with `npm ci --omit=dev --ignore-scripts` only');
  if (/set -x|set -o xtrace|bash -x|\bprintenv\b|^\s*env\s*$|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG/m.test(text)) p.push('tracing or an env dump');
  if (/\b(echo|printf)\b[^\n]*\$\{?\w*(DB_URL|PASSPHRASE|TOKEN|PASSWORD|SECRET)/.test(text)) p.push('prints a secret');
  const bad = text.match(/\b(curl|wget|rclone|scp|sftp|nc|cat|head|tail|less|more|xxd|od|hexdump|base64|gunzip|zcat|openssl|tee|psql|pg_dump|pg_restore|git push)\b|upload-artifact|download-artifact|actions\/cache|^\s+cache:|GITHUB_STEP_SUMMARY|>>?\s*"?\$GITHUB_(OUTPUT|ENV|PATH)|restore\.mjs|keygen\.mjs/m);
  if (bad) p.push(`forbidden in the backup job: ${bad[0].trim()}`);
  return p;
};
const GOOD_TEMPLATE = `name: Daily backup

on:
  schedule:
    - cron: '0 13 * * *'
  workflow_dispatch:

permissions:
  contents: write

concurrency:
  group: backup
  cancel-in-progress: false

jobs:
  backup:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@${SHA} # v6
        with:
          repository: iamh2s/IPPE-ATTENTANCE-MANAGEMENT
          ref: ${'b'.repeat(40)}
          path: code
          persist-credentials: false
      - uses: actions/setup-node@${SHA} # v6
        with:
          node-version: '22'
      - name: Install packages
        working-directory: code
        run: npm ci --omit=dev --ignore-scripts
      - name: Export and encrypt
        env:
          BACKUP_DB_URL: \${{ secrets.SUPABASE_BACKUP_DB_URL }}
        run: |
          set -euo pipefail
          mkdir -p "$RUNNER_TEMP/backup"
          cd "$RUNNER_TEMP/backup"
          node "$GITHUB_WORKSPACE/code/scripts/backup/export.mjs"
      - name: Store as a release
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          set -euo pipefail
          files=("$RUNNER_TEMP/backup"/*.bin)
          day=$(date -u +%F)
          month=$(date -u +%Y-%m)
          if gh release view "daily-$day" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
            gh release upload "daily-$day" "\${files[0]}" --repo "$GITHUB_REPOSITORY" --clobber
          else
            gh release create "daily-$day" "\${files[0]}" --repo "$GITHUB_REPOSITORY" --title "daily-$day" --notes "" > /dev/null
          fi
          if ! gh release view "monthly-$month" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
            gh release create "monthly-$month" "\${files[0]}" --repo "$GITHUB_REPOSITORY" --notes "" > /dev/null
          fi
          keep_daily=$(date -u -d '30 days ago' +%F)
          keep_monthly=$(date -u -d '365 days ago' +%Y-%m)
          gh api --paginate "repos/$GITHUB_REPOSITORY/releases" --jq '.[].tag_name' > "$RUNNER_TEMP/tags.txt"
          while read -r tag; do
            if [[ "$tag" == "daily-$day" || "$tag" == "monthly-$month" ]]; then continue; fi
            if { [[ "$tag" =~ ^daily-[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [[ "\${tag#daily-}" < "$keep_daily" ]]; } \\
              || { [[ "$tag" =~ ^monthly-[0-9]{4}-[0-9]{2}$ ]] && [[ "\${tag#monthly-}" < "$keep_monthly" ]]; }; then
              gh release delete "$tag" --repo "$GITHUB_REPOSITORY" --yes --cleanup-tag
            fi
          done < "$RUNNER_TEMP/tags.txt"
`;

test('CI-14 the private-repo backup template keeps its contract (contents: write only, pinned code, split secrets, .bin releases)', (t) => {
  if (!existsSync(join(ROOT, TEMPLATE))) return t.todo(`pending D-07: ${TEMPLATE} not landed`);
  // Includes the install rule: npm ci --omit=dev --ignore-scripts in a step of its own, never beside the DB URL (was CI-14c).
  assert.deepEqual(backupTemplateProblems(read(TEMPLATE)), []);
});

test('CI-14b the template check accepts the reference job and catches every way to widen it (self-check)', () => {
  assert.deepEqual(backupTemplateProblems(GOOD_TEMPLATE), []);
  const G = GOOD_TEMPLATE, r = (a, b) => G.replace(a, () => b);
  const bad = {
    'push trigger': r('  workflow_dispatch:\n', '  workflow_dispatch:\n  push:\n'),
    'pull_request trigger': r('  workflow_dispatch:\n', '  pull_request:\n'),
    'dispatch inputs': r('  workflow_dispatch:\n', '  workflow_dispatch:\n    inputs:\n      day:\n        type: string\n'),
    'extra permission': r('  contents: write\n', '  contents: write\n  actions: write\n'),
    'write-all': r('permissions:\n  contents: write\n', 'permissions: write-all\n'),
    'job-level permission': r('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    permissions:\n      id-token: write\n'),
    'self-hosted runner': r('runs-on: ubuntu-24.04', 'runs-on: self-hosted'),
    'third-party action': r('      - name: Install packages', `      - uses: some/action@${SHA}\n      - name: Install packages`),
    'action on a tag': r(`actions/setup-node@${SHA}`, 'actions/setup-node@v6'),
    'code checkout on main': r(`ref: ${'b'.repeat(40)}`, 'ref: main'),
    'code checkout short SHA': r(`ref: ${'b'.repeat(40)}`, 'ref: bbbbbbb'),
    'code checkout keeps credentials': r('          path: code\n          persist-credentials: false', '          path: code'),
    'job-level env secret': r('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    env:\n      BACKUP_DB_URL: ${{ secrets.SUPABASE_BACKUP_DB_URL }}\n'),
    'token in the export step': r('          BACKUP_DB_URL: ${{', '          GH_TOKEN: ${{ github.token }}\n          BACKUP_DB_URL: ${{'),
    'DB URL in a gh step': r('          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          files', '          GH_TOKEN: ${{ github.token }}\n          BACKUP_DB_URL: ${{ secrets.SUPABASE_BACKUP_DB_URL }}\n        run: |\n          set -euo pipefail\n          files'),
    'export step runs more': r('node "$GITHUB_WORKSPACE/code/scripts/backup/export.mjs"', 'node "$GITHUB_WORKSPACE/code/scripts/backup/export.mjs"\n          ls -la'),
    'a PAT': r('GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          files', 'GH_TOKEN: ${{ secrets.BACKUP_PAT }}\n        run: |\n          set -euo pipefail\n          files'),
    'node in a token step': r('          keep_daily=$(date', '          node code/scripts/x.mjs\n          keep_daily=$(date'),
    'plaintext asset': r('files=("$RUNNER_TEMP/backup"/*.bin)', 'files=("$RUNNER_TEMP/backup"/*.csv)'),
    'literal CSV asset': r('"daily-$day" "${files[0]}"', '"daily-$day" "attendance.csv"'),
    'clobber on a monthly release': r('gh release create "monthly-$month" "${files[0]}" --repo "$GITHUB_REPOSITORY" --notes "" > /dev/null', 'gh release upload "monthly-$month" "${files[0]}" --repo "$GITHUB_REPOSITORY" --clobber'),
    'upload of a non-.bin': r('"daily-$day" "${files[0]}" --repo "$GITHUB_REPOSITORY" --clobber', '"daily-$day" "$RUNNER_TEMP/backup/manifest.csv" --repo "$GITHUB_REPOSITORY" --clobber'),
    'upload of an extra file': r('"daily-$day" "${files[0]}" --repo "$GITHUB_REPOSITORY" --clobber', '"daily-$day" "${files[0]}" notes.txt --repo "$GITHUB_REPOSITORY" --clobber'),
    'upload to another tag': r('gh release upload "daily-$day"', 'gh release upload "v1.0"'),
    'other tag': r('gh release create "daily-$day"', 'gh release create "public-$day"'),
    'unguarded delete': r('[[ "$tag" =~ ^daily-[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && ', '').replace('[[ "$tag" =~ ^monthly-[0-9]{4}-[0-9]{2}$ ]] && ', () => ''),
    'delete any tag': r('gh release delete "$tag"', 'gh release delete "v1.0"'),
    'loose daily pattern': r('^daily-[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]', '^daily- ]]'),
    'loose monthly pattern': r('^monthly-[0-9]{4}-[0-9]{2}$ ]]', '^monthly-.* ]]'),
    'aged by created_at': r("--jq '.[].tag_name'", "--jq '.[] | [.tag_name, .created_at] | @tsv'"),
    "deletes this run's daily": r('"$tag" == "daily-$day" || ', ''),
    "deletes this run's monthly": r(' || "$tag" == "monthly-$month"', ''),
    'no skip of own releases': r('            if [[ "$tag" == "daily-$day" || "$tag" == "monthly-$month" ]]; then continue; fi\n', ''),
    'gh api delete': r('          keep_daily=$(date', '          gh api -X DELETE repos/x/y\n          keep_daily=$(date'),
    'gh api on another path': r('          keep_daily=$(date', '          gh api repos/x/y/contents/a\n          keep_daily=$(date'),
    'npm in the DB step': r('          mkdir -p "$RUNNER_TEMP/backup"', '          (cd code && npm ci --omit=dev --ignore-scripts)\n          mkdir -p "$RUNNER_TEMP/backup"'),
    'ref from an unchecked env var': r(`ref: ${'b'.repeat(40)}`, 'ref: ${{ env.CODE_REF }}').replace('    timeout-minutes: 15\n', () => '    timeout-minutes: 15\n    env:\n      CODE_REF: main\n'),
    'gh repo': r('          keep_daily=$(date', '          gh repo delete x --yes\n          keep_daily=$(date'),
    'notes from a file': r('--title "daily-$day" --notes ""', '--title "daily-$day" --notes-file "$RUNNER_TEMP/backup/manifest.csv"'),
    'runs after failure': r('      - name: Store as a release\n', '      - name: Store as a release\n        if: always()\n'),
    'install scripts run': r(' --ignore-scripts', ''),
    'dev deps installed': r('npm ci --omit=dev', 'npm ci'),
    'tracing': r('          set -euo pipefail\n          mkdir', '          set -x\n          mkdir'),
    'cat of data': r('          day=$(date', '          cat "$RUNNER_TEMP"/backup/*\n          day=$(date'),
    'artifact': r('      - name: Store as a release', `      - uses: actions/upload-artifact@${SHA}\n      - name: Store as a release`),
    'npm cache': r("node-version: '22'", "node-version: '22'\n          cache: npm"),
    'GITHUB_PATH write': r('          day=$(date', '          echo x >> "$GITHUB_PATH"\n          day=$(date'),
    'second job': G + '  other:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: true\n',
  };
  for (const [what, text] of Object.entries(bad)) {
    assert.notEqual(text, G, `mutation "${what}" did not apply`);
    assert.ok(backupTemplateProblems(text).length > 0, what);
  }
});

// ---------- CI-15 the backup scripts (scripts/backup/*.mjs) ----------
// The DB URL, the passphrase and row data must never reach a log (Actions logs are public), the connection must use TLS,
// export.mjs may write only the encrypted .bin, and restore.mjs works in memory and never takes a passphrase from argv or env.
const BACKUP_MJS = ['export.mjs', 'keygen.mjs', 'restore.mjs'];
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
      // Identifiers defined as file paths (const X = join(…) / resolve(…) / fileURLToPath(…)) are paths, not secrets.
      const isPath = (id) => new RegExp(`\\bconst ${id}\\s*=\\s*(join|resolve|fileURLToPath)\\(`).test(src);
      const ids = [...c.matchAll(/\b\w*(url|uri|dsn|conn\w*|pass\w*|secret|private\w*|token|row\w*)\b/gi)].map((m) => m[0]).filter((id) => !isPath(id));
      if (/process\.env/.test(c) || ids.length) p.push(`${f}: logs a secret or data: ${line.trim()}`);
      if (/(console\.\w+|\.write)\((?:[^()]*,\s*)?(e|err|error)\s*\)/.test(c)) p.push(`${f}: logs a whole error object (may carry the query, parameters or URL): ${line.trim()}`);
    }
    if (/ssl:\s*(false|'(disable|allow|prefer)')|rejectUnauthorized:\s*false|sslmode=(disable|allow|prefer)/.test(src)) p.push(`${f}: TLS is optional or unverified-by-choice`);
    if (/\bpostgres\(/.test(src) && !/ssl:\s*('require'|'verify-full'|\{[^}]*\bca\b)/.test(src)) p.push(`${f}: postgres() without ssl: 'require' (or verify-full / a ca)`);
    if (/process\.(argv|env)[^\n]*passphrase|passphrase\w*\s*=\s*process\.(argv|env)/i.test(src)) p.push(`${f}: the key passphrase from argv or env (shell history, process list, CI)`);
    if (PRIVATE_PEM.test(raw)) p.push(`${f}: holds a private key`); // a whole key, not code that names the header
    const writes = [...src.matchAll(/\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|openSync|copyFileSync|cpSync|mkdtempSync|mkdtemp|tmpdir)\s*\(([^\n]*)/g)];
    for (const [, fn, args] of writes) {
      if (f === 'restore.mjs') p.push(`restore.mjs: writes a file (${fn}): restore in memory`);
      if (!['export.mjs', 'lib.mjs', 'seal.mjs'].includes(f)) continue; // keygen.mjs writes the key pair
      const v = args.match(/^\s*(\w+)/)?.[1];
      const isBin = /^\s*['"`][^'"`]*\.bin['"`]/.test(args) || [v, ...args.matchAll(/\b(\w+)\b/g)].flatMap((x) => (Array.isArray(x) ? [x[1]] : [x]))
        .some((id) => id && new RegExp(`\\b(const|let)\\s+${id}\\s*=[^\\n]*\\.bin\\b`).test(src));
      if (!/^(writeFileSync|writeFile)$/.test(fn) || !isBin) p.push(`${f}: may write only the encrypted .bin (${fn}(${args.trim().slice(0, 40)}))`);
    }
  }
  const lib = strip(files['lib.mjs'] ?? '') + strip(files['seal.mjs'] ?? ''); // shared helpers count for every side
  const ex = strip(files['export.mjs'] ?? '') + lib, kg = strip(files['keygen.mjs'] ?? '') + lib, rs = strip(files['restore.mjs'] ?? '') + lib;
  for (const [re, what] of [[/createCipheriv\(\s*['"]aes-256-gcm['"]/, 'AES-256-GCM'], [/randomBytes\(\s*32\s*\)/, 'a random 32-byte data key'],
    [/randomBytes\(\s*12\s*\)/, 'a random 12-byte IV'], [/getAuthTag\(\)/, 'the GCM tag'], [/publicEncrypt\(/, 'RSA key wrap'],
    [/RSA_PKCS1_OAEP_PADDING/, 'OAEP padding'], [/oaepHash:\s*['"]sha256['"]/, 'OAEP-SHA256'], [/backup-public-key\.pem/, 'the committed public key']]) {
    if (!re.test(ex)) p.push(`export.mjs: missing ${what}`);
  }
  if (/createCipher\(|createCipheriv\(\s*['"]aes-\d+-(cbc|ecb|ctr|cfb|ofb)/.test(ex)) p.push('export.mjs: weak or unauthenticated cipher'); // a PKCS#8 key file's aes-256-cbc is fine
  const bits = Number(kg.match(/modulusLength:\s*(\d+)/)?.[1] ?? 0);
  if (!/generateKeyPair(Sync)?\(\s*['"]rsa['"]/.test(kg) || bits < 3072) p.push(`keygen.mjs: RSA of at least 3072 bits (found ${bits})`);
  const priv = kg.match(/privateKeyEncoding:\s*\{([^}]*)\}/)?.[1] ?? '';
  if (!/type:\s*['"]pkcs8['"]/.test(priv) || !/cipher:\s*['"]aes-256-\w+['"]/.test(priv) || !/passphrase/.test(priv)) p.push('keygen.mjs: the private key must be PKCS#8, encrypted with AES-256 and a passphrase');
  for (const [re, what] of [[/createDecipheriv\(\s*['"]aes-256-gcm['"]/, 'AES-256-GCM'], [/setAuthTag\(/, 'the GCM tag check'],
    [/privateDecrypt\(/, 'RSA unwrap'], [/oaepHash:\s*['"]sha256['"]/, 'OAEP-SHA256']]) {
    if (!re.test(rs)) p.push(`restore.mjs: missing ${what}`);
  }
  return p;
};
const GOOD_MJS = {
  'export.mjs': `import postgres from 'postgres';
import { createCipheriv, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const sql = postgres(process.env.SUPABASE_BACKUP_DB_URL, { ssl: 'require', max: 1 });
const pub = readFileSync(new URL('./backup-public-key.pem', import.meta.url), 'utf8');
const key = randomBytes(32), iv = randomBytes(12);
const c = createCipheriv('aes-256-gcm', key, iv);
const body = Buffer.concat([c.update(Buffer.from('gz')), c.final()]);
const wrapped = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
const out = \`ippe-attendance-\${new Date().toISOString().slice(0, 10)}.bin\`;
writeFileSync(out, Buffer.concat([wrapped, iv, c.getAuthTag(), body]));
console.log(\`Backup written: \${out} (\${body.length} bytes)\`);
`,
  'keygen.mjs': `import { generateKeyPairSync } from 'node:crypto';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 4096,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase } });
console.log('Key pair created.');
`,
  'restore.mjs': `import postgres from 'postgres';
import { createDecipheriv, privateDecrypt, constants } from 'node:crypto';
const key = privateDecrypt({ key: pem, passphrase, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, wrapped);
const d = createDecipheriv('aes-256-gcm', key, iv);
d.setAuthTag(tag);
const sql = postgres(url, { ssl: 'require', max: 1 });
console.error('Restore failed:', e.code ?? 'unknown');
`,
};

test('CI-15 scripts/backup/*.mjs never log secrets or data, use TLS, encrypt before writing, restore in memory', (t) => {
  const missing = BACKUP_MJS.filter((f) => !existsSync(join(ROOT, 'scripts/backup', f)));
  if (missing.length) return t.todo(`pending B-06: ${missing.join(', ')} not landed`);
  const all = readdirSync(join(ROOT, 'scripts/backup')).filter((f) => f.endsWith('.mjs'));
  assert.deepEqual(backupMjsProblems(Object.fromEntries(all.map((f) => [f, read(`scripts/backup/${f}`)]))), []);
});

// T-73: restore shows the backup and asks before it connects; VERSION.txt names the code commit the restore needs.
test('CI-15c restore asks "yes" before it connects, and VERSION.txt records CODE_REF', () => {
  const rs = read('scripts/backup/restore.mjs').replace(/^\s*\/\/[^\n]*$/gm, '');
  assert.match(rs, /\brestoreFile\(/, 'restore.mjs must go through restoreFile (summary, then "yes")');
  assert.doesNotMatch(rs, /\brunRestore\(/, 'restore.mjs must restore only through restoreFile');
  // The connection (and its password prompt) lives only in restoreFile's open(), which runs after "yes".
  const connects = rs.split('\n').filter((l) => /\b(connect|connectUrl|postgres)\(/.test(l));
  assert.ok(connects.length > 0 && connects.every((l) => /^\s*open:/.test(l)), `restore.mjs connects outside open(): ${connects.join(' | ')}`);
  assert.match(read('scripts/backup/lib.mjs'), /trim\(\) !== 'yes'\) return false;\s*await runRestore\(await open\(\)/, 'the answer is checked before open() connects');
  assert.match(read('scripts/backup/seal.mjs'), /process\.env\.CODE_REF/, 'versionText must record CODE_REF, not the private repo GITHUB_SHA');
});

test('CI-15b the backup script check accepts the reference scripts and catches each leak or weak setting (self-check)', () => {
  assert.deepEqual(backupMjsProblems(GOOD_MJS), []);
  const m = (file, from, to) => ({ ...GOOD_MJS, [file]: GOOD_MJS[file].replace(from, () => to) });
  const bad = {
    'env dumped': m('export.mjs', "console.log(`Backup", 'console.log(process.env.SUPABASE_BACKUP_DB_URL);\nconsole.log(`Backup'),
    'URL in a template': m('export.mjs', "console.log(`Backup", 'console.log(`connecting to ${dbUrl}`);\nconsole.log(`Backup'),
    'whole error logged': m('restore.mjs', "e.code ?? 'unknown')", 'e)'),
    'key path is fine, the passphrase is not': m('keygen.mjs', "console.log('Key pair created.');", 'console.log(`Key pair created with ${passphrase}`);'),
    'seal writes plaintext': { ...GOOD_MJS, 'seal.mjs': "writeFileSync(join(dir, 'bundle.json'), plain);\n" },
    'rows logged': m('export.mjs', "console.log(`Backup", 'console.log(rows);\nconsole.log(`Backup'),
    'ssl prefer': m('export.mjs', "ssl: 'require'", "ssl: 'prefer'"),
    'no ssl': m('restore.mjs', "{ ssl: 'require', max: 1 }", '{ max: 1 }'),
    'cert check off': m('export.mjs', "max: 1 }", 'max: 1, rejectUnauthorized: false }'),
    'plaintext CSV written': m('export.mjs', 'writeFileSync(out,', "writeFileSync('profiles.csv', 'x');\nwriteFileSync(out,"),
    'temp dir': m('export.mjs', 'writeFileSync(out,', "mkdtempSync('x');\nwriteFileSync(out,"),
    'CBC cipher': m('export.mjs', "'aes-256-gcm'", "'aes-256-cbc'"),
    'no OAEP-SHA256': m('export.mjs', ", oaepHash: 'sha256'", ''),
    '2048-bit RSA': m('keygen.mjs', '4096', '2048'),
    'private key unencrypted': m('keygen.mjs', " cipher: 'aes-256-cbc', passphrase", ''),
    'passphrase from argv': m('restore.mjs', 'const key =', 'const passphrase = process.argv[3];\nconst key ='),
    'passphrase from env': m('keygen.mjs', 'const {', 'const passphrase = process.env.BACKUP_PASSPHRASE;\nconst {'),
    'lib writes a CSV': { ...GOOD_MJS, 'lib.mjs': "export const save = (d) => createWriteStream(join(d, 'attendance.csv'));\n" },
    'restore writes plaintext': m('restore.mjs', 'd.setAuthTag(tag);', "d.setAuthTag(tag);\nwriteFileSync('people.csv', d.update(x));"),
    'no tag check': m('restore.mjs', 'd.setAuthTag(tag);\n', ''),
    'private key committed': m('keygen.mjs', 'console.log', `const K = \`${['-----BEGIN ENCRYPTED', 'PRIVATE KEY-----'].join(' ')}\n${'MIIJrTBXBgkqhkiG9w0BBQ0wSjApBgkqhkiG9w0BBQwwHAQI'.repeat(2)}\n${['-----END ENCRYPTED', 'PRIVATE KEY-----'].join(' ')}\`;\nconsole.log`),
  };
  // keygen --check refuses an unencrypted key by looking for the header: naming it is not holding a key.
  assert.deepEqual(backupMjsProblems({ ...GOOD_MJS, 'seal.mjs': (GOOD_MJS['seal.mjs'] ?? '') + "const ENC = pem.includes('-----BEGIN ENCRYPTED PRIVATE KEY-----');\n" }), []);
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
