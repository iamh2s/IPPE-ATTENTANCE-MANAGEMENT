# Spec: Slice G, leave requests — V1

Status: proposed, waiting for the owner's answers (section 9). No code is written yet. Inherits `docs/CONTRACT.md` for stack, commands, code style and the CSP rules.

## 1. Objective

Today leave exists only as a mark: HR or a supervisor types CL, SL, HL, LOP or CO into Mark attendance. Slice G lets an **employee ask** for leave, and lets the **supervisor or HR decide**. An approved request writes the marks, so Reports, the Excel sheet, comp-off and the dashboard need no change.

Done looks like: an employee sends a request in under a minute on a phone; the approver sees it in Requests, approves it in one tap; the days show in My attendance with the right code, and a rejected or cancelled request leaves no mark.

## 2. Assumptions (correct me now or I proceed)

1. Leave types are the existing codes **CL, SL, HL, LOP, CO**. No new status code.
2. A request is a date range, one type, one reason (plain text, 1 to 300 characters, the same rule and the same "no medical details" hint as the time-fix reason).
3. **HL (half day) is one day only** and counts 0.5 through the code's own `present_value`. Other types may span up to 31 days.
4. Approval writes one attendance row per day, with `marked_by` = the approver. It **skips Sundays** and **days that already have any mark** (HOL, P, A, and so on). It never overwrites.
5. Reuse, do not rebuild: the Requests section, `request_*` / `get_*` / `decide_*` naming, `already_decided`, the plain-text rule in `js/corrections.js`, the 30-writes-a-minute limit.

## 3. What each role does

| Role | Can |
|---|---|
| Employee | Ask for leave. See own requests and their status. Cancel a request while it is waiting. |
| Supervisor | The same for themselves. Approve or reject requests of their team whose first day is within the last 7 days or later (the same window as marking). Their own requests go to HR. |
| HR | Approve or reject anyone's, any date (never their own: another HR does). Employees with no supervisor go to HR. |

## 4. Screens (frontend, `js/leave.js` new, `js/my.js`, `js/requests.js`, `index.html`)

- **My attendance:** an "Ask for leave" form under "Fix my times": type, from, to, reason, and a live line "3 working days (1 Sunday skipped)". HL hides "to". CO shows the balance ("You have 2 comp-off days"). A "My leave requests" table: dates, type, days, status, **Cancel** on waiting rows. Same labels, `aria-live`, `aria-disabled`, no inline handlers.
- **Requests** (supervisor, HR): a "Kind" switch, **Time fixes** (today's list) and **Leave**, next to the Waiting / Approved / Rejected filter. A leave row: Person, Type, From to To, Days, Reason, Approve, Reject. After a decision the list reloads. An approval changes marks, so it also marks the Dashboard stale (`invalidate()`).
- Pure rules in `js/leave.js` (unit tested): `leaveDays(from, to)` counts non-Sundays, `leaveProblem(...)` (type, order of dates, 31-day span, HL one day, past limit, reason), `leaveText(r)`.

## 5. Database (Tester builds; Backend updates backup)

- **Table `leave_requests`:** `id`, `employee_id`, `leave_type` (CL, SL, HL, LOP, CO), `from_date`, `to_date`, `reason`, `status` (pending, approved, rejected, cancelled), `decided_by`, `decided_at`, `created_at`. Checks: `from <= to`, span at most 31 days, HL has `from = to`. No direct access (RLS, as for `correction_requests`). Added to the backup `TABLES`.
- **RPCs:** `request_leave(p jsonb)`, `get_leaves(p_status)` (same visibility and `can_decide` shape as `get_corrections`, plus `days`), `decide_leave(p_id, p_approve)` (returns the request and `{written, skipped}`), `cancel_leave(p_id)` (own, pending only).
- **Rules inside `decide_leave`:** one transaction; locks the request; re-checks overlap and the CO balance; inserts only days with no row; marks Sundays as skipped; writes audit rows through the existing attendance trigger plus one `leave_change` audit row for the request.
- **New errors:** `overlap` ("You already have a leave request for some of these days."), `no_comp_off` ("Not enough comp-off days left."). Reused: `invalid_input`, `forbidden`, `duplicate` is not used, `already_decided`, `date_locked`.
- **Doc changes:** CONTRACT §4, §6, §7, §8, §11.

## 6. Tests

- **Unit (frontend):** `leaveDays` over Sundays and month ends; `leaveProblem` each branch; plain-text set shared with `corrections.js`; HL rules.
- **Screen (Node, fake page, as `tests/requests.test.js`):** form sends `{p}`; overlap and `no_comp_off` texts; Cancel on waiting rows only; kind switch reloads; approval invalidates the dashboard; `already_decided` keeps its message.
- **Database (Tester):** validation (type, dates, span, HL, reason characters); visibility (own, team, HR); `can_decide` (never own, 7-day window, no supervisor to HR); approval writes the right rows and skips Sundays and marked days; a second approval gives `already_decided`; two pending CO requests cannot together exceed the balance; cancel; audit rows; rate limit; no direct table access; backup and restore round trip.
- **Browser/E2E checklist:** employee to supervisor to Mark attendance view, on a phone.

## 7. Boundaries

- **Always:** server decides everything; reason is plain text; approvals are one transaction; the page re-reads after every decision.
- **Ask first:** a holiday table; yearly limits that block; leave older than 31 days; any new status code.
- **Never:** overwrite an existing mark; let a person decide their own request; delete attendance rows on reject or cancel of a request that was never approved.

## 8. Success criteria and risks

Success: the five roles' flows above work end to end; Reports and Excel show the approved days with no code change; all new tests pass; a double tap sends one request.

| Risk | Answer |
|---|---|
| Approval would overwrite a mark someone made on purpose | Never overwrite; the answer says how many days were skipped, and HR fixes the rest in Mark attendance. |
| No holiday list, so holidays are not known | Skip only Sundays and days already marked (HR marks HOL ahead). A holiday table is deferred (Q5). |
| CO balance can go wrong when two requests are pending | The balance is checked again at approval, under the lock. |
| A supervisor's 7-day window leaves old requests with HR only | Same rule as marking and T-05; the screen shows "Only HR can decide" for those rows. |
| Sole HR cannot have their own leave approved | HR marks their own days in Mark attendance; noted in the E2E list. |
| SL reasons hold health details | The hint, plain text, visibility only to the person, their supervisor and HR; backups keep them (as T-90). |
| A day is approved as leave while the person also checked in | Check-in never changes marks; the My page shows both, the approver sees the day count. |

## 9. Questions for the owner (default if you only say "confirm")

1. **Yearly limits for CL and SL?** Default: **none enforced**. The request form only shows days used this year.
2. **Leave for past days (sick leave after the fact)?** Default: allowed back **31 days**, future up to 366 days; older is marked by HR.
3. **Who approves?** Default: **team supervisor or HR**; no supervisor means HR; never your own; a supervisor decides only within the last 7 days.
4. **Can the employee cancel?** Default: **yes while it is waiting**. After approval only HR removes the marks, in Mark attendance.
5. **Holidays and existing marks?** Default: **no holiday table**. Leave skips Sundays and any day already marked (so HR marks HOL first). HL is one day, counts 0.5.

## Out of scope (deferred)

Holiday table; leave balances that block requests; half-day on the first or last day of a range; notifying people by email or phone; attachments such as medical papers; carry-forward of balances; recurring leave.
