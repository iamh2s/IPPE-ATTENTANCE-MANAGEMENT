# Attendance System: Plan (simple version)

## What we are building

A free web app, one page for everyone:

- **HR** marks attendance for about 120 employees, manages employees and admins, and exports reports.
- **Employees** sign in with Google and see only their own attendance.

Tech: plain HTML/CSS/JS on GitHub Pages (free) + Supabase (free database and Google login).

## Rules we are following

| Item | Rule |
|---|---|
| Login | Google sign-in and sign-out (Supabase Auth). Only emails HR added can enter. |
| Codes | P (present), A (absent), OD (on duty), PERM (permission), HOL (Sunday company leave), CO (comp-off), CL, SL, HL, LOP (leave types). WFH (work from home) only for employees flagged `wfh_eligible`. |
| Sunday | Sundays are HOL by default. If someone works a Sunday, HR marks P or OD and they earn 1 comp-off. HR marks a later day as CO to use it. |
| Comp-off balance | Calculated automatically: Sundays worked minus CO days taken. |
| Admins | HR can add another HR or remove one. The last HR can never be removed. |
| Site supervisor | Marks attendance only, for their own team. Cannot see reports, admin or audit. Also sees their own attendance. HR assigns each employee to one supervisor. |

Confirmed: 1 Sunday worked = 1 comp-off day.

## One panel, role-based

| Section | Employee | Supervisor | HR |
|---|---|---|---|
| My attendance (month view, totals, comp-off balance) | Yes | Yes | Yes |
| Mark attendance (per day) | No | Own team only | All employees |
| Reports and export | No | No | Yes |
| Employees, supervisors and admins (add, deactivate, roles, assign team, WFH eligibility) | No | No | Yes |
| Audit log (who changed what, when) | No | No | Yes |

## Roles and responsibilities (detailed)

| Role | Who | Can do | Cannot do |
|---|---|---|---|
| **HR (admin)** | HR staff | Everything: add, edit, deactivate employees; assign supervisors and WFH eligibility; add or remove HR and supervisors; mark any attendance; edit status codes; reports, exports, audit log | Remove the last HR |
| **Site supervisor** | Team leads on site | View own attendance. Create and update attendance for employees whose `supervisor_id` is them: P, A, OD, PERM, CL, SL, HL, LOP, CO, HOL. Add a note | Create or edit employees, roles, codes or team links. See reports, exports or audit. Mark anyone outside their team |
| **Employee** | Everyone else | View own attendance, totals and comp-off balance. Export own records (CSV/PDF) | Change any data. See other people |

Every role is listed in one table in the database (`profiles.role`), so the panel shows only what the role allows.

## CRUD rules (who may Create, Read, Update, Delete)

| Table | HR | Supervisor | Employee |
|---|---|---|---|
| profiles (employees, roles, team, WFH flag) | Create, read, update, deactivate (no hard delete) | Read own row only | Read own row only |
| status_codes | Create, read, update, deactivate | Read | Read |
| attendance | Create, read, update, delete | Create, read, update for own team; no delete | Read own rows only |
| attendance_audit | Read | None | None (written by database trigger only) |

Deletes are soft (`active = false`) for people and codes, so history and audit stay intact. Only HR can hard-delete an attendance row, and that delete is logged.

## Rate limits

- Login: Supabase Auth limits failed sign-ins per IP (built in, no cost).
- Writes: `save_day` is a database function. It refuses more than 30 saves per user per minute and more than 500 attendance rows per save call.
- Exports and reads: capped at one export per user every 10 seconds in the UI, and the server rejects a range wider than 12 months per query.
- Limit values live in one place in `schema.sql` so they can be changed.

## Export

- **CSV**: attendance, monthly report, employee list. Opens in Excel.
- **PDF**: the monthly report, using the browser's Print > Save as PDF (no extra library, no cost).
- Each export respects the current filter (month, employee, department).

## Data (Supabase)

- **profiles**: people and their role (employee, supervisor or hr). Each row starts with an email. `supervisor_id` points to the supervisor who marks this person (null for HR and supervisors without a team). `wfh_eligible` (bool, default false), set by HR.
- The WFH code is checked in the database too: a row with status WFH is rejected unless the employee is `wfh_eligible`.
- **status_codes**: the list of codes above.
- **attendance**: one row per employee per day (status, note).

## Audit (HR dashboard)

- **attendance_audit** table: `changed_at`, `changed_by` (HR profile), `employee_id`, `att_date`, `old_status`, `new_status`, `action` (insert, update, delete).
- A database trigger on `attendance` writes the row, so no code path can skip it.
- `set_role` and `set_supervisor` also write audit rows (action `role_change` or `team_change`, with old and new value).
- HR dashboard section "Audit log": filter by date range and employee, newest first, CSV export. Employees cannot read it.

## Security

- Row-level security on every table. Employees read only their own rows. Supervisors write attendance only for employees whose `supervisor_id` is their own profile. HR writes everything.
- Nobody can change their own role directly. Role changes and team assignment go through checked functions (`set_role`, `set_supervisor`).
- Anyone not in the profiles list is signed out after Google login.

## Build steps

1. Create the Supabase project and the Google login setup (free). Put the keys in `js/config.js`.
2. Run `supabase/schema.sql` (tables, codes, security rules).
3. Build the single page: login, my attendance, mark attendance, reports, employees and admins, exports.
4. Add tests for the summary and comp-off math (`tests/report.test.js`).
5. Test locally, then deploy to GitHub Pages and test the live URL.

## Files

```
attendance-app/
  index.html
  css/style.css
  js/config.js      Supabase URL and public key
  js/app.js         login, panel, marking, admin, exports
  js/report.js      summary and comp-off math (pure, testable)
  tests/report.test.js
  supabase/schema.sql
  README.md         setup steps for you
```

## How we will check it works

1. Tests for the math pass (`node tests/report.test.js`).
2. An employee cannot see other people's rows or change their role.
3. HR can mark a day, save, reload and see the same values.
4. HR can make another HR and remove them; removing the last HR is blocked.
5. A supervisor can mark attendance for their own team and gets an error for anyone else (checked at the database, not just the UI). A supervisor cannot open reports, admin or audit.
5. CSV and PDF exports match what is on screen.

## You will need to do (free)

- Create a Supabase project and a Google Cloud OAuth client.
- Enable Google login in Supabase and add the live site URL as a redirect.
- Add your own email as the first HR row.
- Add each employee's Google email in the Employees section.

## Risks and how we reduce them

| Risk | Reduction |
|---|---|
| Supabase free project pauses after about 7 days without use, so the app stops working | A free weekly GitHub Actions job pings the database to keep it awake. Monthly CSV backup from the Reports section. |
| HR edits a wrong day by mistake | Full audit log (see Audit below): every change is recorded with who, when, old and new value. |
| Anon key is visible in the browser | Harmless by design; RLS is the real lock. RLS checks are in the verification steps. |

## Confirmed

- Comp-off: 1 Sunday worked = 1 day off, confirmed by you. All comp-off math sits in `compOffBalance` in `js/report.js`.
- All employees have Gmail, so Google-only login is fine.

## Not in this version

Leave requests from employees, payroll, GPS check-in, mobile app, Excel-native files (CSV opens in Excel).
