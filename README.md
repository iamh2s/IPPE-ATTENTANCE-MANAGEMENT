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

## Preview the app on your own computer

You need Node.js (version 26 is installed on this machine). Nothing else is installed.

```powershell
node scripts/serve.mjs
```

Open `http://localhost:5173/`. Press Ctrl+C in the terminal to stop it. Google sign-in works here only while `http://localhost:5173/` is in the Redirect URLs (Step 4). The preview answers only to `localhost:5173` and `127.0.0.1:5173`; other host names get an error on purpose.

Developers only: `npm ci` then `npm test` run the tests.

---

## What the automation does

| Workflow | When it runs | What it does |
|---|---|---|
| **CI and deploy** | Every pull request: tests only. Push to `main` or a manual run on `main`: tests, then deploy. | Runs the tests and a syntax check on `js/*.js`. On `main`, publishes `index.html`, `css/`, `js/` and `_headers` (when present) to Cloudflare Pages, using the `cloudflare` environment's secrets. Warns and skips the deploy if those secrets are missing. Warns if `js/config.js` is not filled in. |
| **Database schema deploy** | Push to `main` that changes `supabase/schema.sql`, or a manual run | Runs the tests, then applies `supabase/schema.sql` to the database, using the `production` environment (reviewer approval, then its secret). Warns and skips if `SUPABASE_DB_URL` is missing. Never runs `first_hr.sql`. |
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

### Monthly backup (5 minutes, first working day of each month)

1. Sign in as HR and open **Reports**. Choose last month and click **Export CSV**.
2. Open **Audit log**, choose last month, and click **Export CSV**.
3. Save both files in a folder that your company backs up.

The Supabase free plan does not include automatic backups for this app, so do this every month.

---

## Keep-alive and the free-tier limits

**Supabase pauses free projects** after about a week with no activity. The keep-alive workflow calls the database twice a week to prevent that.

If the app stops working, check the Supabase dashboard:

1. Open your project. If it says **paused**, click **Restore project** (the wording may differ slightly).
2. Wait a few minutes, then reload the app.
3. In the **Actions** tab, run the **Supabase keep-alive** workflow once.

Your data is kept while the project is paused. If you cannot restore the project, use your latest monthly CSV backups.

**GitHub turns off scheduled workflows** after 60 days with no activity in the repository, so the keep-alive would stop too. If that happens, the **Actions** tab shows a notice. Open the **Supabase keep-alive** workflow and click **Enable workflow**. Any commit to the repository counts as activity and prevents this.

---

## Project layout

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The web app. `js/config.js` holds the two public Supabase settings. |
| `supabase/` | `schema.sql` (tables and rules, applied automatically) and `first_hr.sql` (run once by hand). |
| `tests/` | Automated tests (`npm test`). |
| `scripts/` | `serve.mjs` (local preview) and `ping.mjs` (keep-alive). |
| `security/` | Security review notes and attack tests. |
| `.github/` | Workflows and the Dependabot settings. |
| `.env.example` | Local checklist of the settings (copy to `.env`, which is never published). |
| `.gitattributes` | Keeps line endings as LF in the repository, so Windows checkouts do not break scripts. |
