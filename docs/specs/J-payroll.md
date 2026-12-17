# Spec: Payroll summary (slice J) — V1

Status: proposed. Module id: `payroll-summary`. Depends on slice I (`work-hours`) for the late and overtime rules; build after I. Not yet approved; no code until the owner answers the questions below and the spec is approved in a later turn.

## Objective

HR gets one monthly summary per employee, to hand to payroll. It is an Excel file, HR only, read-only: it changes no status and no total.

Each row (one employee for the month) shows:

- **Attendance:** present days, absent days (A), and each leave type (CL, SL, LOP, PERM, HL); holiday days (HOL).
- **Sundays:** Sundays worked, comp-off earned, comp-off used, comp-off balance at month end.
- **Time:** late days, hours worked, overtime hours.

Success for the user: payroll takes the sheet as the attendance input for the month, and its counts match the Reports screen for the same month.

## Commands

No new commands. Tests run with the repository's own command:

- Focused: `node --test tests/payroll.test.js tests/grid.test.js`
- Full suite (integration only): `npm test`

## Project Structure

- `js/payroll.js` (new, pure): turns the month's rows, check-ins and rules into one summary row per person. No DOM, no network.
- `js/reports.js`: one button, "Payroll (Excel)", shown to HR only; it calls `payroll.js` and `xlsx.js`.
- `js/xlsx.js`: reused; no change.
- `tests/payroll.test.js` (new): fixtures per count, including the boundary cases below.

No database change: the summary reads `get_attendance`, `get_checkins` and `get_comp_off`, which HR already reaches.

## Definitions

- **Present days:** the sum of `present_value` over the month's rows, so HL (0.5) counts half, P, WFH, OD and PERM count 1. Matches `summarizeMonth` on the Reports screen.
- **Absent:** rows with code A.
- **Leave types:** rows with CL, SL, LOP, PERM, HL, each counted as its own column.
- **Holidays:** rows with code HOL.
- **Sundays worked:** Sunday rows whose code has `present_value > 0` (same rule as the comp-off earned count).
- **Comp-off earned / used / balance:** as `get_comp_off` and `compOffBalance` already compute them.
- **Late days:** check-ins at the late threshold from slice I (09:16 or later with default settings), counting days with no check-out.
- **Hours worked:** the sum of net minutes per day (`netMinutes`), as in slice C. A day with no check-out counts no hours.
- **Overtime hours:** `overtimeMinutes` per day, summed, so an automatic check-out (`auto_out`) gives no overtime.

## Testing Strategy

- Unit (`tests/payroll.test.js`, pure): each count with a fixture. Must include: HL counts 0.5 present; a Sunday with a mark but no check-in; an auto check-out with no overtime; a day with a check-in and no check-out (no hours, still late if after the threshold); an employee with no rows (all zeros).
- Reconciliation: for one month, present days in the summary equal `summarizeMonth(...).present` on the Reports screen. Test with a fixture that uses both.
- Excel: the file is a valid zip with CRC checks, numbers as numbers, nothing as a formula (reuse the checks in `tests/grid.test.js`).
- Permission: the button is hidden for supervisors and employees (`security/` frontend check, Security's file).

## Boundaries

- **Always:** match Reports' counts; keep the file HR only; keep phone numbers out unless the owner asks (see questions); no formula cells.
- **Ask first:** adding any money or pay-rate column (the app has no salary data, and none is planned); any database change; a new export format.
- **Never:** write to attendance, comp-off or check-in data; send the file anywhere but the HR's own download.

## Success Criteria

1. For a chosen month, every row's present, absent, leave and holiday counts equal the Reports screen's counts for the same employee.
2. Sundays worked and comp-off earned, used and balance match `get_comp_off` and the My attendance comp-off figures.
3. Overtime excludes automatic check-outs; hours worked excludes days with no check-out.
4. The file downloads for HR only and is a valid Excel workbook.
5. The sheet's period is the one the owner chooses (see questions), and the period is printed in the title row.

## Out of Scope (Deferred)

- Pay amounts, rates, deductions, and tax: the app holds no salary data. Defer until the owner decides whether salary data belongs in this app at all.
- Automatic payroll transfer: defer; this slice only produces the sheet.
- Multi-month or quarterly summaries: defer; monthly first.

## Open Questions (each with the default I will build unless you say otherwise)

1. **A sample of the sheet payroll uses now?** Default: build the columns above and adjust them to the sample when it arrives. Confirm, or send a sample file.
2. **Period: 1st to last of the month, or a cutoff such as the 26th to the 25th?** Default: 1st to last. Confirm, or give the cutoff dates.
3. **Is overtime paid, or is comp-off the only reward?** Default: report overtime hours only; no pay amounts. Confirm.
4. **How HL counts?** Default: half a present day (`present_value` 0.5, as in the status-code seed), and a half-day leave in the HL column. Confirm.
5. **Should phone numbers and department appear on the payroll sheet?** Default: no phone; department yes, as on the Reports screen. Confirm.
