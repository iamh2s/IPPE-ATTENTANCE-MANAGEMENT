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

Never share this string or paste it into an issue, a commit or a chat. If the secret is missing, the database step fails with a message and applies nothing.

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

1. **Failure emails on.** GitHub → Settings → Notifications → Actions: turn on email for failed workflow runs, for this repo. For the Google Drive backup, set the trigger's failure emails as in step 5 of its setup.
2. **Cloudflare Git integration off.** The site is uploaded by GitHub Actions. The `ippe-attendance` Pages project must not be connected to a Git repository.
3. **Google sign-in only.** Supabase → Authentication → Sign In / Providers: turn **Email** off and turn anonymous sign-ins off.
4. **After each release, check the backup.** In the Apps Script project, open **Executions**. The latest `backup` run must say **Completed**, and the **IPPE Attendance backups** folder in Google Drive must have today's folder, `ippe-attendance-YYYY-MM-DD`, with a `manifest.json` inside.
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
| **CI and deploy** | Every pull request: tests only. Push to `main` or a manual run on `main`: tests, then deploy. | Runs the tests and a syntax check on `js/*.js`. On `main`, publishes `index.html`, `css/`, `js/` and `_headers` (when present) to Cloudflare Pages, using the `cloudflare` environment's secrets. Fails, without deploying, if those secrets are missing. Fails, without deploying, if `js/config.js` is not filled in. |
| **Database schema deploy** | Push to `main` that changes `supabase/schema.sql`, or a manual run | Runs the tests, then applies `supabase/schema.sql` to the database, using the `production` environment (reviewer approval, then its secret). Fails, without applying anything, if `SUPABASE_DB_URL` is missing. Never runs `first_hr.sql`. |
| **Daily backup** | Not in this repo | Runs in Google Drive, as a Google Apps Script, not in GitHub. See Daily backup to Google Drive. |
| **Supabase keep-alive** | Monday and Thursday, or a manual run | Calls the `ping` function so the free database is not paused. Fails with a message until `js/config.js` is filled in. |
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

## Daily backup to Google Drive

Every night, a Google Apps Script in your Google account reads every table through two database functions. It saves one folder per day, `ippe-attendance-YYYY-MM-DD`, in the Google Drive folder **IPPE Attendance backups**. Each folder holds gzip files of up to 50,000 rows per table, and a `manifest.json` written last. The folder is named `(incomplete)` until it is whole. It keeps the last 30 days, plus the earliest day of each month for a year, and trashes the rest.

The code is `scripts/backup/drive-backup.gs`, with its manifest `scripts/backup/appsscript.json`. The site's code stays on GitHub. The backup does not use GitHub at all.

If a run fails, the script stops before it saves anything, and Google emails you (step 5 below).

### The owner's 10-minute setup

1. **Create the script.** Go to **script.google.com**, click **New project**, and paste the contents of `drive-backup.gs` into `Code.gs`. Then open **Project Settings**, tick **Show "appsscript.json" manifest file in editor**, and paste the contents of `appsscript.json` into it.
2. **Make the backup key.** In the Supabase SQL Editor, run `select private.new_backup_key();`. Copy the result into your password manager. It is a secret.
3. **Set the Script Properties.** In **Project Settings → Script Properties**, add three properties:
   - `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`: the two values from `js/config.js`. Both are public.
   - `BACKUP_KEY`: the key from step 2.
4. **Run `setup()` once.** In the editor, choose `setup` and click **Run**, then allow access when Google asks. Running it again still leaves one daily trigger, between 01:00 and 02:00 India time. To test, choose `backup` and run it; it should create today's folder in the backup folder. The first run stores the backup folder's id in `FOLDER_ID` by itself; you do not set it.
5. **Turn on failure emails.** Open the **Triggers** page (the clock icon), click **Notification settings**, and choose **Notify me immediately** for failures.

### How to restore

1. Create a new Supabase project. In its SQL editor, paste `supabase/schema.sql` from the release in use on the backup's date, and run it.
2. In Google Drive, open **IPPE Attendance backups**, open the day's folder `ippe-attendance-YYYY-MM-DD` (not one still named `(incomplete)`), download it (Drive sends a zip), and unzip it.
3. From a checkout of that same release, run `npm ci --ignore-scripts`, then `node scripts/backup/restore.mjs <folder>`. It checks the whole folder before it connects, shows the backup's date, the row count per table and the HR emails, and asks you to type `yes`. Anything else stops it with nothing written. It then asks for the new project's `postgres` connection string, without echoing it.
4. Run today's `supabase/schema.sql` to bring the restored database up to the current code.

---

### Extra copy: the monthly HR exports

Still worth doing, as a second copy you can read without any tools. On the first working day of each month, sign in as HR, open **Reports**, choose last month and click **Export CSV**. Then open **Audit log**, choose last month, and click **Export CSV**. Save both in a folder your company backs up.

Once a month, also download the folder for the 1st of the month (`ippe-attendance-YYYY-MM-01`) from the **IPPE Attendance backups** folder in Google Drive to a USB stick or another offline folder. Once a year, run the check to make sure the paper still matches.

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

**Supabase pauses free projects** after about a week with no activity. The keep-alive workflow calls the database twice a week, and the daily Google Drive backup calls it every day, to prevent that.

If the app stops working, check the Supabase dashboard:

1. Open your project. If it says **paused**, click **Restore project** (the wording may differ slightly).
2. Wait a few minutes, then reload the app.
3. In the **Actions** tab, run the **Supabase keep-alive** workflow once.

Your data is kept while the project is paused. If you cannot restore the project, use your latest backup file (see Daily backup to Google Drive).

**GitHub turns off scheduled workflows in public repositories** after 60 days with no repository activity. This repository is public, so the **Supabase keep-alive** workflow can stop without any error. The daily backup runs in Google Drive, not on GitHub, so it keeps calling the database even if GitHub turns this workflow off. GitHub's documentation does not say that it sends a notice when this happens.

- Once a month, open the **Actions** tab. If a workflow is shown as disabled, click it and then click **Enable workflow**.
- A change to a workflow's schedule (its `cron` line) made by someone with write access also turns that workflow back on.

---

## Project layout

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The web app. `js/config.js` holds the two public Supabase settings. |
| `supabase/` | `schema.sql` (tables and rules, applied automatically) and `first_hr.sql` (run once by hand). |
| `tests/` | Automated tests (`npm test`). |
| `scripts/` | `serve.mjs` (local preview) and `ping.mjs` (keep-alive). `scripts/backup/` holds the Google Drive backup script (`drive-backup.gs`, `appsscript.json`). The older encrypted-export code there is not run by any workflow. |
| `security/` | Security review notes and attack tests. |
| `.github/` | Workflows and the Dependabot settings. |
| `.env.example` | Local checklist of the settings (copy to `.env`, which is never published). |
| `.gitattributes` | Keeps line endings as LF in the repository, so Windows checkouts do not break scripts. |
