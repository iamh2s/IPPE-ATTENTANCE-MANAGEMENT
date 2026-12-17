# Spec: Slice F, the holiday calendar — V1

Status: database part built (T-07: table, three RPCs, `private.is_off_day`, `isOffDay`/`compOffBalance` in `js/report.js`); screens by Frontend. Written first as a proposal. Each default marked **(confirm)** needs the owner's yes. `docs/CONTRACT.md` stays the binding contract; this spec adds to it once approved.

## 1. Objective

HR keeps a list of company holidays (a date and a name). A holiday behaves like a Sunday everywhere the app treats Sunday specially today, so nobody has to remember "the 26th is a holiday" by hand.

| Role | What they do |
|---|---|
| HR | Adds, renames and removes holidays. Sees the list. |
| Supervisor, employee | See the list (and holidays on their own screens). Cannot change it. |

Success looks like this: HR adds "Pongal, 2027-01-15"; that day the grid prefills HOL, the Today card says Holiday, a check-in marks nothing, and anyone marked P or OD earns one comp-off.

## 2. Assumptions (correct me now)

1. One list for the whole company; all dates are India dates, as `private.today()`.
2. A holiday is a whole day. A holiday on a Sunday is still one day off and earns at most 1 comp-off, not 2.
3. A holiday adds no attendance rows by itself. HOL is only the grid's default, as for a Sunday; no job writes marks.
4. Nothing is stored about who saw a holiday. HR's changes are audited.

## 3. Rules (each default marked)

1. A holiday works like a Sunday: the grid prefills blank rows with HOL. **(confirm)**
2. A check-in on a holiday records the times and marks nothing, as on a Sunday. **(confirm)**
3. Working a holiday earns 1 comp-off when marked P or OD (any code with `present_value > 0`), the same rule as Sundays. **(confirm, question 1)**
4. The Today card shows Holiday for people with no check-in or mark. **(confirm)**
5. Reports and the Excel count holidays: the month's holiday days are shaded like Sundays, and the title row shows "Holidays: n". HOL marks keep counting in the HOL column as today. **(confirm)**
6. Holiday names are plain text, 1 to 60 characters, refused with `invalid_input` otherwise (`private.plain`).

## 4. What it touches

**Database (`supabase/schema.sql`, safe to re-run)**
- New table `public.holidays (id, holiday_date date unique, name text not null, created_by uuid, created_at timestamptz)`. The `holiday_date` must be within 1 year back to 2 years ahead of today when written. RLS on, no policy: RPCs only.
- New helper `private.is_off_day(d date)`: Sunday, or a row in `holidays`. It replaces the four `extract(dow ...) = 0` tests:
  - `check_in` (marks nothing on an off day);
  - `decide_correction` (an approved check-in marks nothing on an off day);
  - `get_comp_off` (earned = off-day rows with `present_value > 0`);
  - the comments on both.
- New RPCs: `get_holidays(p_from, p_to)` (every role, read-limited, range up to 366 days), and HR only, write-limited: `upsert_holiday(p jsonb)` with `{holiday_date, name}` (a repeat of the same date renames it) and `delete_holiday(p_date date)`.
- New audit action `holiday_change` (old and new name), added with the same guarded constraint swap as `zone_change`.
- Grants: `holidays` added to the `backup_reader` grant.

**Frontend (`js/*`)**
- `report.js`: `isSunday` stays; add `isOffDay(date, holidays)` and give `compOffBalance` a holidays argument (the one place the comp-off math lives).
- `mark.js` (HOL prefill and hint), `my.js` (day shading), `today-rules.js` and `today.js` (`sunday` becomes `offDay`), `checkin.js` (the Sunday note), `dashboard.js` (the comp-off text), `grid.js` (shading and the "Holidays: n" title).
- New screen: HR Holidays list (date, name, add, rename, remove) in the HR area. Everyone else sees upcoming holidays on the Today card.

**Backup**
- `scripts/backup/lib.mjs` `TABLES` gains `['holidays', 'id']`, so the export, restore, `backup-view` and the "tables not saved" guard cover it.

**Contract (`docs/CONTRACT.md`)**
- §4 table, §5 read access, §6 the two RPCs and the changed `check_in`, `decide_correction` and `get_comp_off` rows, §7 JSON, §8 errors, §12 helper signatures (`isOffDay`, `compOffBalance`), §13 backup table list.

**Tests**
- New `tests/db/holidays.test.js` (about 25 tests): who may write, name and date limits, plain text, rate limit, audit, re-running the schema, direct writes refused.
- Changed: `tests/db/checkin.test.js` (holiday check-in marks nothing), `tests/db/corrections.test.js` (approved check-in on a holiday marks nothing), `tests/db/comp_off.test.js` (holiday earns, holiday on Sunday earns once), `tests/db/security.test.js` and `tests/db/backup.test.js` (table lists), `tests/report.test.js`, `tests/today.test.js`, `tests/grid.test.js`.
- A mutation pass on `is_off_day` (Sunday only, holiday only, wrong date) before sign-off.

## 5. Commands

```
node --test tests/db/holidays.test.js   # one file at a time (PGlite is heavy)
node --test tests/report.test.js tests/today.test.js tests/grid.test.js
```

The master runs the whole suite at integration.

## 6. Boundaries

- Always: tests first, one rule in one place (`private.is_off_day`, `isOffDay`), India dates, everything re-runnable.
- Ask first: any change to what a Sunday does today, a new dependency, bulk import.
- Never: write attendance rows automatically for a holiday; edit a decided mark because a holiday was added.

## 7. Risks

- **Comp-off moves after the fact.** Adding a holiday on a day where people already have P or OD marks gives them comp-off retroactively; removing one takes it back, and a used comp-off can leave the balance negative (it is allowed today). The Holidays screen shows how many P and OD marks exist on that date before HR confirms.
- **Check-ins that already marked P** on a day later made a holiday keep their mark, and so earn comp-off. This is correct by the rule but surprising; the same warning covers it.
- **Sunday logic in two languages.** SQL (`is_off_day`) and JS (`isOffDay`) must agree; a shared test table of dates runs in both.
- **Stale holiday list in the browser.** The app caches reads; a holiday added today may not show until reload. Fetch the list on every Today and grid load (it is tiny).
- **Backup guard.** The "tables not saved" test fails until `TABLES` is updated; do that in the same change.
- **A mistaken date** (wrong year) is only caught by the 1-year-back, 2-years-ahead window; HR can delete and re-add.

## 8. Success criteria

- A holiday added by HR shows within one reload on the grid (HOL prefill), My attendance (shaded), Today (Holiday) and the Excel (shaded, "Holidays: n").
- On a holiday `check_in` stores times and marks nothing; an approved forgotten check-in marks nothing.
- A P or OD on a holiday adds exactly 1 to `get_comp_off.earned`; a holiday that falls on a Sunday adds 1, not 2.
- Only HR can add, rename or remove; everyone linked can read; direct writes are refused; every change is audited.
- Backup, restore and the schema re-run work with the new table; `backup_reader` can read it and nothing else changed.

## 9. Out of scope (deferred)

Half-day holidays, per-site or per-team holidays, optional or restricted holidays, bulk or CSV import, a public-holiday feed, notifications about upcoming holidays, a holiday-pay or overtime rule.

## 10. Questions for the owner (each with a default)

1. Does working a holiday earn 1 comp-off, like a Sunday? **Default: yes.**
2. Are half-day holidays needed? **Default: no, whole days only.**
3. Are holidays the same for every site and team? **Default: yes, one company list.**
4. Does HR enter them once a year or as they come? **Default: any time, one at a time; dates from 1 year back to 2 years ahead.**
5. When HR adds or removes a holiday on a day that already has marks, what happens? **Default: allowed, with a warning showing how many P and OD marks exist that day (comp-off changes); no marks are edited.**
