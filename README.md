# Attendance app

A free attendance system for about 120 people. The web page is hosted on Cloudflare Pages at **https://ippe-attendance.pages.dev/**. The data lives in a free Supabase database. People sign in with their Google (Gmail) account.

- **HR** marks attendance for everyone, manages people, and exports reports.
- **Supervisors** mark attendance for their own team only.
- **Employees** see only their own attendance.

Everything costs nothing. You create the accounts yourself, in the order below. The code, tests and deploys are automated by GitHub Actions.

## What you need

- A Google account (Gmail)
- A GitHub account with access to **https://github.com/iamh2s/IPPE-ATTENTANCE-MANAGEMENT**
- A Supabase account (sign up at supabase.com)
- A Cloudflare account (sign up at cloudflare.com, free)

---

## Step 1: Create the Supabase project

1. Go to supabase.com, sign in, and click **New project**.
2. Name it (for example `attendance-app`).
3. Set a **database password** and save it in a password manager. You need it in Step 8.
4. Pick the region closest to your office and choose the **Free** plan.
5. Wait a minute or two until the project dashboard opens.

## Step 2: Create the Google sign-in client

1. In Supabase, click **Authentication**, then **Sign In / Providers**, then **Google**. Leave this page open and copy the **Callback URL (for OAuth)**. It looks like `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`.
2. Open the Google Cloud Console (console.cloud.google.com). Use the project picker at the top to create a **New project** and select it.
3. Open **Google Auth Platform** (older name: **OAuth consent screen**). Fill in the app name (`Attendance`), a support email and a developer contact email (both yours), and set **Audience** to **External**.
4. Click **Publish app**. Google's "Testing" mode allows only 100 listed test users, and this app needs about 120 sign-ins. Publishing is free. The sign-in permissions used here (email, profile, openid) do not need a Google review.
5. Open **Clients** (or **Credentials**), click **Create client**, and choose **Web application**.
6. Under **Authorized redirect URIs**, click **Add URI** and paste the Callback URL from step 1. Click **Create**.
7. Copy the **Client ID** and the **Client secret**.

## Step 3: Turn on Google sign-in in Supabase

1. Back in Supabase, on **Authentication → Sign In / Providers**:
2. Open **Google**, switch it **on**, paste the **Client ID** and **Client secret**, and click **Save**.
3. Open **Email** and switch it **off**. Make sure **Phone** is **off**.
4. Leave **Allow new users to sign up** on. Google needs it to create each person's login the first time they sign in.

## Step 4: Set the allowed addresses

1. In Supabase, click **Authentication → URL Configuration**.
2. Set **Site URL** to `https://ippe-attendance.pages.dev/`.
3. Under **Redirect URLs**, add these two, one per line:
   - `http://localhost:5173/` (for local preview only, see the note below)
   - `https://ippe-attendance.pages.dev/`
4. Click **Save**.

If the first deploy (Step 11) shows a different address in its log, for example because the name was already taken, come back here and use that address instead.

**Note:** `http://localhost:5173/` lets any program on your computer that listens on port 5173 receive sign-in redirects. Once the live site works, remove that line here. If you still want to develop locally, create a separate free Supabase project for development and keep the localhost line only in that project.

## Step 5: Fill in the app's settings file

1. In the repository, open `js/config.js`.
2. In Supabase, click **Project Settings** (gear icon), then **API**.
3. Replace the placeholder `'YOUR_SUPABASE_URL'` with the **Project URL**. Replace `'YOUR_SUPABASE_ANON_KEY'` with the **anon public** key (also called the publishable key). Keep the quote marks.
4. Save the file. It is published with the rest of the project.

The browser reads only `js/config.js`. The repository also has `.env.example`: copy it to `.env` if you want a local checklist of the same values plus the private ones. `.env` is git-ignored, so it is never published. Do not put the private values into any tracked file.

The anon key is meant to be public, so it may live in `js/config.js`. Never put the `service_role` key, the database password or a connection string anywhere in the repository.

## Step 6: Create a Cloudflare API token and copy your Account ID

1. Sign in at dash.cloudflare.com.
2. Click your profile icon (top right), then **My Profile**, then **API Tokens**, then **Create Token**.
3. Choose **Create Custom token**. Give it a name (for example `github-pages-deploy`).
4. Under **Permissions**, add one row: **Account** → **Cloudflare Pages** → **Edit**. Leave the other rows empty.
5. Under **Account Resources**, choose your account. Under **TTL**, set an end date about one year from now, so the token expires on its own. Click **Continue to summary**, then **Create Token**.
6. Copy the token now. Cloudflare shows it only once. Keep it in your password manager.
7. Copy your **Account ID**. It is shown on the right side of the Cloudflare dashboard home page. It is a long string of letters and numbers.

## Step 7: Create the "cloudflare" environment and add its secrets

Use **environment secrets**, not repository secrets. An environment secret is given only to workflow runs on the branch you allow, so a workflow on any other branch cannot read it.

1. In the repository on GitHub, open **Settings → Environments**, and click **New environment**. Name it exactly `cloudflare`.
2. Under **Deployment branches and tags**, choose **Selected branches and tags**, add the rule **main**, and save.
3. Under **Environment secrets**, click **Add environment secret** and add these two, with exactly these names:
   - `CLOUDFLARE_API_TOKEN`: the token from Step 6
   - `CLOUDFLARE_ACCOUNT_ID`: the Account ID from Step 6

## Step 8: Create the "production" environment and add the database secret

1. Open **Settings → Environments**, and click **New environment**. Name it exactly `production`.
2. Tick **Required reviewers** and add yourself. **This is mandatory, not optional.** The database schema is applied automatically on every push to `main` that changes `supabase/schema.sql`, and a reviewer approval is the only human check before it runs on live data.
3. Under **Deployment branches and tags**, choose **Selected branches and tags**, add the rule **main**, and save.
4. Under **Environment secrets**, click **Add environment secret**, name it exactly `SUPABASE_DB_URL`, and paste the connection string from the next paragraph.

To get the connection string, use the **Session pooler** string, not the direct one: GitHub's runners have no IPv6, so the direct connection fails.

1. In Supabase, click the **Connect** button at the top of the project dashboard.
2. Choose the **Session pooler** tab and copy the connection string. It looks like `postgresql://postgres.YOUR-PROJECT-REF:[YOUR-PASSWORD]@aws-0-REGION.pooler.supabase.com:5432/postgres`.
3. Replace `[YOUR-PASSWORD]` with the database password from Step 1. If you lost it, reset it under **Project Settings → Database**.

Never share this string or paste it into an issue, a commit or a chat. If the secret is missing, the database step prints a warning and skips; the rest still runs.

## Step 9: Protect the main branch

1. Open **Settings → Branches**, and click **Add rule**.
2. Branch name pattern: `main`.
3. Tick **Require a pull request before merging**.
4. Tick **Require status checks to pass before merging**, search for **CI tests**, and select it.
5. Click **Create** (or **Save changes**).

## Step 10: Turn on the security settings

Do these once. They close the gaps a public repository leaves open.

**In GitHub, repository → Settings:**

1. **Code security and analysis:** turn on **Secret scanning** and **Push protection**.
2. **Actions → General → Workflow permissions:** choose **Read repository contents permission** (read-only by default).
3. **Actions → General:** untick **Allow GitHub Actions to create and approve pull requests**.
4. **Actions → General → Fork pull request workflows from outside collaborators:** choose **Require approval for all outside collaborators**.

**In Supabase, project dashboard:**

5. **Authentication → Sign In / Providers** (or **Settings → Authentication**): turn off **Allow anonymous sign-ins** and **Allow manual linking** if they are shown. Turn on **Secure email change** if it is shown.
6. **Settings → API**: under exposed schemas, keep only `public`. Do not add any private schema.
7. **Authentication → Sessions** (JWT expiry): set the expiry to **3600 seconds (1 hour)** or lower, so a stolen session stops working soon.

**On your accounts:**

8. Turn on two-factor authentication for GitHub, Cloudflare, Supabase and Google.
9. Do not share your GitHub, Cloudflare or Supabase logins. Use separate accounts for each person who needs access.

## Step 11: Run the deploy and check the result

1. Open the **Actions** tab, click **CI and deploy**, then **Run workflow**, choose branch `main`, and run it. (A push to `main` also starts it.)
2. Wait for the green tick. The **Deploy to Cloudflare Pages** job prints the site address. Compare it with Step 4.
3. Check the **Database schema deploy** workflow. It waits for your approval if you set a required reviewer (Step 8): approve it in the run page. If it warns that `SUPABASE_DB_URL` is missing, add the secret (Step 8), then open that workflow and click **Run workflow**.
4. If the deploy job says the Cloudflare secrets are missing, check that they are in the `cloudflare` environment (Step 7), not in the repository secrets.

## Step 12: Create the first HR user (by hand, once)

The automation never runs this file. In Supabase, click **SQL Editor**, then **New query**. Open `supabase/first_hr.sql` in the repository. Replace every `YOUR_GMAIL_HERE` with your own Gmail address, copy the file, paste it into the query, and click **Run**. If you run the file unedited, it shows an error and changes nothing.

## Step 13: Sign in for the first time

Open **https://ippe-attendance.pages.dev/** and sign in with the Gmail address you put in `first_hr.sql`. You should see the HR screens.

---

## Owner checklist (all free)

1. **Failure emails on, for both repos.** GitHub → Settings → Notifications → Actions: email for failed workflow runs. Do this for this public repo and for the private backup repo.
2. **Cloudflare Git integration off.** The site is uploaded by GitHub Actions. The `ippe-attendance` Pages project must not be connected to a Git repository.
3. **Google sign-in only.** Supabase → Authentication → Sign In / Providers: turn **Email** off and turn anonymous sign-ins off.
4. **After each release, check the backup.** In the private backup repo, the latest **Daily backup** run must be green, and `CODE_REF` in its `backup.yml` must be the release commit.
5. **Once a week, check the cron jobs.** In the Supabase SQL Editor, run `select j.jobname, d.status, d.start_time from cron.job_run_details d join cron.job j using (jobid) order by d.start_time desc limit 10;`. Every row must say `succeeded`.

---

## Preview the app on your own computer

You need Node.js (version 26 is installed on this machine). Nothing else is installed.

```powershell
node scripts/serve.mjs
```

Open `http://localhost:5173/`. Press Ctrl+C in the terminal to stop it. Google sign-in works here only while `http://localhost:5173/` is in the Redirect URLs (Step 4). The preview answers only to `localhost:5173` and `127.0.0.1:5173`; other host names get an error on purpose.

Developers only: `npm ci` then `npm test` run the tests.

### Test the app with a test project (local only)

To click through the app with real Google sign-in against a separate free **test** Supabase project, start the preview in test mode:

```powershell
node scripts/serve.mjs --test https://<ref>.supabase.co sb_publishable_...
```

Test mode changes only what the browser receives, not the files on disk. The page gets the test URL and publishable key, the Turnstile check is off locally, the page title starts with "TEST · ", and the console says `TEST MODE: using <test URL>. Files on disk are unchanged.` It refuses a URL that is not a `https://<20 letters or digits>.supabase.co` address, the live project from `js/config.js`, and any key that is not a publishable key (`sb_secret_` and `eyJ` keys are refused by name). The port stays 5173, because the test project's redirect URL is `http://localhost:5173/`. Never use the live project's URL or a secret key here. Without `--test` the app is served exactly as on disk.

---

## What the automation does

| Workflow | When it runs | What it does |
|---|---|---|
| **CI and deploy** | Every pull request: tests only. Push to `main` or a manual run on `main`: tests, then deploy. | Runs the tests and a syntax check on `js/*.js`. On `main`, publishes `index.html`, `css/`, `js/` and `_headers` (when present) to Cloudflare Pages, using the `cloudflare` environment's secrets. Warns and skips the deploy if those secrets are missing. Warns if `js/config.js` is not filled in. |
| **Database schema deploy** | Push to `main` that changes `supabase/schema.sql`, or a manual run | Runs the tests, then applies `supabase/schema.sql` to the database, using the `production` environment (reviewer approval, then its secret). Warns and skips if `SUPABASE_DB_URL` is missing. Never runs `first_hr.sql`. |
| **Daily backup** | Not in this repo | Runs in the private repo `ippe-attendance-backups`. It stores an encrypted copy of the data as a release. See Backups. |
| **Supabase keep-alive** | Monday and Thursday, or a manual run | Calls the `ping` function so the free database is not paused. Skips with a notice until `js/config.js` is filled in. |
| **CodeQL** | Pull requests, pushes to `main`, and Sundays | Scans the JavaScript for security problems. |
| **Dependabot** | Weekly | Opens pull requests to update GitHub Actions and npm packages. Review them; do not merge them blindly. |

Public repository rules that the workflows follow: no secrets are given to pull requests from others, no database dumps or exports are ever saved as workflow artifacts or logs, no secret is printed, third-party actions are pinned to full commit IDs, and install scripts are not run during installs.

Because `schema.sql` runs on every change, it must stay safe to run again on a live database. Only add to it. Never add `drop` or `truncate` statements to it.

---

## Everyday use

### Add people

Only HR can do this. Open **People**, then **Add person**:

1. Type the person's Gmail address exactly. Capital letters do not matter.
2. Enter their full name, employee code and department.
3. Tick **WFH eligible** only for people who may work from home.
4. Save. The person can sign in from now on.

### Make a supervisor

1. Open the person in **People** and set **Role** to **Supervisor**.
2. For each team member, open their record and set **Supervisor** to this person. A supervisor can mark only the people assigned to them.

### Add another HR user

Open the person in **People** and set **Role** to **HR**. The last active HR user cannot be removed or deactivated.

### Remove someone

Use **Deactivate**, not delete. It keeps their history and the audit log intact. Reactivate them later the same way.

### Status codes

HR can add, change or deactivate codes in **Status codes**.

---

## Backups (daily, in a private GitHub repo)

Every evening at 18:30 (Indian time), a job in a **private** repo, `ippe-attendance-backups`, in the HR GitHub account, copies the live attendance data, encrypts it, and saves it as a release there. The copy is read through the read-only role `backup_reader`, never the owner's own login. The free Supabase plan keeps no backups of its own, so this copy is the only one.

### How it runs

- It runs every day at 13:00 UTC (18:30 IST). You can also start it by hand from the **Actions** tab. Scheduled runs can start late.
- Each run makes a release `daily-YYYY-MM-DD` with one encrypted file, `ippe-attendance-YYYY-MM-DD.bin`. A second run on the same day replaces that day's file.
- The monthly copy, release `monthly-YYYY-MM`, is made by the first successful run of each month.
- Daily releases older than 30 days, and monthly releases older than 365 days, are deleted.
- The file is encrypted. Anyone with access to the repo can download it, but cannot open it without the private key and its passphrase.
- The export code comes from this public repo at a pinned commit (`CODE_REF` in the workflow). The developer moves that pin when the export code changes. Before moving it, the developer reviews `git diff <old>..<new> -- scripts/backup package.json package-lock.json`, because a swapped public key would send future backups to someone else.
- **When a release adds tables to the backup** (it changes `supabase/schema.sql`), do these in this order:
  1. Let the normal nightly backup run green first. That is the fresh copy.
  2. Apply `schema.sql`.
  3. The same day, move `CODE_REF` in the private backup repo to this release's commit.
  4. Run the backup by hand (**Actions → Daily backup → Run workflow**).
  5. Check that the new manifest lists every table the backup saves (7 now).

  Why: the old export code, still pinned, quietly backs up only the old tables. The new export code can't run until the schema is applied, so the pin has to move after it.

### One-time setup (owner, in this order)

1. **Create the private repo.** Signed in to the HR GitHub account, create a **private** repository named `ippe-attendance-backups`. Ticking **Add a README file** is optional.
2. **Make the key pair.** On this PC, in the project folder, run `node scripts/backup/keygen.mjs`.
   - Generate the passphrase in your password manager, at least 16 characters. A passphrase you make up yourself is not enough.
   - The private key file goes to your user folder. Copy it to a USB stick and to one other place: not GitHub and not the project folder. Keep it out of both GitHub accounts.
   - The public key lands in the project. The developer commits it.
   - Then run `node scripts/backup/keygen.mjs --check` and type the passphrase from paper. It must say OK.
3. **Apply the database role.** With your OK, the master agent uploads the code and applies the `backup_reader` database change. Then, in the Supabase SQL Editor, set its password to 32 or more letters and digits: `alter role backup_reader with login password 'CHOOSE-A-LONG-PASSWORD';`. Save the password in your password manager. Then delete that query from the SQL editor's saved snippets.
4. **Add the secret.** In the private repo, open **Settings → Secrets and variables → Actions**, choose **New repository secret**, and name it `SUPABASE_BACKUP_DB_URL`. Its value is the **Session pooler** string from Supabase, with the user changed to `backup_reader.vthxvazuzshcetnjihxy` and the password from step 3. Then open the **Variables** tab on the same page and add two variables, not secrets: `SUPABASE_URL` and `SUPABASE_ANON_KEY`, copied from `js/config.js`. The daily job uses them to keep the project awake.
5. **Add the workflow.** Signed in to the HR GitHub account, open the backup repo, choose **Add file → Create new file**, name it `.github/workflows/backup.yml`, and paste in the file the developer gives you: the template with the code commit filled in. That commit must already contain the committed public key; the developer handles this. Commit to `main`. If the repo is still empty, that first commit creates `main`.
6. **Run it once.** In the repo's **Actions** tab, open **Daily backup**, choose **Run workflow**, and check that a `daily-…` release appears under **Releases**.
7. **Download a backup.** In the private repo, open **Releases**, pick a date, and download the `.bin` file.
8. **Keep the accounts separate.** The backups and the code live in separate GitHub accounts. Turn on two-step sign-in (2FA) on both. Keep the private key file out of both accounts. Never add the code account as a collaborator on the backup repo.

### Restore (runbook)

Use this only if the live data is lost. It restores into a new Supabase project. Ask a developer to sit with you the first time.

1. Download the `.bin` file (step 7 above) and create a new Supabase project. The restore uses the code of the commit the backup names, not today's. To see that commit, do steps 2 and 4 here and type anything but `yes` at the question; that writes nothing. The developer then checks that commit out in a separate folder (`git worktree add ../restore <commit>`). Run that folder's `supabase/schema.sql` in the new project's SQL Editor, and do steps 2 to 4 in that folder.
2. In the project folder, run `npm ci --omit=dev --ignore-scripts` once.
3. Before running the restore, set the new project's **Session pooler** details, using the four PowerShell lines below with your values in place of the placeholders. Without them the restore falls back to localhost.

   ```powershell
   $env:PGHOST = "<pooler host>"
   $env:PGPORT = "5432"
   $env:PGUSER = "postgres.<new-project-ref>"
   $env:PGDATABASE = "postgres"
   ```

4. Run `node scripts/backup/restore.mjs file.bin --key ippe-backup-private-key.pem`, using the key file from your user folder or the USB copy. It asks for the key's passphrase, then shows the backup date, the code commit, the row counts and the HR emails, and asks you to type `yes` before it writes anything. Only then does it ask for the new project's postgres password. When it prints `Restore complete.`, run today's `supabase/schema.sql` in the SQL Editor, to bring the database up to the current code.
5. Point the app at the new project. The developer does the file and push steps:
   - In `js/config.js`, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the publishable key) to the new project's values. The developer commits and pushes to `main`, and the deploy picks it up.
   - In `index.html` (the Content-Security-Policy meta tag) and in `_headers`, add the new project's host (`<project-ref>.supabase.co`) to `connect-src`, in both places.
   - In the new Supabase project, under **Authentication**, turn on the Google provider with your Google client ID and secret. Under **URL Configuration**, set the **Site URL** and **Redirect URLs** to the app's address.
   - In the GitHub repository's secrets, set `SUPABASE_DB_URL` (environment `production`, used by the database deploy) to the new project's string. The Cloudflare secrets do not change.
   - In the new project, do the `backup_reader` password step (setup step 3). Then, in the private backup repo, set the `SUPABASE_BACKUP_DB_URL` secret to the new project's `backup_reader` string.
6. Check the people, attendance and audit pages in the app, then sign in with your HR account.

If the restore says the backup's columns don't match, or fails with a database message, it did not use the backup's code. Start again in a new project with `supabase/schema.sql` and the restore from the code commit the summary shows (step 1), then run today's `supabase/schema.sql`.

### See what is inside a backup

To look at a backup's data without restoring it, open the `.bin` file into CSV files that Excel reads. This needs only Node: no `npm ci`, no database and no internet. In the project folder, run this with your file's date:

```powershell
node scripts/backup/view.mjs "$env:USERPROFILE\Downloads\ippe-attendance-YYYY-MM-DD.bin" --key "$env:USERPROFILE\ippe-backup-private-key.pem" --out "$env:USERPROFILE\backup-view"
```

It asks for the key's passphrase, prints the rows per table, then writes one CSV per table and `VERSION.txt` into the `--out` folder. That folder must be new or empty, and outside the project folder and OneDrive. A cell that Excel would run as a formula gets a `'` in front. The files hold personal data in plain text: when you are done, delete the folder with the line it prints, for example:

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\backup-view"
```

### Extra copy: the monthly HR exports

Still worth doing, as a second copy you can read without any tools. On the first working day of each month, sign in as HR, open **Reports**, choose last month and click **Export CSV**. Then open **Audit log**, choose last month, and click **Export CSV**. Save both in a folder your company backs up.

Once a month, also download the newest `monthly-` file from the private repo's **Releases** to a USB stick or another offline folder. Once a year, run the check to make sure the paper still matches.

---
## Sign-in bot check (Turnstile)

The sign-in page runs a bot check (Cloudflare Turnstile) before Google sign-in. It only deters casual bots, so it is not a security control on its own.

1. In the Cloudflare dashboard, open **Turnstile**, click **Add widget**, set the hostname to `ippe-attendance.pages.dev` only, and choose **Managed** mode. If you later use your own domain, add it to the widget's hostnames too.
2. Send the developer the **site key**. It is public, so sending it is safe.
3. In Cloudflare, open the Pages project, go to **Settings → Variables and Secrets**, choose **Production**, and add `TURNSTILE_SECRET` with type **Secret**. Never put this value in chat, on GitHub, or in any file. It takes effect from the next deployment.
4. The developer puts the site key in `js/config.js` and pushes. That deployment picks up both settings.
5. If the check cannot load, or our check or Cloudflare stops answering, sign-in still works, because the check fails open. If the widget itself shows an error on every try (for example, the hostname in step 1 is wrong), switch the check off as below and fix the widget. To switch the check off completely, set `TURNSTILE_SITE_KEY` to `''` in `js/config.js` and push.

## Check-in and zones: limits

Check-in only works inside a work zone (a circle set on the Zones page by a supervisor or HR). Know what this can and cannot do:

- The zone check works only while the app is open on the person's phone or computer, with location turned on. The app checks the position every 2 minutes while the page is visible. A closed or hidden page sends nothing, so nobody is checked out from a pocket.
- It trusts the position the device reports. A fake-location app can fool it. It is a guard against honest mistakes, not a security control.
- GPS indoors is rough, often tens of metres off. That is why a zone is never smaller than 100 m (150 m is the default).
- People who are allowed to work from home are exempt from the zone check.
- If a person leaves the zone, the server checks them out automatically. That day shows "Auto" next to the Out time and counts no overtime.

## Keep-alive and the free-tier limits

**Supabase pauses free projects** after about a week with no activity. The keep-alive workflow calls the database twice a week, and the private daily backup job calls it every day, to prevent that. The daily job turns red when this public repo has had no push for 50 days, which gives you time to act before GitHub stops the keep-alive workflow.

If the app stops working, check the Supabase dashboard:

1. Open your project. If it says **paused**, click **Restore project** (the wording may differ slightly).
2. Wait a few minutes, then reload the app.
3. In the **Actions** tab, run the **Supabase keep-alive** workflow once.

Your data is kept while the project is paused. If you cannot restore the project, use your latest backup file (see Backups).

**GitHub turns off scheduled workflows in public repositories** after 60 days with no repository activity. This repository is public, so the **Supabase keep-alive** workflow can stop without any error. The daily backup lives in a private repo, which this rule does not apply to. GitHub's documentation does not say that it sends a notice when this happens.

- Once a month, open the **Actions** tab. If a workflow is shown as disabled, click it and then click **Enable workflow**.
- A change to a workflow's schedule (its `cron` line) made by someone with write access also turns that workflow back on.

---

## Project layout

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The web app. `js/config.js` holds the two public Supabase settings. |
| `supabase/` | `schema.sql` (tables and rules, applied automatically) and `first_hr.sql` (run once by hand). |
| `tests/` | Automated tests (`npm test`). |
| `scripts/` | `serve.mjs` (local preview) and `ping.mjs` (keep-alive). `scripts/backup/` holds the export and restore code for the daily backup. |
| `security/` | Security review notes and attack tests. |
| `.github/` | Workflows and the Dependabot settings. |
| `.env.example` | Local checklist of the settings (copy to `.env`, which is never published). |
| `.gitattributes` | Keeps line endings as LF in the repository, so Windows checkouts do not break scripts. |
