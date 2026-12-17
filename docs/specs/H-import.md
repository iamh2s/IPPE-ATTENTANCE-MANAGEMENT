# Spec: Slice H, Excel import — V1

Status: being built (order B-16, 2026-12-16). Inherits `docs/CONTRACT.md` for stack, commands, code style and the CSP rules.

**Changed by the owner's order (B-16); these lines win over the sections below:**
- **Employees only (H1).** Past attendance (H2) is deferred until the owner sends a sample file. Default (confirm): our template only.
- **One RPC, `import_employees(p jsonb)`**, `p` = the row array, 1 to 500 rows (not `import_people`, not 1000). All or nothing; the same checks as `upsert_employee` (email, phone, DOJ) plus `private.plain()` on name, code and department; never changes a role; audited like `upsert_employee`.
- **`.xlsx` or `.csv`.** `.xls`, `.xlsm` and password-protected files stay out. A "Download template" button writes the header row with `js/xlsx.js`.
- **Reading:** `DecompressionStream('deflate-raw')` for the zip, as planned. The order allows `DOMParser`, but `js/xlsx-read.js` keeps its small tag scanner: Node has no `DOMParser`, so the module stays testable in Node, and a file with a `<!DOCTYPE` is refused outright (confirm).
- **Preview** shows each row's errors before anything is sent; the server checks everything again.

## 1. Objective

Today HR types each person into People, one form at a time. Slice H lets HR **load employees from one Excel file**: add new people and update existing ones (part H1). If the owner wants it, part H2 also loads **past attendance** from the old system.

Done looks like this:
- HR picks a file and sees a preview. Every row shows as new, changed (old → new, field by field), unchanged, or an error naming the cell.
- HR fixes errors in Excel and picks the file again, then saves in one click.
- Nothing is saved while any row has an error.
- Every change shows in the Audit log, and importing the same file twice changes nothing the second time.

## 2. Assumptions (correct me now or I proceed)

1. HR only. The button is "Import from Excel" in People, with a choice between People and Past attendance (H2).
2. `.xlsx` only, first sheet, headers in row 1. Headers match ignoring case and spaces (`Emp Code` = `emp_code`).
3. A person is matched by employee code. The email must be the person's Google (Gmail) address, as for the People form.
4. Dates may be real Excel dates, `YYYY-MM-DD`, or day-first `DD-MM-YYYY` / `DD/MM/YYYY` (Indian style). The preview shows each date as `3 Apr 2026`, so HR sees how it was read.
5. The file never leaves the browser. Only the checked fields below are sent to the database.
6. An import never deletes, deactivates, or changes a role or a team.

## 3. Reading the file (browser, no new dependency, CSP unchanged)

- **New pure module `js/xlsx-read.js`** (no DOM, like `report.js`), so Node tests run it. It takes the bytes from `File.arrayBuffer()` and returns the first sheet as rows of cells.
- **Unzip:**
  - Refuse a file over **5 MB**, or one that is not a zip (no `PK` signature).
  - A password-protected workbook or an old `.xls` (both start `D0 CF 11 E0`) gets: "Save it as an Excel Workbook (.xlsx) without a password."
  - Read the zip's central directory and inflate with the built-in `DecompressionStream('deflate-raw')`.
  - Inflated bytes are counted while streaming, never trusted from the header, and stop at **50 MB** in all (zip bomb).
  - Only these parts are read: `xl/workbook.xml`, its `.rels`, `xl/sharedStrings.xml` and the first sheet. A macro-enabled workbook (`.xlsm` content type) is refused.
- **XML:**
  - A small scanner for the few tags a sheet uses (`c`, `v`, `f`, `is`, `si`, `t`, `r`). No `DOMParser`, so there is no DTD and no entity expansion.
  - A part containing `<!DOCTYPE` or `<!ENTITY` is refused. Only the five named entities and `&#…;` references are decoded.
- **Cells:**
  - Shared and inline strings become text.
  - A whole number becomes text without `.0`, so phone `9840012345` and code `1001` survive.
  - In date columns, an Excel serial number becomes a date (1900 system with its leap-year quirk, and `date1904` when the workbook sets it).
  - A **formula cell** (`<f>`) is never evaluated and its cached value is not trusted. It is a row error: "B7 is a formula: copy the column and use Paste Values."
- **CSP:** no new script source, worker, `eval` or blob URL. `File` and `DecompressionStream` are built-ins. The preview renders cells with `textContent` only.
- **Template:** "Download current list" writes the headers and today's people with the existing `toXlsx` (text cells, so codes keep leading zeros). Editing that file and importing it is the easy path.

## 4. Checks shown in the preview (the server checks everything again)

**People (H1)**

- Columns:
  - required: `emp_code`, `full_name`, `email`;
  - optional: `department`, `phone`, `doj`, `wfh` (yes/no).
  - Any other column is listed in a banner as ignored. A `role`, `supervisor` or `active` column gets "set this in People". Nothing about roles or teams changes silently.
- **Text:**
  - Trimmed, and plain text by the CONTRACT §8 rule: no control, invisible or direction characters. Tamil and Hindi are fine.
  - Lengths: `emp_code` 1–20, `full_name` 1–100, `department` ≤ 100, `email` ≤ 254. Emails are lowercased and must look like `name@domain`.
- **Formula-looking text:** a `full_name` or `department` starting with `=`, `+`, `-` or `@` is an error, because it would run as a formula if someone later pastes it into a CSV.
- **Phone:** 5–20 characters of digits, `+ ( ) -` and space, with 5–15 digits. It may start with `+`.
- **Date of joining (`doj`):** a date from 1950-01-01 to a year from today.
- **Blank cells:** a blank optional cell keeps the current value. Clearing a value is done by hand in People.
- **Duplicates:**
  - The same code or email twice in the file makes both rows errors.
  - An email already used under another code is an error naming that code. This also catches codes whose leading zeros Excel dropped (`0012` read as `12`).
- **Existing people:**
  - Changed fields show old → new.
  - An **email change is refused**, because it would unlink the person's Google sign-in. Change it by hand in People.
  - An inactive person is updated but stays inactive, and the preview says so.
- **Limit:** 1,000 data rows (about 120 today).

**Past attendance (H2)**

- Columns: `emp_code`, `date`, `status`, `note`, one row per person per day. If the owner's sample (Q1) is a month grid, we read that layout instead.
- **Rules:**
  - The person exists and is active, and the code is active (case ignored).
  - WFH only for WFH-eligible people.
  - Notes are plain text, up to 500 characters.
  - Dates go from today − 366 days to today, the same window as marking by hand.
  - A blank status means the day is skipped.
  - The same person and day twice is an error.
- **Days already marked in the app are kept.** They show as "kept: already P". The import never overwrites or deletes a mark.
- **Limit:** 60,000 rows (120 people × 366 days ≈ 44,000).

The Save button ("Save 118 changes") appears only when there are no errors.

## 5. Database (Tester builds; additive and safe to re-run; no new table, so no backup change)

- **`import_people(p_rows jsonb)`** returns `{created, updated, unchanged}`.
  - HR only. It counts as one write call against the rate limit.
  - 1–1,000 rows, else `too_many_rows`.
  - One transaction: one bad row saves nothing. It fails with `invalid_input` or `duplicate`, and `detail` gives the file's row number (each row carries `row`).
  - **`upsert_employee`'s checks move into one private function that both RPCs call**: one validator, not a copy.
  - Rows are matched by `emp_code`. Email changes are refused, keys left out keep their value, and unchanged rows write nothing.
  - **Audit:** one `profile_change` row per created or changed person, `changed_by` = HR. This uses an existing action, so the check constraint is unchanged.
  - **Gap to close:** today `upsert_employee` checks lengths, phone and date of joining, but does not run `private.plain()` on `full_name`, `emp_code` or `department`. The shared validator adds it, so the People form gets the same rule. That is a small change in behavior, so the master must OK it.
- **`import_attendance(p_rows jsonb)`** (H2) returns `{saved, kept}`.
  - HR only. 1–5,000 rows per call. The browser sends one call per calendar month, oldest first.
  - `insert … on conflict do nothing`: it never overwrites and never deletes.
  - `save_day`'s code, WFH and active checks move into one private function that both RPCs call. The import's own date window is today − 366 days to today.
  - **Audit:** the existing attendance trigger writes one `insert` audit row per saved day.
  - **All or nothing per month.** One call for a whole year risks the 8 s statement timeout and the request size limit. If a month fails, the months before it stay saved; running the same file again finishes the rest without duplicates. The screen says which months were saved.
- **Limits:** the numbers sit with the other constants at the top of `supabase/schema.sql`. CONTRACT §6 gets two rows and §9 notes that each import call counts once.

## 6. Tests

- **`tests/xlsx-read.test.js`** (Node, pure):
  - reads a file made by `toXlsx` (stored entries);
  - reads a deflated file the test builds with `CompressionStream` (shared strings, numbers as text, 1900 and 1904 dates, Tamil and Hindi);
  - refuses: over 5 MB, not a zip, `D0 CF 11 E0`, `<!DOCTYPE`, and a zip that inflates past the budget;
  - flags formula cells.
- **`tests/import.test.js`** (pure checks): for each rule in section 4, one row that passes and one that fails. Also covers duplicates in the file and against the database, the refused email change, formula-looking text, and the ignored-columns banner.
- **`tests/db/import.test.js`** (PGlite):
  - only HR can call it (`forbidden` for supervisor and employee);
  - 1,001 rows gives `too_many_rows`;
  - one bad row saves nothing;
  - a rerun gives all `unchanged` and no new audit rows;
  - one audit row per change;
  - `role`, `supervisor_id`, `active` and `user_id` never change;
  - attendance keeps existing marks;
  - each call counts once against the rate limit.
- **Command:** `node --test tests/xlsx-read.test.js tests/import.test.js tests/db/import.test.js`

## 7. Boundaries

- **Always:**
  - the server re-checks every field, since the preview is only a convenience;
  - render file content with `textContent`;
  - keep the file in memory only (no `localStorage`), dropped when the dialog closes.
- **Ask first:** the plain-text tightening of `upsert_employee`; any table or audit-action change; raising a limit.
- **Never:**
  - a new dependency or a CSP change;
  - evaluating a formula;
  - sending the file, or any column not listed above;
  - changing a role, team, active flag or sign-in link;
  - overwriting or deleting attendance.

## 8. Success criteria and risks

**Success criteria:**
- A 120-person file previews in under 2 s and saves in one call.
- With any error row, Save stays hidden and nothing reaches the server.
- Importing the same file twice: the second preview is all "unchanged", and saving writes nothing.

**Risks:**
- **Wrong Gmail:** a wrong address means that person can't sign in. The preview lists every email for HR to check.
- **Ambiguous dates:** dates are read day first. `03/04/2026` is 3 April, and the preview shows it in words.

## 9. Questions for the owner (default if you only say "confirm")

1. **Can you send sample files?** One employee Excel file and, if you have one, one attendance file from the old system, with the real column headers. Names and phones may be blanked. Default: **we build for the app's own template** (section 3) and the columns in question 3.
2. **Employees only, or past attendance too?** Default: **employees now (H1)**. Past attendance comes as H2, only after you confirm and send a sample.
3. **Which employee columns?** Default:
   - **employee code, name, email (their Gmail), department, phone, date of joining, WFH yes/no**;
   - role and supervisor stay on the People screen.
4. **Update existing people, or only add new ones?** Default:
   - **both**: new codes are added, and existing codes are updated, shown old → new before saving;
   - email changes, and people missing from the file, are left alone.
5. **For past attendance: how far back, and do imported Sundays count toward comp-off?** Default:
   - **up to 12 months back**, using the app's codes (P, A, CL and so on);
   - days already marked in the app are kept;
   - Sundays count toward comp-off like any marked day.

## Out of scope (deferred)

- `.xls`, `.xlsm`, `.csv` and password-protected files: save as `.xlsx` first.
- Role, supervisor and active columns: set them in People, so nothing changes a role silently.
- Deactivating people missing from the file, or deleting anything.
- Attendance history for people who have left (inactive): the `save_day` rules refuse them.
- Mapping the old system's codes to ours on screen: the file uses our codes.
- Check-in times from the old system.
- One atomic save for a whole year of attendance (a staging table): the monthly calls are safe to repeat instead.
- A separate summary "import" audit row.
