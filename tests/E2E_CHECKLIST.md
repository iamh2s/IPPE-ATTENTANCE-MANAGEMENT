# Manual end-to-end checklist

Run this once against a **real Supabase test project** (not production data) after `supabase/schema.sql` and `supabase/first_hr.sql` have been run and `js/config.js` holds the real URL and anon key. The automated suite (`npm test`) already proves the database rules; this list covers what only a real browser and a real Google login can show.

Tick each box. Write the failing step number in your bug report.

## 0. Setup

- [ ] Use a **separate Chrome profile** (or an incognito window) so your daily sessions are not exposed to the page.
- [ ] You have four real Google accounts (Gmail) you can sign in with:
  - `HR` (the email in `first_hr.sql`), `SUP` (supervisor), `EMP` (plain employee), `WFH` (employee to be WFH-eligible)
  - plus one **unregistered** Google account (`STRANGER`) that HR never adds.
- [ ] Local: `node scripts/serve.mjs`, open `http://localhost:5173/`. Live: open the GitHub Pages URL. Run sections 1 to 10 on local first, then repeat sections 1, 2, 4 and 11 on the live URL.
- [ ] DevTools open (F12) on **Console**, **Network** (tick "Preserve log") and **Application** is not needed. Keep the Console visible all through the run.
- [ ] In Supabase, add redirect URLs `http://localhost:5173/` and the live URL (Authentication, URL configuration).

## 1. Page load and sign-in (every role)

- [ ] Signed out: page shows a "Sign in with Google" button and no data. No console errors or warnings.
- [ ] Console shows **no CSP violation** (search the console for "Content Security Policy").
- [ ] Network: only requests to your own origin, `cdn.jsdelivr.net` (supabase-js) and `*.supabase.co`. Nothing else.
- [ ] Every URL loaded is relative: on the live site, no request returns 404 (scripts, CSS).
- [ ] Click **Sign in**: Google chooser opens, you return to the same page URL (not a blank or `#access_token` page), and the app shows your name and role.
- [ ] Network after sign-in: one `rpc/link_profile` call returns 200. Reload the page: you stay signed in and `link_profile` runs again with 200.
- [ ] **Sign out** returns to the signed-out screen. Back button does not reveal data. A reload stays signed out.

## 2. Unregistered and deactivated accounts

- [ ] Sign in with `STRANGER`: you see "Your Google account is not registered. Contact HR." and **no** app sections. Network shows `link_profile` returning an error whose message is `not_registered` (400). You are offered Sign out.
- [ ] HR deactivates `EMP` (section 6). Sign in as `EMP`: you see "Your account is deactivated. Contact HR." and nothing else.
- [ ] HR reactivates `EMP`: next sign-in works and history is intact.

## 3. Employee (`EMP`)

Sections shown: **My attendance** only.

- [ ] No Mark, Reports, People, Status codes or Audit entries in the menu. Check the DOM too: they are absent or hidden, not merely styled away. In the **Elements** panel search for "Audit" and "Mark attendance".
- [ ] My attendance: month picker works (previous and next month). Rows show only your own dates, with status, note and totals (present total counts HL as 0.5).
- [ ] Month comp-off figures and the **all-time comp-off balance** are shown. Balance equals Sundays worked minus comp-offs taken (HR to confirm with section 4 data).
- [ ] **CSV** download opens in Excel with the names and accents correct (UTF-8 BOM) and contains only your rows.
- [ ] **PDF** (print dialog, Save as PDF) shows only the My attendance section, no menu, buttons or other sections.
- [ ] Export buttons are disabled for about 10 seconds after a click.

### Check-in card, My attendance times (every role)

- [ ] Dashboard "Check-in today": **Check in** with location allowed. The card says "Checked in at HH:MM", and "Inside <zone>" when a zone matches. The Dashboard's "Present today" shows the new mark without pressing Refresh.
- [ ] **Double tap** Check in quickly: only a check-in happens (lunch is NOT started). Double tap **End lunch**: no check-out happens. The buttons are inert for about 1.5 seconds after each action, then work.
- [ ] **Check out**: the status line says "Checked out at HH:MM. Worked X h YY min." and keyboard focus moves to the "Check-in today" heading (not lost).
- [ ] Block location (browser site settings) and press Check in: the server decides. Outside a zone you get "You are not at a place where check-in is allowed"; with an unclear fix you get the "turn on precise location" message and a hint. No pop-up appears for location problems after check-in, only a small note.
- [ ] Leave the page open and move outside the zone (or use a location spoof extension in your test project): within about 2 minutes the card says "You left the zone at HH:MM and were checked out." and My attendance shows "Auto" beside the Out time and no overtime.
- [ ] Check in on a second device or tab, then return to the first one: the card catches up without pressing Refresh. Press a button that the server refuses (for example Check in twice): the error stays on screen and the card shows the real state.
- [ ] My attendance: columns In, Lunch out, Lunch in, Out, Hours. Under Hours, notes read exactly as on the card: "Short by …", "Overtime …", "No lunch taken", "Lunch … over", "Auto check-out, no overtime", "Missed check-out". A check-in at 09:15 shows no "(late)"; 09:16 does.
- [ ] Download Excel and CSV from My attendance: the file has **Hours worked** and **Late days** columns.
- [ ] Tamper check (your own test project only): in the **Network** tab right click the `get_attendance` request, choose Copy as fetch, paste it in the Console and change `p_employee` to another person's id (ask HR for one). Expect `forbidden` (400 with message `forbidden`), never data.
- [ ] Same copy as fetch, but call `rpc/save_day`: expect `forbidden`. Call `/rest/v1/attendance` directly: expect a permission error (401/403), never rows.

## 4. Supervisor (`SUP`)

Sections shown: **My attendance** and **Mark attendance**. Not Reports, People, Status codes or Audit.

- [ ] HR first assigns `EMP`, `WFH` (and one more person) to `SUP` as supervisor (section 6). `SUP` reloads.
- [ ] Mark attendance lists **only** SUP's team, not SUP, not HR, not other people. No department filter needed.
- [ ] The status choices **do not include WFH** for anyone (even the WFH-eligible person).
- [ ] Pick today, mark a few people, **Save**: success message is announced; reload and the same values appear. Network shows one `rpc/save_day` 200 whose body only holds **changed** rows.
- [ ] Pick a **Sunday**: blank rows are prefilled HOL. **Mark all P** fills blanks only and keeps existing values.
- [ ] Mark one person P on a Sunday (worked). That person's comp-off balance goes up by 1 (check as that person or in HR reports).
- [ ] A supervisor cannot clear a day: there is no delete or "blank" save that removes an existing mark.
- [ ] Try a note over 500 characters: you get a clear error and nothing is saved.
- [ ] Try the same Copy as fetch trick with `save_day` for someone outside the team: `forbidden`. With status `WFH`: `forbidden`. With your own id: `forbidden`.
- [ ] My attendance for SUP works like section 3 and shows SUP's own rows (marked by HR).
- [ ] **Zones** (under More on a phone): add a zone with "Use my current location" (a fix worse than 150 m is refused with a reason), radius 100 to 2000 m. A supervisor sees the "everyone" zones read-only and edits only their own. Deactivate a zone: check-in there is refused.
- [ ] Double click **Save** quickly: no duplicate rows, no error (the save is safe to repeat).

## 5. HR: marking attendance

Sections shown: all six.

- [ ] Mark attendance lists **all active** people. Department filter and search work and keep unsaved edits when changed (or warn clearly).
- [ ] Save a full day for everyone (about 120 rows). Success; reload shows the same values.
- [ ] WFH is offered only for the WFH-eligible person; for others the DB error shows "WFH is not allowed for this employee." if forced.
- [ ] HR can clear a mark (blank and save): the row disappears, and the audit shows a `delete`.
- [ ] Change one person's mark from A to P: audit shows `update` with old A and new P and your name.
- [ ] Past and future dates: pick a date more than 12 months away: error "Invalid input.", nothing saved.

## 6. HR: people, roles, team

- [ ] Add a person: email, name, code, department, WFH flag. They appear in the list. Adding a duplicate email or code shows "Email or employee code already exists."
- [ ] Invalid email, empty name, name over 100 characters, code over 20 characters: "Invalid input." and no row added.
- [ ] Edit a name and department: saved. Change a person's email: they must sign in again with the new email (the old Google account loses access).
- [ ] Set a person's role to supervisor and assign people to them. Assign **a non-supervisor as supervisor**: the UI should not allow it (or shows "Invalid input.").
- [ ] Make a second HR. As the second HR sign in and confirm HR sections work.
- [ ] **Last HR guard**: with only one active HR, try to deactivate that HR and to change their role. Both show "At least one HR must stay active." and nothing changes.
- [ ] Deactivate a person: they vanish from Mark attendance, history stays in Reports and Audit.
- [ ] People CSV downloads and opens correctly. Cells that start with `=`, `+`, `-` or `@` (add a person named `=1+1`) show as text with a leading apostrophe, not as a formula.

## 7. HR: status codes

- [ ] The 11 seeded codes are listed (P, A, WFH, OD, PERM, HL, CL, SL, LOP, CO, HOL).
- [ ] Add a code (letters only, up to 6, e.g. `TR`), present value 0, 0.5 or 1. Lower case, digits and 7 letters are refused.
- [ ] Deactivate a code: it disappears from the marking choices; old rows with it still show.
- [ ] Change HL present value and confirm month totals change accordingly.

## 8. HR: reports

- [ ] Pick a month and **all** employees: per-employee counts per status, present total and comp-off balance. Spot check two people by hand against the Mark attendance data.
- [ ] Filter by department and by one employee: figures change accordingly.
- [ ] Comp-off figures: 1 Sunday worked (P or OD) = +1, each CO = -1, Sunday HOL earns nothing, a negative balance is shown with its minus sign.
- [ ] CSV matches the screen (row count and totals). A negative balance appears as `'-2` text in Excel (known, this is the formula guard).
- [ ] PDF (print) shows only the report with all rows, readable, no menu or buttons.
- [ ] Choose a range longer than 12 months if the UI allows it: "Pick a range of 12 months or less."

## 9. HR: audit log

- [ ] Everything done above appears, newest first: attendance insert, update and delete, link (first sign-in), profile change, active change, role change, team change, code change. Each row has time, who, action, person, date, old and new value.
- [ ] Filter by date range and by employee. Pagination or "load more" shows every row once.
- [ ] CSV export matches the screen.
- [ ] Values are shown as plain text: add a person named `<img src=x onerror=alert(1)>`, save, view People, Reports and Audit. **No alert appears** and the name shows literally. Repeat with a note on an attendance row.
- [ ] As SUP or EMP the audit section is not visible and a Copy as fetch of `rpc/get_audit` returns `forbidden`.

## 10. Limits

- [ ] Rate limit: as HR, press Save on the Mark attendance screen more than 30 times within a minute (hold Enter on the Save button, or use Copy as fetch in a loop). From the 31st the UI shows "Too many requests. Wait a minute and try again." After a minute it works again.
- [ ] More than 500 rows in one save (only possible by tampering): "Too many rows in one save."
- [ ] Reading 120 people for a month returns every row (count rows on screen against the Network response length).

## 11. Browser and device checks

Do these on the live URL.

- [ ] **Phone** (or DevTools device mode, 375 px wide): Mark attendance is usable with one thumb. No horizontal scroll of the page. Buttons are at least 44 px tall. Status picker is easy to use.
- [ ] **Keyboard only**: Tab reaches every control in a sensible order, focus is always visible, Enter and Space work, no keyboard trap. Escape closes dialogs if any.
- [ ] **Screen reader or accessibility tree** (DevTools, Accessibility): every input has a name, tables have headers, the save and error messages are announced (live region), headings go h1, h2, h3 without skipping.
- [ ] **Contrast**: text meets 4.5:1 (Lighthouse accessibility audit scores 90 or more).
- [ ] **Lighthouse** (mobile): performance 90 or more, no console errors listed.
- [ ] **Timezone**: set the computer clock zone to something far from India (for example Pacific/Pago_Pago). "Today" is always the India date: Mark attendance, My attendance and the check-in card all show the India date, and a Sunday in India is shown as a Sunday. Check-in times show in India time. Repeat with your normal zone.
- [ ] **Slow or offline**: DevTools Network throttling "Slow 3G" while saving: the button shows progress, a failed save shows an error and does not look saved. Go offline and save: clear error, nothing marked as saved.
- [ ] **Expired session**: in two tabs, sign out in one, click Save in the other: you are sent to sign-in with a message, not a silent failure.

- [ ] **Today card** (dashboard, as SUP or HR): it lists who has not checked in today (India date). Check someone in on another device and reload: they leave the list.
- [ ] **Fix my times** (My attendance, as EMP): pick a day in the last 31 days, a time and a reason (the field stops at 300 characters). Send: "Request sent." and the request shows as Waiting. Send the same day and time again: "You already asked to fix this time on this day. Wait for the decision." A reason with a line break or hidden character is refused with the plain-text message. The Fix button on a day fills the day.
- [ ] **Requests** (as SUP, then HR): the Waiting list shows the request with Approve and Reject. Approve a forgotten check-in: it leaves the list, the message names the person, and the Dashboard numbers refresh. Press Approve twice quickly: it decides once. Change the filter twice quickly (Waiting, Approved, Rejected): the list always matches the filter shown. As SUP, a request older than 7 days shows "HR decides this one" and has no buttons.
- [ ] **HR report, Hours worked and Late days**: in Reports and in the Excel file both columns are there. Hours worked is the sum of check-in to check-out less lunch (8 h = 8). Late days counts only check-ins at 09:16 or later on working days: a late check-in on a Sunday, or on a day marked HL or PERM, is not counted. Confirm this rule with HR.
- [ ] **Permissions-Policy header**: in DevTools, Network, the page response has `Permissions-Policy: geolocation=(self)`. The check-in card can still ask for the location on the live site.

## 12. Deploy and keep-alive

- [ ] GitHub Actions: the `CI + deploy` run is green on `main` and the live site matches the latest commit.
- [ ] `Keep-alive` workflow run manually: green, and its log says ping returned 200.
- [ ] The repo contains no service-role key, no database password and no employee data (search the repo for `service_role`, `postgres://`).
- [ ] `js/config.js` holds only the project URL and the anon (publishable) key.

## Result

| Date | Tester | Build or commit | Sections passed | Failures (step, what you saw) |
|---|---|---|---|---|
| | | | | |
