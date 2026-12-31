# Spec R: zones for chosen people, OD with a time window approved by HR, half-day cuts for lateness (a delta to Specs N, O, Q and J)

Status: approved by the owner on 31 Dec 2026 ("Yes, build both"), together with Spec S.

**The owner's words, 30 Dec 2026:**
- "hr has the ability to choose all the zone for all the people and supervisor also / in that dashboard it should showen / od request should mention time duration also / hr should approve after that time the emp or any person not inside zone the check in should off / minimum / if 3 days the emp or any other people become late it should cut half day salary / employee were 1 hr late half day salary cut"
- **Answers:**
  - zones: "Choose who each zone is for";
  - OD time: "Yes, that's right";
  - 3 lates: "Every 3 lates in a month (Recommended)";
  - 1 hour late: "No, cut once (Recommended)";
  - OD approval: "Only HR (Recommended)".
- **The phone question is answered by Spec S, not here.** The owner asked "if i went zone out it should automatically check out ??..". The phone app in Spec S answers it.

## Objective

1. **R1. HR chooses who each zone is for:** everyone, or chosen people. A supervisor chooses for their own team: the whole team, or chosen members. Each person's check-in, automatic check-out and "Show my zones" use exactly their zones.
2. **R2. OD gets a time window.** An OD request carries a from-time and a to-time, and only HR approves it. Inside the window, check-in works anywhere. After it, a person who is not inside a zone is checked out.
3. **R3. Lateness costs half days.** These days each show "0.5 day deducted" in the payroll summary and in History:
   - every 3rd late day of a month;
   - every day checked in 1 hour late or more.

## Current behaviour

**Zones**
- The scope is 'everyone' (made by HR) or 'team' (a supervisor's whole team).
- `private.zones_for(person)` lists the zones that apply to a person.
- `upsert_zone` takes the scope from the role, and the scope never changes.
- `get_zones` gives HR every zone. A supervisor gets the everyone zones and their own.
- Who may edit: HR may edit any zone; a supervisor only their own team zones.

**OD**
- An OD request (`od_requests`) is for a whole day.
- `request_od`: the person asks, or their supervisor asks for a team member.
- `decide_od`: HR (never their own) or the person's supervisor (`private.check_team_decider`, within `sup_days`).
- Approving marks the day OD.
- `private.on_od(emp, day)` is true on a day with an approved OD. On that day:
  - `check_in` skips the zone rule all day;
  - `ping_location` never checks the person out;
  - `my_zones` returns `on_od_today`.

**Automatic check-out**
- `ping_location` checks a person out only when they checked in inside a zone (`in_zone_id` set).
- It needs `private.out_secs()` (60 s) outside, and the stamp is the last time inside, never before the last ON.
- At 6:30 PM, `private.auto_checkout` closes everyone still ON. `private.night_close` closes earlier days.

**Late**
- `isLate` (js/hours.js): a check-in after start + grace (09:16 or later with today's rule), and before 6:30 PM.
- `lateDays` skips Sundays and days marked HL or PERM.
- The payroll summary's `late` column counts every late check-in. No day is deducted for lateness.
- Permissions: the 3rd and later permission of a month shows "0.5 day deducted" (`permDeducted`). The screens count it from the marks, in days, never money.

## New behaviour

### R1. Who a zone is for

**The choices**
- **HR's zone:** "Everyone", or "Chosen people". Chosen people can be any active person: employees, supervisors or HR.
- **A supervisor's zone:** "My whole team", or "Chosen people" from their own team only.
- **The kind never changes.** A zone stays an HR zone or a supervisor's zone for life, as the scope never changes today. Only who it is for changes, also when HR edits a supervisor's zone.

**A person's zones are:**
- every Everyone zone;
- their supervisor's whole-team zones;
- every zone chosen for them.

A supervisor's chosen zone counts for a person only while two things hold, as whole-team zones work today:
- that person is on the supervisor's team;
- the supervisor is active.

HR's chosen zones count for their people whoever made them.

**What uses the list:** `check_in`, `ping_location`, `check_out` and `my_zones` keep calling `private.zones_for`. Only the list it gives changes.

**Data**
- New table `public.zone_people (zone_id, person_id)`. Its primary key is both columns.
- RLS is on, with no policies: only the functions reach it.
- `zones.scope` gains 'people'.

**`upsert_zone`**
- It takes `scope`. For 'people', it also takes `people`: 1 or more distinct ids of active people.
- HR may choose 'everyone' or 'people' for an HR zone.
- A supervisor may choose 'team' or 'people' for their zone. Every chosen person must be on their team, else `forbidden`.
- Editing may switch between the two choices of the zone's kind, and it replaces the list.
- A 'people' zone with no people is `invalid_input`.
- Who may edit and delete stays as today.

**`get_zones`:** a 'people' zone the caller may edit carries `people` (the ids).

**Screens**
- The zone form asks "Who is this zone for?" and has a tick list with a search box (name, code, department).
- The zone list says "Everyone", "Whole team" or "3 people: A, B, C…".

**Backup:** the backup and the restore carry `zone_people`.

### R2. OD with a time window, approved only by HR

**The request**
- The OD form asks From and To ('HH:MM'), as the permission form does.
- To is after From, and no later than 6:30 PM (`private.auto_out_min()`).
- The date rules stay as today.
- New columns `od_requests.from_min` and `to_min`. They are null only for requests made before this change; those stay whole-day.

**Approval**
- Only HR approves or rejects an OD, never their own.
- A supervisor can still ask for an OD for a team member, and see it.
- `decide_od` by anyone else is `forbidden`. The supervisor screens lose the approve and reject buttons for OD.

**Inside the window**
- `check_in` works anywhere. It still notes a zone when the person is inside one.
- `ping_location` doesn't check the person out.

**Before the window and after it:** the normal zone rule applies. Check-in needs a zone, and being outside a zone checks the person out.

**After the window ends**
- `ping_location` checks out a person who is outside every zone. This includes people who checked in at the OD site; today only check-ins made inside a zone are checked out.
- The stamp is the later of the OD end and the last time seen inside a zone, never before the last ON.

**When no location arrives** (the website is closed, and no app)
- The 6:30 PM job closes a day whose OD window has ended at the OD end, unless the person was seen inside a zone after the window.
- `night_close` does the same for a missed run.

**Unchanged:** approving still marks the day OD.

**Screens and `my_zones`**
- `my_zones` returns the window, `od: {from, to}` or null, in place of `on_od_today`.
- The check-in card and "Show my zones" say, for example: "OD today, 10:00 AM to 4:00 PM: check-in works anywhere in this time. After 4:00 PM, be inside a work zone or you are checked out."
- Every OD list shows the times, HR's approval list too.

### R3. Half-day cuts for lateness

**One rule** in js/hours.js. The payroll summary, History and the Late report all use it, so their counts agree.
- **Days that count:** working days only. Not Sundays, not company holidays, and not days marked HL or PERM.
- **Which time and rule:** the day's first check-in (`check_in`), judged by that day's work rule (start and grace).
- **Late:** after start + grace, and before start + 60 minutes. With today's rule, that is 9:16 to 9:59 AM.
- **1 hour late:** start + 60 minutes or later, and before 6:30 PM. With today's rule, that is 10:00 AM to 6:29 PM.

**The cuts**
- Every 3rd late day of a calendar month (the 3rd, 6th, 9th…) is 0.5 day deducted. The count starts again each month.
- Every 1-hour-late day is 0.5 day deducted, and it doesn't count toward the 3.
- They apply to everyone who checks in: employees, supervisors and HR, staff and labourers.

**Where they show**
- **Payroll summary (screen and Excel):**
  - "Late", the count;
  - "1 h late", the count;
  - "Late cut", in days;
  - "Total deducted", the permission cut plus the late cut.
- **History:** those days say "0.5 day deducted (3rd late)" or "0.5 day deducted (1 hour late)".
- **Check-in card:** its "(late)" note also says when the day costs half a day.
- It is counted in days, never money, and the day's mark stays P.

## Success criteria

### R1
- A person on a chosen list checks in inside that zone: it works.
- A person not on the list, with no other zone there, gets `out_of_zone`.
- A supervisor gets `forbidden` when they:
  - choose someone outside their team;
  - make an Everyone zone;
  - change a zone's kind.
- HR can choose a supervisor or another HR.
- When a person is taken off the list:
  - their next check-in and ping no longer count that zone;
  - "Show my zones" stops showing it.
- A person moved to another team loses the old supervisor's chosen zones.
- A restore from backup brings back `zone_people`.

### R2
- `request_od` gives `invalid_input` when:
  - the times are missing;
  - To is at or before From;
  - To is after 6:30 PM.
- `decide_od`:
  - by a supervisor gives `forbidden`;
  - by HR for someone else works;
  - by HR for themselves gives `forbidden`.
- Check-in outside every zone works inside the window, and gives `out_of_zone` before it and after it.
- After the window, two outside readings 60 s apart check the person out, stamped at the OD end (or at the later last-inside time).
- The 6:30 PM job:
  - closes an OD day with no inside sighting after the window at the OD end;
  - closes an OD day with such a sighting as today.
- An old OD request without times still covers the whole day.

### R3
- Late days in a month give these cuts: 2 gives 0; 3 gives 0.5; 5 gives 0.5; 6 gives 1.
- Check-in times give:
  - 10:00 AM: 0.5, and not counted toward the 3;
  - 9:59 AM: late;
  - 9:15 AM: on time.
- Sunday, holiday, HL and PERM days are skipped.
- A late day in December doesn't count in January.
- After a rule change in the middle of a month, each day uses its own rule.

### Must not change
- Everyone and whole-team zones work as today.
- People with no zones are not affected.
- Permissions stay 2 free a month.
- The evening rules (after 6:30 PM) stay.

## Boundaries (only the deltas)

- The schema changes go live only through the owner's own paste, then the fingerprint check.
- Payroll stays in days, never money.

## Agents

- **backend:** the schema and its db tests.
  - R1: `zone_people`, `zones_for`, `get_zones`, `upsert_zone`.
  - R2: the columns, `request_od`, `decide_od` for HR only, and the window rules in `check_in`, `ping_location`, `auto_checkout`, `night_close` and `my_zones`.
- **frontend:** the screens and their page tests.
  - R1: the zone form and list.
  - R2: the OD form and lists, and the text on the check-in card and in "Show my zones".
  - R3: the late rule in hours.js, the payroll summary, History and the Late report.
- **security:**
  - attack tests: a supervisor choosing outside the team, a change of a zone's kind, forged times, a supervisor deciding an OD;
  - a review.
- **devops:**
  - the backup and the restore of `zone_people` and the OD times;
  - CI.
- **tester:**
  - browser checks at desktop and at 375 px;
  - a mutation pass on the new rules.

## Assumptions (the owner can change them)

- Travel to and from the OD site belongs inside the OD window.
- An afternoon OD doesn't excuse a late morning.
- "minimum" in the owner's message means "at least 3 lates".

## Not in R

- **The Android app** that sees people leave a zone while the phone is locked: Spec S.
- **An HR map of every zone for every person:** the owner didn't choose it.
