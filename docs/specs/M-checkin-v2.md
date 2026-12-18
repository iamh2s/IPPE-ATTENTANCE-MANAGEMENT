# Spec M: check-in v2 (one switch, evening overtime)

Status: built by backend, 18 Dec. Rules R1 to R16 and R18 (security's notes): `docs/orders/2026-12-18-checkin-v2.md`.

## Data model (additive; nothing is dropped from a table)

- `checkins.away_secs int not null default 0` (at least 0): the switched-OFF time between the first ON and the last OFF.
  Hours = `check_out - check_in - away_secs`; off time = `away_secs` (R3). `check_in` stays the first ON (late is judged
  on it) and `check_out` the last OFF.
- `checkins.on_at timestamptz`: when the current or last ON started (the first ON sets it to `check_in`). Used only to
  count overtime; `get_checkins` hides it like the zone columns.
- `overtime_requests.minutes int` (0 to 1440, null on old typed rows, which count `to - from`) and
  `overtime_requests.minutes_by uuid` (the HR who last set the hours; null while the server keeps them).
- An automatic entry has the fixed note `private.auto_ot_note()`, "Recorded automatically from the switch", as auto-Absent
  marks do. The JSON gives `auto: true` for it.
- `private.auto_out_min()` becomes 1110 (6:30 PM), the one constant of R4; pg_cron `auto-checkout` runs at `0 13 * * *`.
- `private.m_live_from()` joins the two go-live dates at the top of schema.sql (R15). A work rule from that day is seeded,
  if none exists for it: start 540, grace 15, full day 570, lunch 0 (R9).

## RPC changes

- `check_in(lat, lng, accuracy)` is the ON switch.
  - No row today: works as now.
  - Row open: `already_checked_in`, as now.
  - Row switched OFF: ON again (R2). The same Sunday and position checks run as on the first ON. Then `away_secs` grows by
    now minus `check_out`; `check_out` becomes null and `auto_out` false; `on_at` is now; `in_zone_id` is this ON's zone.
    No new mark and no second holiday-work request (R10).
  - At or after 6:30 PM India, `worker_type` other than `labour` gets `checkin_closed`, on a first ON and on an ON again (R5).
    A labourer then needs an applicable zone and a clear position inside it, else `checkin_closed`; WFH, OD and permission
    don't exempt it (H1).
- `check_out(lat, lng, accuracy)`, all optional: a clear position inside an applicable zone sets `last_inside_at` to now (R18).
- Every OFF runs `private.switch_off(row, at, auto)`. It sets `check_out` and `auto_out`. For a labourer on a working day,
  an interval switched ON at or after 6:30 PM by server time (R18) adds the time from `on_at` to the earlier of `at` and the
  last sighting (H1; no sighting, nothing), in whole minutes rounded down, to the day's
  automatic entry. The entry is made pending if the day has no entry yet; a rejected or cancelled day stays closed. It is updated only while it is
  pending, automatic, and HR has not set its hours (R6). Callers:
  - `check_out` (manual OFF);
  - `ping_location` (zone exit, stamped at `greatest(last_inside_at, on_at)`);
  - `private.auto_checkout()` (6:30 PM);
  - a new `private.night_close()` (pg_cron `35 18 * * *`, 00:05 India). It closes rows of the day before that are still
    ON, at `greatest(on_at, last_inside_at)`, as automatic (R8).
- Lunch (R9, R12): `start_lunch` and `end_lunch` are dropped. `ping_location`, `check_out` and `auto_checkout` lose their
  lunch steps. `request_correction` takes `check_in` and `check_out` only; the lunch fields give `invalid_input`.
- `request_overtime(p)` (R7) is for HR only, never for their own entry (R18); anyone else gets `forbidden`.
  - `p` gains `employee_id`: an active labourer.
  - `from` must be at or after 6:30 PM, else `overtime_outside`.
  - No check-in is needed (the case of a dead phone).
  - The call is audited as `overtime_change`, null to the entry with its id.
- `private.check_overtime` keeps only three checks: not an off day, a labourer, and from at or after 6:30 PM.
- New `set_overtime_minutes(p_id bigint, p_minutes int, p_reason text)`.
  - HR only, not their own entry (R18); the entry is waiting or approved; 0 to 480 minutes, so work past midnight fits
    (M3); a plain-text reason is required.
  - Audited as `overtime_change`, `{id, minutes}` to `{id, minutes, reason}`.
  - Returns the entry JSON.
- `overtime_json`: `minutes` is the entry's `minutes` if set, else `to - from`. It adds `auto`, `hr_set` (true when HR
  set the minutes), and the day's `on_at` and `last_inside_at` for the approver (R18). `comp_off_earned` counts approved entries by the same `minutes`.

## New names for the pages

- Error `checkin_closed`: "Check-in is not allowed for you."
- Audit action `overtime_change` (label "Overtime change").

## Tests (`tests/db/checkin_v2.test.js`, plus the pins in `security.test.js`)

- **R2:** ON again after a manual OFF and after a zone OFF, with the position check; `already_checked_in` while ON.
- **R3:** `away_secs` and hours over three intervals.
- **R5, H1:** `checkin_closed` for staff, HR and an owner at 6:30 PM, and for a labourer with no zone, no position, a
  position outside or WFH; a labourer inside a zone may switch ON. An ON after midnight starts a new day (M2).
- **R6:**
  - the entry is made and then updated by each OFF (manual, zone, 6:30 PM, night);
  - one entry per day;
  - none on a Sunday or a holiday, and none for staff;
  - the entry is left alone once decided or once HR has set its hours.
- **R7:** HR adds an entry with no check-in; anyone else is refused; the add is audited.
- **R8:** the night close stamps the last time inside the zone, else the ON time; it makes no entry over midnight.
- **R9:** the lunch RPCs are gone, and a lunch field in a correction is refused.
- **`set_overtime_minutes`:** who may call, the range, the audit, and comp-off from HR's minutes.
- **Pins:** the RPC list, grants and the rate budget.
