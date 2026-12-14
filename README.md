# Attendance app

A free attendance system for about 120 people. The web page is hosted on GitHub Pages at **https://iamh2s.github.io/IPPE-ATTENTANCE-MANAGEMENT/**. The data lives in a free Supabase database. People sign in with their Google (Gmail) account.

- **HR** marks attendance for everyone, manages people, and exports reports.
- **Supervisors** mark attendance for their own team only.
- **Employees** see only their own attendance.

Everything costs nothing. You create the accounts yourself, in the order below. The code, tests and deploys are automated by GitHub Actions.

## What you need

- A Google account (Gmail)
- A GitHub account with access to **https://github.com/iamh2s/IPPE-ATTENTANCE-MANAGEMENT**
- A Supabase account (sign up at supabase.com)

---

## Step 1: Create the Supabase project

1. Go to supabase.com, sign in, and click **New project**.
2. Name it (for example `attendance-app`).
3. Set a **database password** and save it in a password manager. You need it in Step 7.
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
2. Set **Site URL** to `https://iamh2s.github.io/IPPE-ATTENTANCE-MANAGEMENT/`.
3. Under **Redirect URLs**, add these two, one per line:
   - `http://localhost:5173/`
   - `https://iamh2s.github.io/IPPE-ATTENTANCE-MANAGEMENT/`
4. Click **Save**.

## Step 5: Fill in the app's settings file

1. In the repository, open `js/config.js`.
2. In Supabase, click **Project Settings** (gear icon), then **API**.
3. Copy the **Project URL** into `SUPABASE_URL`. Copy the **anon public** key (also called the publishable key) into `SUPABASE_ANON_KEY`.
4. Save the file. It is published with the rest of the project.

The anon key is meant to be public, so it may live in the repository. Never put the `service_role` key, the database password or a connection string anywhere in the repository.

## Step 6: Turn on GitHub Pages

1. In the repository on GitHub, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.

After the next push to `main`, the **CI and deploy** workflow publishes the site.

## Step 7: Add the database connection secret

The workflow that applies the database schema needs a connection string. Use the **Session pooler** string, not the direct one: GitHub's runners have no IPv6, so the direct connection fails.

1. In Supabase, click the **Connect** button at the top of the project dashboard.
2. Choose the **Session pooler** tab and copy the connection string. It looks like `postgresql://postgres.YOUR-PROJECT-REF:[YOUR-PASSWORD]@aws-0-REGION.pooler.supabase.com:5432/postgres`.
3. Replace `[YOUR-PASSWORD]` with the database password from Step 1. If you lost it, reset it under **Project Settings → Database**.
4. In the repository, open **Settings → Secrets and variables → Actions**, click **New repository secret**, name it exactly `SUPABASE_DB_URL`, and paste the string.

Never share this string or paste it into an issue, a commit or a chat.

## Step 8: Create the "production" environment

1. In the repository, open **Settings → Environments**, and click **New environment**. Name it exactly `production`.
2. Optional but recommended: tick **Required reviewers** and add yourself. Then every database change waits for your approval before it runs.
3. Under **Deployment branches**, choose **Selected branches** and allow only `main`.

## Step 9: Protect the main branch

1. Open **Settings → Branches**, and click **Add rule**.
2. Branch name pattern: `main`.
3. Tick **Require a pull request before merging**.
4. Tick **Require status checks to pass before merging**, search for **CI tests**, and select it.
5. Click **Create** (or **Save changes**).

## Step 10: Apply the database and create the first HR user

The database schema is applied automatically. The workflow **Database schema deploy** runs on each push to `main` that changes `supabase/schema.sql`.

1. Check that the **Database schema deploy** workflow finished green in the **Actions** tab. If it failed because `SUPABASE_DB_URL` was missing, add the secret (Step 7), then open the workflow and click **Run workflow**.
2. Create the first HR user **by hand, once**. The automation never runs this file. In Supabase, click **SQL Editor**, then **New query**.
3. Open `supabase/first_hr.sql` in the repository. Replace the example email with your own Gmail address, copy the file, paste it into the query, and click **Run**.

## Step 11: Sign in for the first time

Open **https://iamh2s.github.io/IPPE-ATTENTANCE-MANAGEMENT/** and sign in with the Gmail address you put in `first_hr.sql`. You should see the HR screens.

---

## Preview the app on your own computer

You need Node.js (version 26 is installed on this machine). Nothing else is installed.

```powershell
node scripts/serve.mjs
```

Open `http://localhost:5173/`. Press Ctrl+C in the terminal to stop it. Google sign-in works here because `http://localhost:5173/` is in the Redirect URLs (Step 4).

Developers only: `npm ci` then `npm test` run the tests.

---

## What the automation does

| Workflow | When it runs | What it does |
|---|---|---|
| **CI and deploy** | Every pull request: tests only. Push to `main`: tests, then deploy. | Runs the tests and a syntax check on `js/*.js`. On `main`, publishes `index.html`, `css/` and `js/` to GitHub Pages. Warns (does not fail) if `js/config.js` is not filled in. |
| **Database schema deploy** | Push to `main` that changes `supabase/schema.sql`, or a manual run | Runs the tests, then applies `supabase/schema.sql` to the database. Never runs `first_hr.sql`. |
| **Supabase keep-alive** | Monday and Thursday, or a manual run | Calls the `ping` function so the free database is not paused. Skips with a notice until `js/config.js` is filled in. |
| **CodeQL** | Pull requests, pushes to `main`, and Sundays | Scans the JavaScript for security problems. |
| **Dependabot** | Weekly | Opens pull requests to update GitHub Actions and npm packages. |

Public repository rules that the workflows follow: no secrets are shared with pull requests from others, no database dumps or exports are ever saved as workflow artifacts or logs, and no secret is printed.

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
| `index.html`, `css/`, `js/` | The web app. `js/config.js` holds the two Supabase settings. |
| `supabase/` | `schema.sql` (tables and rules, applied automatically) and `first_hr.sql` (run once by hand). |
| `tests/` | Automated tests (`npm test`). |
| `scripts/` | `serve.mjs` (local preview) and `ping.mjs` (keep-alive). |
| `.github/` | Workflows and the Dependabot settings. |
