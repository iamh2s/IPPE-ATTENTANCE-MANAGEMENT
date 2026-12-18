# Database release: update #2 (slice L) and check-in v2 (spec M)

One apply of the whole `supabase/schema.sql` on live, then the new pages. Written by the backend session on 2026-12-18.

## 0. Before: read-only checks on live
- **A. Department text fits the list.**
  `select max(char_length(btrim(department))) as longest from public.profiles;` must be 100 or less (18 Dec: 5).
  A longer value breaks the department migration, and the whole apply rolls back. Shorten it in People first.
- **B. Who is still ON.**
  `select att_date, count(*) from public.checkins where check_out is null group by 1 order by 1;`
  - At the chosen time (see 1) there should be no row at all.
  - A row of an earlier day is never closed automatically (see 2). After the release HR closes it with a `check_out`
    correction.
- **C. Go-live day.** `private.m_live_from()`, near the top of `schema.sql`, is the day the new work rule starts (9:00,
  grace 15, 9 h 30 min, no lunch). It says 2026-12-18. Set it to the day after an evening release, so the release day
  stays on the old rule. Then apply that file.
- **D. pg_cron is on** (`select 1 from pg_extension where extname = 'pg_cron';`). If not, follow steps 2 and 3 of
  `docs/release-db-2026-12-17.md`.
- **E. Backup.** A backup from before the release exists.

## 1. When and how
- Apply on a working day **after the 6:30 PM check-out and before 23:30 India**, when check B returns no rows.
  - The live 18:00 check-out job (old rule) has already run for the day.
  - The old pages call `start_lunch` and `end_lunch`, which the release drops; nobody needs them in the evening.
- Apply `supabase/schema.sql` once, the whole file. It moves `auto-checkout` to `0 13 * * *` (18:30 India) and adds
  `night-close` at `35 18 * * *` (00:05 India, before `auto-absent` at 00:10).
- Ship the new pages right after.
- Set the first owner in the SQL Editor (spec L): `select private.make_first_owner('OWNER_GMAIL_HERE');`.
- Move `CODE_REF` to this release before the next backup (spec L).

## 2. Rows left ON across the release
- A row still ON when the schema is applied has no `on_at`, so it counts as switched ON at its `check_in`. That is
  before 6:30 PM, so it earns no overtime.
- The 18:30 job closes today's rows still ON, stamped 18:30, marked automatic.
- `night_close` at 00:05 closes only **yesterday's** rows still ON. It stamps them at the later of the ON time and the
  last time seen inside a zone, marked automatic. A labourer's interval switched ON at or after 6:30 PM counts up to
  that last sighting, as a waiting automatic overtime entry.
- **Older rows** (two or more days back) are left as they are. Nothing closes them automatically; HR closes them with a
  correction (check B).

## 3. After: read-only checks
- `select jobname, schedule from cron.job order by 1;` gives `auto-absent 40 18 * * *`, `auto-checkout 0 13 * * *` and
  `night-close 35 18 * * *`.
- `select name, active from public.departments order by 1;` lists IT, Logistics, Others and the moved department names.
- `select effective_from, start_min, grace_min, full_min, lunch_min from public.work_rules order by 1 desc limit 1;`
  gives the go-live day with 540, 15, 570, 0.
- `select count(*) from public.profiles where is_owner;` gives 1 once the first owner is set.
