# Database release: Thursday 2026-12-17, about 21:00 India

One release: the whole `supabase/schema.sql` plus pg_cron. The master applies it on live through the Supabase MCP.
Written by the backend session on 2026-12-16. The expected results below come from two local builds: a fresh build, and
the live copy (`tests/db/fixtures/live-schema-a330a29.sql`) with the schema applied twice. Both builds gave the same results.

## 0. Before step 1
- **Backup.** Make sure a backup from before the release exists. Today's `scripts/backup` reads the new tables, so it fails
  on live until step 1 is done. Use the backup live has now.
- **Ship the new pages right after step 3.** They call RPCs that exist only after step 1.

## 1. Order on live
1. **Apply `supabase/schema.sql`**, the whole file in one call. It has its own `begin; … commit;`, is safe to re-run, and
   holds nothing that must run outside a transaction. Then run checks A to E. Check E should show that pg_cron is not
   on yet.
2. **Enable pg_cron.** This is the only separate step. Use the Dashboard (Integrations → Cron → enable `pg_cron`), or
   this SQL from Supabase's docs (guides/cron/install):
   ```sql
   create extension pg_cron with schema pg_catalog;
   grant usage on schema cron to postgres;
   grant all privileges on all tables in schema cron to postgres;
   ```
   The extension creates the `cron` schema, and the jobs are kept in `cron.job`.
3. **Apply `supabase/schema.sql` again**, unchanged. Its two `do` blocks now call `cron.schedule` for `auto-checkout` and
   `auto-absent`. Nothing else changes: `tests/db/upgrade.test.js` applies the file twice over the live copy. Then run
   checks A and E.

Shortcut: if pg_cron is enabled before step 1, a single apply is enough. If check E shows pg_cron already on before
step 1, then step 1 schedules the jobs itself, and steps 2 and 3 shrink to running check E.

## 2. Read-only checks
The only `\uXXXX` escapes in `schema.sql` are in the regular expression of `private.plain` (line 29). If the MCP turns
them into literal characters, the function still works the same. Its text changes, though, so a check that hashes
function source would differ. Check A therefore tests what `private.plain` does, and hashes only function names and
arguments. These checks build their test characters with `chr()`, so they contain no escapes.

**A. Fingerprint (after every apply)**
```sql
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')) as functions,
  (select md5(string_agg(sig, ',' order by sig collate "C")) from (select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')) f) as functions_md5,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r') as tables,
  private.plain('Site A') as plain_text,
  private.plain(chr(3221) || chr(3271)) as kannada,
  private.plain('a' || chr(1) || 'b') as control,
  private.plain('a' || chr(8203) || 'b') as zero_width,
  private.plain('a' || chr(8238) || 'b') as rtl_override,
  private.plain('a' || chr(917505) || 'b') as tag_char;
```
Expected: `120 | 77dd149dc98f16844759ba444c367f80 | 16 | true | true | false | false | false | false`.

If `functions` or the md5 differ, something on live sits in `public` or `private` that the schema does not make. To find
it, list the signatures (the inner `select … as sig`) and compare. If any of the four `false` columns comes back `true`,
the escapes were broken, and invisible characters would get through.

**B. Every table has RLS on and the backup grant (after step 1)**
```sql
select c.relname, c.relrowsecurity as rls, has_table_privilege('backup_reader', c.oid, 'select') as backup_reader
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and has_table_privilege('backup_reader', c.oid, 'select'));
```
Expected: no rows.

**C. Direct table access for app users (after step 1)**
```sql
select grantee, table_name, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and grantee in ('anon', 'authenticated') order by 1, 2, 3;
```
Expected: exactly `authenticated | profiles | SELECT` and `authenticated | status_codes | SELECT`.

**D. Seeds, go-live dates, nothing left from slice L (after step 1)**
```sql
select
  (select string_agg(effective_from || ' ' || start_min || '/' || grace_min || '/' || full_min || '/' || lunch_min, '; ' order by effective_from) from public.work_rules) as work_rules,
  (select string_agg(key, ', ' order by key) from public.policies) as policies,
  private.sunday_rule_from() as sunday_rule_from,
  private.p_live_from() as p_live_from,
  to_regclass('public.comp_off_requests') as l_table,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
      and p.proname in ('request_comp_off', 'get_comp_off_requests', 'decide_comp_off', 'comp_json', 'extra_comp_days',
                        'extra_full_mins', 'extra_half_mins', 'full_day_mins', 'net_mins')) as l_functions,
  (select pg_get_constraintdef(oid) like '%comp_off_change%' from pg_constraint where conname = 'attendance_audit_action_check') as l_audit_action;
```
Expected: `2026-01-01 540/15/480/60 | leave, privacy | 2026-12-18 | 2026-12-18 | null | 0 | false`.
If HR had already saved hours rules on live, the `work_rules` column shows those rows too.

**E. pg_cron and the jobs (after every step)**
```sql
select extname, extversion from pg_extension where extname = 'pg_cron';
select jobname, schedule, command, active from cron.job order by jobname;  -- only once pg_cron is on
```
Expected:
- after step 1: no row from the first query. Don't run the second one: the `cron` schema doesn't exist yet;
- after step 2: one row from the first query, and no jobs;
- after step 3: exactly two jobs, `auto-absent | 40 18 * * * | select private.auto_absent() | true` and
  `auto-checkout | 30 12 * * * | select private.auto_checkout() | true`.

The pg_cron docs don't say whether `cron.schedule` with an existing name replaces the job. A duplicate would show up
here as a third row.

**F. The first runs (Friday)**
```sql
select j.jobname, d.status, d.return_message, d.start_time from cron.job_run_details d join cron.job j using (jobid)
 order by d.start_time desc limit 4;
```
- `auto-absent` first runs at 00:10 India on Friday 18 Dec. It covers 17 Dec, which is before the go-live, so it marks
  nothing. The first automatic A and HOL marks come at 00:10 on Saturday 19 Dec, for Friday 18 Dec.
- `auto-checkout` first runs at 18:00 India on Friday 18 Dec.
- Expected: `status = succeeded`.

## 3. What users see between step 1 and the new pages
The live pages keep working. Every RPC they call still exists with the same arguments. At 21:00 on a Thursday, few
people are using the app. What changes at once:
- **Supervisors:**
  - Fix-my-times: they can no longer approve or reject, and their team's requests leave their list. HR decides now.
  - Mark attendance saves only P, A and OD. Any other code gives `code_not_allowed`.
  - A Sunday or holiday can't be saved (`off_day`).
  - The live pages have no text for these codes, so they show their general error.
- **Everyone:**
  - The Comp-off page uses the new rules: Sundays before 18 Dec still count.
  - EL appears in code lists.
  - The Sunday check-in block for staff (`sunday_closed`) first matters on Sunday 20 Dec, after the pages ship.
- **HR:**
  - The Employees page refuses names with control or invisible characters.
  - The change log shows `worker_type` and `date_of_leaving`.
- **Nothing automatic happens on Thursday night** (see F).

Full list: the backend release notes in the shared notes folder.

## 4. Rollback: the pages go back to the live version, the database stays
- **Still works:** everything the live pages do, behaving as in section 3.
  - Data entered on the new pages stays in its tables, unseen by the old pages: requests, holidays, zones, hours rules,
    policies, adjustments and worker types.
  - Marks those requests wrote (CL, OD, PERM, HR's P) stay, and the old pages show them as codes.
- **Can't be undone by a page rollback:**
  - The schema. There is no down script. Going back means restoring the backup from section 0, which loses every write
    made after it.
  - The behaviour changes in section 3. They live in the database, not the pages.
  - What the jobs wrote:
    - automatic A and HOL marks (`marked_by` null, note "Marked automatically: …");
    - automatic check-outs (`auto_out = true`).
    They can be found by those values, but nothing reverses them.
- **To stop the jobs** (a live write, your call): `select cron.unschedule('auto-absent'); select cron.unschedule('auto-checkout');`.
  - After that, don't re-apply `schema.sql` while pg_cron is on, or the jobs come back.
  - Supabase's docs say that disabling pg_cron deletes all jobs.
