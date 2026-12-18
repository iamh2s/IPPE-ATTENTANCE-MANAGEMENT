# Spec: Owner and departments (slice L, update #2) — V1

Status: approved by the master (17 Dec: challenges 1 to 4 accepted; the import takes "Admin" and "Staff", mapped by the frontend); implemented in step 2. Module id: `owner-departments`. Security reviews this before any code. Database only; the
pages follow once this contract is fixed. Source: `docs/orders/2026-12-17-update2.md` section 2 (the owner's four decisions
and the master's design).

## Objective

- **Owner (super admin).** The owner signs in with their own Google account and controls who is HR. There can be several
  owners. Only an owner adds another owner, and at least one active owner always remains.
- **Departments.** A controlled list (IT, Logistics, Others at the start) that HR and owners manage. People can only be put
  in a department on the list. Renaming a department renames it on every person.
- **Staff is shown as "Admin".** This is a display change only (frontend). The stored `worker_type` stays `'staff'`.
  Admin and Labour people can already both be supervisors: role and worker type are separate columns, so nothing changes.

Success: an HR who is not an owner cannot make, remove or take over an HR or owner account, through any RPC or the import.
Every department and owner change is audited. No department text on any profile is lost in the migration.

## Design and the challenges to it

The master's design stands: the owner is an HR account with a protected flag, `profiles.is_owner boolean not null default
false`, so none of the 39 `role = 'hr'` checks change. A table check keeps every owner an HR (`not is_owner or role = 'hr'`).

I challenge four points.

1. **HR accounts, not only owner accounts, should be owner-managed (recommended; needs your yes).**
   - The design protects only the owner's own profile. But an HR who changes another HR's email unlinks that HR's Google
     sign-in, and the new email then links on its next login. That is a takeover of the other HR account, and the audit
     would then show the victim's name on the attacker's actions.
   - An HR who deactivates the other HRs "takes HR away" from them in practice.
   - So the rule I specify is: **any profile with role `'hr'` (owners included) is changed only by an owner**. That covers
     its fields, email, active flag and role. HR keeps every non-HR person (employees and supervisors) as today.
   - Decided: an HR may still edit their own profile fields ("another HR" is owner-managed); any role or active change
     that touches an HR, their own included, needs an owner.
2. **An unchanged row must not trip the guard.** HR exports People and re-imports the sheet, and that sheet includes the
   owner's row. So the guard fires only when the write would actually change an owner-managed profile.
3. **The first-owner step's real boundary is "not callable through the API", not "no owner yet".**
   - Anyone with the SQL Editor is already the database superuser, so the "no owner" check only prevents accidents.
   - The security comes from these: the function is in `private`, which PostgREST does not expose, and it gets no
     `execute` grant (the existing `revoke … from public, anon, authenticated`). It also refuses when `auth.uid()` is set.
   - The check is "no **active** owner", so the owner line also works for recovery (see Setup).
4. **The department link uses the name, not an id.** `profiles.department` stays a text column, with a foreign key to
   `departments(name) on update cascade`.
   - Every reader of `department` (People, reports, payroll, exports, the import) keeps working unchanged.
   - A rename carries through to profiles by itself, in the same statement.
   - The catch, for backups: restore must load `departments` before `profiles` (see Backup).

## Contract

### New columns and tables

```sql
alter table public.profiles add column if not exists is_owner boolean not null default false;
-- guarded add: profiles_owner_is_hr check (not is_owner or role = 'hr')

create table if not exists public.departments (
  id     bigint generated always as identity primary key,
  name   text not null unique check (char_length(name) between 1 and 100 and name = btrim(name)),
  active boolean not null default true
);
create unique index if not exists departments_name_ci on public.departments (lower(name));
alter table public.departments enable row level security;   -- no policy and no grant: read through get_departments
-- guarded add: profiles_department_fk foreign key (department) references public.departments(name) on update cascade
```

Two new audit actions, added the existing additive way: `owner_change` and `department_change`.

### RPCs

Every RPC is SECURITY DEFINER with `set search_path = ''`, calls `private.me()` (directly or through `require_hr`), and
checks the rate limit.

| RPC | Input | Returns | Who | Errors, in check order |
|---|---|---|---|---|
| `get_departments()` **new** | — | `[{id, name, active}]` by `lower(name)` | every signed-in user | `not_registered`, `inactive`, `rate_limited` (read) |
| `save_department(p jsonb)` **new** | `{name}` adds (active). `{id, name}` renames. `{id, active}` turns it on or off. `{id, name, active}` does both. | `{id, name, active}` | HR (owners are HR) | `forbidden`, `rate_limited` (write), `invalid_input` (not an object; unknown id; name not plain text, blank, over 100 or starting with `= + @ -`; `active` not a boolean), `duplicate` (the name exists, any case) |
| `set_owner(p_profile uuid, p_owner boolean)` **new** | — | void | owner | `forbidden` (not HR), `owner_only`, `rate_limited`, `invalid_input` (unknown person, null; making an owner of someone not active HR), `not_linked` (making an owner of someone who has never signed in), `last_owner` (clearing the last active owner) |
| `set_role` changed | as today | as today | HR; **owner** for any change to or from `'hr'` | today's errors, plus `owner_only`, `not_linked` (making HR of someone who has never signed in) and `last_owner`. Taking HR from an owner also clears `is_owner` (audited); the same guard applies. |
| `set_active` changed | as today | as today | HR; **owner** when the person is HR | today's errors, plus `owner_only` and `last_owner` (deactivating the last active owner) |
| `upsert_employee` changed | as today | as today | HR; **owner** to change an HR person | plus `owner_only` and `unknown_department` |
| `import_employees` changed | as today | as today | HR | the same two codes as row errors (`detail` 'row n') |
| `export_all` changed | — | adds `departments` | HR | as today |

- `set_supervisor` is unchanged: it already refuses to put an HR on a team.
- The new column `is_owner` appears wherever a profile row goes out today: the `profiles` select, `link_profile`, the
  `save_profile` result and `export_all`. Any user who can see a person sees that flag. It is not sensitive.

### Rules

- **The department on a profile** (People form and import): matched case-insensitively and stored in the list's own
  spelling, so "logistics" is stored as "Logistics". Blank clears it.
  - The department is checked only when it changes. A person on a department that was later turned off keeps it, and their
    other fields stay editable.
  - A changed department that is not on the list, or is turned off, gives `unknown_department`.
- **Departments are never deleted**, only turned off. Turning off a department in use is allowed. The people in it keep it,
  and it can't be picked for anyone else.
- **Last owner:** `private.guard_last_owner(p)` raises `last_owner` unless another active owner remains. `guard_last_hr`
  still applies as today, and runs first.
- **Locks (security M1, M2):** `set_role`, `set_active` and `set_owner` lock every active HR row in id order
  (`private.lock_hr`), then the target row `for update`, and decide only on that locked row. Both guards take the same lock,
  so two of these calls always queue in one order and never deadlock. `save_profile` decides on its target read `for update`.
- **Unlinked (security L1):** `set_role` to `'hr'` and `set_owner(true)` refuse a profile with no linked sign-in
  (`not_linked`), so a role never waits for whoever first signs in with that email.
- **Making an owner:** the person must already be an active HR. An owner may clear their own flag while another active
  owner remains.
- **Audit:**
  - `owner_change` records old and new `'true'`/`'false'`.
  - `role_change`, `active_change`, `team_change` and `profile_change` stay as today.
  - `department_change` records old and new `{name, active}` as JSON text, with `employee_id` null (like `holiday_change`).
  - Nothing is written when nothing changed.

### New error codes

The frontend owns `js/dom.js`. The texts below are suggestions; the frontend may change the wording.

| Code | Suggested text |
|---|---|
| `owner_only` | "Only an owner can change HR accounts or owners." |
| `last_owner` | "There must always be at least one owner. Make someone else an owner first." |
| `unknown_department` | "Pick a department from the list. HR can add departments on the Departments screen." |
| `not_linked` | "This person has not signed in yet. They must sign in once before they can be made HR or an owner." |

Until these are in `js/dom.js` (test F-09), and `owner_change` and `department_change` labels are in `js/audit.js` (test
AL-01), the full suite is red. The schema step and the frontend step must land together.

## Setup: the first owner

Run once in the Supabase SQL Editor, after `schema.sql`. Put your own Google address in place of `OWNER_GMAIL_HERE`:

```sql
select private.make_first_owner('OWNER_GMAIL_HERE');
```

- **What it needs:** an active profile with that email (add yourself on People first, or run `first_hr.sql`).
- **What it does:** makes that person HR, takes them off any team and sets `is_owner`. It writes the audit rows with
  `changed_by` null (null means the SQL Editor), and returns the person's name.
- **When it refuses** (with a plain message, changing nothing):
  - the email is malformed or still the placeholder;
  - no active profile has that email;
  - an active owner already exists;
  - it was called with a signed-in user (`auth.uid()` set).
- **Recovery** (the only owner lost their Google account): in the SQL Editor, deactivate the lost owner's profile, then run
  the same line with the new address.

## Migration (inside `schema.sql`; atomic and safe to re-run)

The seed runs only when the list is empty, so a re-run never brings back a renamed department. Steps 2 and 3 live in
`private.migrate_departments()`, called once at deploy: the CI-08 guard does not read function bodies, so its comment names
exactly what it writes.


1. Create `departments` and seed `IT`, `Logistics`, `Others` (`on conflict do nothing`).
2. Add one department for each distinct existing `lower(btrim(profiles.department))`. Where the spelling varies, the name
   is the first spelling in `collate "C"` order, so "IT" is picked over "it" (`on conflict do nothing`).
3. Rewrite each profile's department to the list's spelling, and blank to null. Each changed profile gets one
   `profile_change` audit row with `changed_by` null.
   - Only letter case and outer spaces can change, so no department is lost.
   - On a re-run nothing differs, so nothing is written.
4. Add the foreign key (guarded), add `is_owner` with its check, and extend the audit actions.

Length (security L2): the migration cannot fail on long text. `profiles_department_max` (at most 100 characters) has been
enforced on live since an earlier release (it is in the a330a29 fixture), the migration only trims, and blanks are skipped.
So nothing is truncated.

Existing names are kept even if they start with `= + @ -`. The formula guard applies when a department is added or
renamed through `save_department`.

## Backup

- Add `['departments', 'id']` to `TABLES` in `scripts/backup/lib.mjs`, keeping it on one line. Restore's `LOAD`:
  - deletes `departments` after `profiles`;
  - inserts `departments` (`overriding system value`, then `setval`) before `profiles`.
- Tests: the existing backup tests' table list, and one restore test with a renamed department.
- `CODE_REF` must move to a release with update #2 before the first backup after it goes live. Otherwise the export
  refuses with `TABLES_MISSING`, as designed.
- A backup from before update #2 has no `departments.csv` and no `is_owner` column. Restore it with its own release into
  a fresh project, then apply `schema.sql`: the migration fills departments. This is the same as today for any added
  column.

## What users see between steps

| Step | Everyone | HR (not owner) | Owner |
|---|---|---|---|
| 1. `schema.sql` applied, today's pages | No change | Existing departments work (case and spaces tidied). A new department, any change to an HR person, and making or removing HR fail with the generic error line (today's pages have no text for the new codes). Imports with an unknown department fail on that row. | Not set yet |
| 2. First-owner line run | No change | As in step 1 | Can make and remove HR, and edit HR people, on today's People page |
| 3. New pages deployed | "Admin" instead of "Staff" | Departments screen, clear texts for the new codes | Owner badge and Make owner / Remove owner controls |

Run steps 1 and 2 in one sitting (security L3), then deploy 3. Between steps 1 and 2 no one can deactivate an HR in the
app. If an HR must be removed before the first owner exists, run this in the SQL Editor (it writes the audit row too):

```sql
with x as (update public.profiles set active = false
            where email = lower(btrim('HR_GMAIL_HERE')) and role = 'hr' and active and not is_owner returning id)
insert into public.attendance_audit (action, employee_id, old_value, new_value) select 'active_change', id, 'true', 'false' from x;
```

At least one other active HR must remain. The pages must not go first, because `get_departments` would be
missing.

## Testing strategy

PGlite tests in `tests/db/owner_departments.test.js`, written first and failing. They cover:
- every row of the RPC table above, including the order of the errors;
- a non-owner HR failing on each owner-managed write: upsert (fields and email), import, `set_role`, `set_active` and
  `set_owner`;
- an unchanged owner row in an import passing;
- the last-owner guard, including two owners removing each other one after the other;
- `make_first_owner` refused with a JWT set, through the API (not executable by `authenticated`), with an active owner, and
  for the placeholder;
- a department rename carrying through to profiles;
- the migration run twice on messy text ("it", " IT ", "Ops"), losing nothing;
- an audit row for each change, and none for a no-op.

In addition, add the three new RPCs to the list in `tests/db/security.test.js`, update the backup tests, and run
`timeout 900 node --test` (full suite).

## Boundaries

- **Always:** additive and safe to re-run; no destructive statement outside function bodies (CI-08); plain-text checks;
  audit every change.
- **Never:** an email in any file; a live change; editing `index.html`, `js` or `css`.

## Out of scope (deferred)

- A people count per department on the Departments screen (not asked for).
- Deleting departments (they are only turned off, so profiles and history keep the name).
- Making a department required on every profile (it stays optional, as today).

## Open questions (for the master)

1. Challenge 1: are HR accounts owner-managed (recommended), or owner accounts only (the original design)?
2. Should the frontend or backend accept "Admin" in the import's worker-type column? The design says the frontend maps it.
   Accepting it in the import as well would be one line, in case a raw CSV ever reaches it.
