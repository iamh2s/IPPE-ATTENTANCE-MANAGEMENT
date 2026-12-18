# Database release: everything in one paste (the release, update #2, check-in v2)

One paste of the whole `supabase/schema.sql` on live, then the new pages. It works whether or not the 2026-12-17 release
was applied: the file is safe to re-run and holds its own `begin; … commit;`. Written by the backend session on 2026-12-18.

## 0. The go-live dates (the owner picks)
Three constants near the top of `schema.sql` (lines 24 to 26), all `date '2026-12-18'` now. Edit them before the paste.
- `private.sunday_rule_from()`: from this day, a Sunday worked earns comp-off for labourers (slice O).
- `private.m_live_from()`: the new work rule starts (9:00, grace 15, 9 h 30 min, no lunch; spec M). For an evening
  release the day after is cleaner: the release day ran on the old rule.
- `private.p_live_from()`: the first day of the automatic Absent and of the part-year allowances (slice P).

## 1. Backup first
Run the backup now (CONTRACT section 13) and check that the file exists, using the backup code live has now (its
`CODE_REF`). The new backup code reads tables this release adds, so it only works after the paste.

## 2. Read-only checks on live
- **Department length.** `select max(char_length(btrim(department))) as longest from public.profiles;` must be 100 or
  less (18 Dec: 5). A longer value breaks the department migration and rolls the whole paste back. Shorten it in
  People first.
- **Nobody ON.** `select att_date, count(*) from public.checkins where check_out is null group by 1 order by 1;` should
  return no rows at the chosen time. A row of an earlier day is never closed automatically (see 5).
- **pg_cron.** `select extversion from pg_extension where extname = 'pg_cron';`. If no row, enable it first (Dashboard →
  Integrations → Cron → enable `pg_cron`), so the one paste also schedules the jobs.

## 3. The paste, at a quiet moment with nobody ON
- A working day after the 6:30 PM check-out and before 23:30 India, when the "Nobody ON" check returns no rows. The live
  18:00 check-out job has already run, and nobody needs lunch (the paste drops `start_lunch` and `end_lunch`).
- Paste `supabase/schema.sql` once, the whole file. Then ship the new pages at once.

## 4. In the same sitting
- The first owner, in the SQL Editor: `select private.make_first_owner('OWNER_GMAIL_HERE');` with the owner's Google
  address. It refuses a second owner, the API and a signed-in session.
- Move `CODE_REF` to this release before the next backup.

## 5. Rows left ON across the release
- A row still ON at the paste has no `on_at`, so it counts as switched ON at its `check_in`. That is before 6:30 PM, so
  it earns no overtime.
- The 18:30 job closes today's rows still ON, stamped 18:30, marked automatic.
- `night_close` at 00:05 closes only **yesterday's** rows still ON. It stamps them at the later of the ON time and the
  last time seen inside a zone, marked automatic. A labourer's interval switched ON at or after 6:30 PM counts up to
  that last sighting, as a waiting automatic overtime entry.
- **Older rows** (two or more days back) are left as they are. HR closes them with a `check_out` correction.

## 6. The pg_cron jobs to expect
`select jobname, schedule, command, active from cron.job order by jobname;` gives exactly:
- `auto-absent | 40 18 * * * | select private.auto_absent() | true` (00:10 India);
- `auto-checkout | 0 13 * * * | select private.auto_checkout() | true` (18:30 India);
- `night-close | 35 18 * * * | select private.night_close() | true` (00:05 India, before auto-absent).

`cron.schedule` with an existing name updates that job. If `auto-checkout` still shows `30 12 * * *`, or a name appears
twice, run `select cron.unschedule(jobid)` for the extra or old row, then paste the file again.

## 7. After: read-only checks
- Every table has RLS: `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where
  n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;` returns no rows.
- `select name, active from public.departments order by 1;` lists IT, Logistics, Others and the moved department names.
- `select effective_from, start_min, grace_min, full_min, lunch_min from public.work_rules order by 1 desc limit 1;`
  gives the `m_live_from` day with 540, 15, 570, 0.
- `select count(*) from public.profiles where is_owner;` gives 1 once the first owner is set.
