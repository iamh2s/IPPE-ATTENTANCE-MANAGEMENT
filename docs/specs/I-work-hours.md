# Spec: Work-hours settings (slice I) — V1

Status: proposed. Module id: `work-hours`. Not yet approved; no code until the owner answers the questions below and the spec is approved in a later turn.

## Objective

HR can change the work rules the app uses today. They are fixed in `RULES` in `js/hours.js`:

| Rule | Today | Used for |
|---|---|---|
| Start of work | 09:00 | Base for lateness |
| Grace after start | 15 min, so late from 09:16 | `isLate` |
| Full day | 8 h net | Short, overtime |
| Lunch allowance | 60 min | Lunch over the allowance |

Changes live in the database. The check-in card, My attendance, reports, the Today card and the Excel exports all read them from there, so every screen agrees.

A change applies from a chosen date. Days before that date keep the rules they were worked under. Every change is audited (who, when, old and new values, effective date, and a reason).

Success for the user: HR changes the start time or full-day hours once, and from the next day every screen shows the new rule. Last month's totals do not move.

## Commands

No new commands. Tests run with the repository's own command:

- Focused: `node --test tests/hours.test.js tests/grid.test.js tests/today.test.js`
- Full suite (integration only): `npm test`

## Project Structure

- `supabase/schema.sql`: new table `work_rules`, the read and write RPCs, the audit rows. Owned by Tester and Backend; schema changes are "ask first".
- `js/hours.js`: the rules become a parameter. The module keeps its pure functions and gets no DOM or network code.
- `js/api.js`: one read (`get_work_rules`), loaded once with the codes and profiles.
- `js/settings.js` (new, HR only): the form and the history list. Owned by Frontend.
- `tests/hours.test.js`: rule changes, effective dates, and every existing check kept.

## Design

**Table `work_rules`:** one row per change. Columns: `effective_from date` (primary key, India date), `start_min`, `grace_min`, `full_min`, `lunch_min` (integers, with range checks), `changed_by`, `changed_at`, `reason`. The rule for a day is the row with the largest `effective_from` that is on or before that day's date.

**RPCs:**
- `get_work_rules()`: any signed-in person. Returns every row, so each screen can pick the rule for each day it shows.
- `set_work_rules(p_effective_from, p_start_min, p_grace_min, p_full_min, p_lunch_min, p_reason)`: HR only. Writes one row and one audit row, in one transaction.

**Effective date:** must be today or later, India date. A change cannot reach back into days already worked. (The owner decides this; see questions.)

**Code:** `hours.js` functions take the day's rule: `isLate(checkIn, rule)`, `overtimeMinutes(net, r, rule)`, `isShort(net, rule)`, `lunchOverMinutes(r, rule)`. The current `RULES` object becomes the default used only when no rule is loaded, and the tests cover that fallback. `grid.js` `workTotals` and `reports.js` pass each row's rule.

## Testing Strategy

- Unit (`tests/hours.test.js`, pure): each function with an old and a new rule. Boundary: a check-in at the first late minute, with a grace of 15 min, is late; the minute before is not.
- Unit: a change effective tomorrow leaves today's rule unchanged; a change effective today applies to today.
- Unit (`tests/grid.test.js`): totals for a month that spans a change keep each day on its own rule.
- Database (Tester, `tests/db`): `set_work_rules` refuses a non-HR caller and a past date; each write adds exactly one audit row; `get_work_rules` returns rows in date order.
- Browser check: not required for V1 beyond the settings form.

## Boundaries

- **Always:** keep old days on their old rule; audit every write; keep the screens reading one source.
- **Ask first:** any schema change (`work_rules`, the RPCs, the audit values); any change to the late rule's wording in CONTRACT.md.
- **Never:** change a status code, a check-in, or a stored total. This slice changes how times are judged, not the data.

## Success Criteria

1. A rule change effective tomorrow shows on the card, My attendance, reports and Excel from tomorrow, and not before.
2. Days before the effective date keep their old late, short and overtime results on every screen.
3. A non-HR caller gets `forbidden`; a past effective date is refused.
4. Every write leaves one audit row with the old and new values.
5. The existing late rule (09:16 or later with the default settings) still holds on the default settings.

## Out of Scope (Deferred)

- Different hours per team or site: needs a rule per person or group; defer until the owner confirms it is needed.
- Saturday half day and night shifts: each is its own rule shape; defer.
- Editing old days' rules: the audit history stays as it is; a correction is a new effective rule and a manual fix, not a backdated edit.

## Open Questions (each with the default I will build unless you say otherwise)

1. **Same hours for everyone, or per team or site?** Default: one set of hours for everyone. Confirm.
2. **A Saturday half day?** Default: no, Saturday is a normal day. Confirm.
3. **A night shift that crosses midnight?** Default: not supported. Confirm.
4. **Can a change take effect on a past date?** Default: no, only today or later (India date). Confirm.
5. **Who can read the rule history?** Default: HR only, like the audit log. Confirm.
