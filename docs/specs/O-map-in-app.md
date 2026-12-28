# Spec O: a map inside the app, zone delete with an emailed code, supervisors see their team's check-in locations (V1)

Status: approved by the owner on 28 Dec 2026 ("Yes, build it"); the owner added O-F the same day. This is a delta to Spec N (docs/specs/N-maps-and-positions.md), which covered Google Maps links and check-in positions.

The owner asked: "use google map inside the app for location and zone setting", and "add crud operations should be done both hr and supervisors".

The owner chose, on 28 Dec:
- **The free clickable map.** This is OpenStreetMap. Google's clickable map needs a Google Cloud billing account with a card, which the zero-cost rule forbids.
- **Supervisors manage only their own team's zones.**
- **Supervisors see their own team's saved check-in locations.**

## Current behaviour
- **Zones** (schema.sql: `zones`, `zones_for`, `get_zones`, `upsert_zone`):
  - HR makes 'everyone' zones. A supervisor makes 'team' zones, which apply to the people whose supervisor made them.
  - HR can edit any zone. A supervisor can edit only their own team zones.
  - Zones can be switched off but not deleted.
  - Every change is audited as `zone_change`.
  - The Zones screen is open to HR and supervisors.
- **Positions** (Spec N):
  - Only HR sees saved check-in positions (`private.position_json`).
  - HR opens them as Google Maps links.
  - Positions are erased after 90 days.

## New behaviour

### O-A: map library and page rules
- **O1. Leaflet 1.9.4** (BSD-2-Clause) is kept in the repo under `vendor/leaflet-1.9.4/`: `leaflet.js`, `leaflet.css`, `images/` and `LICENSE`.
  - It is fetched once from https://registry.npmjs.org/leaflet/-/leaflet-1.9.4.tgz, and the tarball must match the published integrity `sha512-nxS1ynzJOmOlHp+iL3FyWqK89GtNL8U8rvlMOsQdTTssxZwCXh8N2NB3GDQOL+YR3XnWyZAxwQixURb+FA74PA==`.
  - `script-src` and `style-src` stay as they are, because 'self' covers it.
  - It loads only on the Zones and History screens, and never on the check-in screen.
  - The deploy copies `vendor/`, and browsers cache `/vendor/*` for a year (`immutable`), because the folder name carries the version.
- **O2. Map tiles come from OpenStreetMap.**
  - The CSP `img-src` adds `https://tile.openstreetmap.org` and nothing else.
  - The tile layer sends the origin as Referer (Leaflet `referrerPolicy: 'strict-origin-when-cross-origin'`), as the OSM tile policy asks. The page's own Referrer-Policy stays `no-referrer`.
  - The "© OpenStreetMap contributors" attribution is always visible.
  - No API key, and zero cost.

### O-B: setting a zone on the map (HR and supervisors)
- **O3. The zone form shows a map.**
  - Click to put the zone's centre there, and drag the pin to move it.
  - A circle shows the radius and follows the radius field.
  - Typing the latitude or longitude, pasting from Google Maps (N1) and "Use my location" all move the pin.
  - The fields and the map always agree.
  - The map is an extra: typing the numbers still works for keyboard and screen-reader users.
- **O4. The Zones screen shows a map of the zones the user can see**, as named circles. Each row keeps its "View on Google Maps" link.

### O-C: delete a zone
- **O5. Delete** follows the edit rule: HR can delete any zone, and a supervisor only their own team zones.
  - Delete is soft: a new column, `zones.deleted_at`.
  - A deleted zone never applies (`zones_for`) and is left out of `get_zones`. It can't be edited or switched on again.
  - Old check-ins keep its name, because `checkins.in_zone_id` still points at it (a foreign key, so a hard delete is impossible anyway).
  - It is audited as a `zone_change` that names the deletion.
  - The screen asks first: "Delete zone X? This can't be undone."
- **O6. Everything else is unchanged.** Supervisors create team zones, read the 'everyone' zones and their own, edit their own, and switch them off and on. HR keeps everything.

### O-D: check-in locations for supervisors and on the map
- **O7. Who sees saved positions:**
  - HR sees every saved position.
  - A supervisor sees the positions of the people whose supervisor they are, but not their own and not other teams'.
  - Everyone else sees none.
  - Every RPC that carries positions follows this rule: get_checkins, get_history, the corrections and requests RPCs, and check-in replies.
- **O8. History, for HR and supervisors:**
  - A map shows a pin for each check-in in view that has a saved position, labelled with the name, date, time and ±N m. The zone circles are shown for context.
  - Each row with a position gets "Show on map", which moves to its pin, beside "View on Google Maps".
- **O9. Requests and My attendance show the links to supervisors too**, by the O7 rule.

### O-E: privacy notice and staff
- **O10. docs/privacy-notice.md** must say:
  - supervisors see their own team's check-in positions;
  - maps inside the app load from OpenStreetMap, whose servers receive the area shown and the viewer's IP address;
  - the Google Maps links work as before;
  - HR's and supervisors' email addresses receive the code for deleting a zone (O12), sent from the company's Google account.
- **O11.** HR updates the Privacy page and tells staff before real staff use this (owner's choice).

### O-F: an emailed code before a zone is deleted
The owner added this on 28 Dec: "for deleting make 2 step verification on email for both hr and supervisors".

- **O12. Deleting a zone takes two steps,** for HR and supervisors alike:
  1. Delete asks "Delete zone X? This can't be undone. We'll email a code to h•••@gmail.com." and offers "Email me a code".
  2. The database checks the O5 rule, makes a 6-digit code from a strong random source (never `random()`), keeps only a salted hash, and queues one email to the person's own `profiles.email`. It returns the masked address and the expiry time.
  3. The person types the code. The database checks the O5 rule again and the code, and only then deletes. The audit row says the deletion was confirmed by an emailed code.
- **O13. Code rules:**
  - a code belongs to one person and one zone, and works once;
  - it expires after 10 minutes, and 5 wrong tries end it;
  - asking again replaces the earlier code;
  - each person can ask for at most 5 codes an hour and 10 an India day (T-160: so one person can't use up the app's 80);
  - the whole app sends at most 80 code emails a day (a free Google account may send 100);
  - each refusal has its own plain message.
- **O14. Sending** (zero cost, no new account, no key in the browser):
  - The existing Apps Script in the owner's Google account (`scripts/backup/drive-backup.gs`) sends the emails with MailApp.
  - A trigger every minute calls a new anon RPC, `mail_take(p_key)`, with the BACKUP_KEY the script already holds. The RPC returns the queued emails that haven't expired and deletes them in the same call, so a code's plain text stays in the database for about a minute.
  - Each email is plain text, sent with the name "IPPE Attendance", subject "Your code to delete a zone". The body gives the zone's name and the code, says "It works for 10 minutes", and says "If you didn't ask for this, tell HR straight away". It has no link.
  - The script never logs a code or an address. An idle run makes one request.
  - The every-minute trigger and the nightly backup together stay inside the free daily limit for script triggers (90 minutes a day).
  - **Fast path** (owner, 28 Dec: "make it as fast and secured"). The aim is for a code to arrive within seconds.
    - Right after a code is queued, the database uses pg_net (turned on only where it's available) to POST an empty body to the script's web app URL. The request carries no code, no address and no key.
    - The owner stores that URL with `private.set_mail_url(p_url)`. It is owner-only, and only `https://script.google.com/macros/s/…/exec` is accepted.
    - The script's `doPost` reads no input and runs `sendCodes` once.
    - The every-minute trigger stays as the backup.
    - anon and authenticated can't execute anything in schema `net`.
- **O15. Owner setup at release:**
  - Paste the new script and manifest (the manifest adds the `script.send_mail` scope).
  - Run `setup()` once and allow "Send email as you".
  - For the fast path:
    - Deploy the script as a web app: Execute as Me, access Anyone.
    - Run `select private.set_mail_url('<web app URL>');` in the SQL Editor.
    - Without this, codes still arrive within about 2 minutes.
  - Until this is done, no code arrives. The screen says "No email after 2 minutes? Ask again, or tell HR." Switching a zone off still works without a code.
- **O16. Where codes and addresses never appear:** audit rows, logs, error text, and the Drive backup (the code and mail tables aren't backed up). Expired codes and untaken emails are erased by `night_close`.
- **O17.** Other deletes keep their present rules. Deleting a holiday is HR-only and needs no code.

## Success criteria (tests first)
- **Unit tests:**
  - the pin and the fields stay in sync, and the circle follows the radius;
  - Leaflet loads lazily and never on the check-in screen;
  - the CSP has exactly one new host, in img-src;
  - the delete step asks before it deletes, then takes the code (numeric box, `autocomplete="one-time-code"`), and shows each refusal's message.
- **Database tests (PGlite):**
  - a deleted zone never applies, isn't listed, and can't be edited or switched on;
  - a supervisor can delete only their own team zones, and HR any zone;
  - a deletion writes an audit row;
  - O7: HR sees every position; a supervisor sees only their own team's, never their own or another team's; an employee sees none, in every RPC;
  - O12–O16: no delete without a right code, even for HR; another person's code, another zone's code, a reused code, an expired code (pinned clock) and a 6th try all fail; asking again replaces the code; the hourly and daily caps hold; only a hash is stored; `mail_take` needs the key, returns only unexpired queued emails and deletes them; codes and addresses are never in audit rows, error text or the backup;
  - schema.sql applies twice cleanly.
- **Script tests (sandbox, fake MailApp):**
  - `sendCodes` sends one email per queued row, with the exact subject and body;
  - an empty queue sends nothing;
  - a network failure doesn't lose the next run;
  - codes and addresses are never logged;
  - `setup()` leaves exactly one daily backup trigger and one every-minute code trigger.
- **End to end:** request a code in the database, run `sendCodes` against it, and the code in the fake email deletes the zone.
- **Security tests:**
  - O7 attacks across every RPC;
  - delete-permission attacks;
  - CSP pins;
  - the vendored file matches the registry integrity.
- **Browser:**
  - zone setting by click and drag, at 375 px and on desktop;
  - the History map for HR and for a supervisor;
  - keyboard use;
  - no console errors.

## Boundaries
- **Always:**
  - zero cost, with no key;
  - tests first;
  - schema.sql stays paste-twice safe;
  - the map never replaces typing the numbers.
- **Ask the owner first:**
  - another tile provider;
  - positions for anyone beyond HR and a person's own supervisor.
- **Never:**
  - a code or an email address in a log, an audit row, an error or the backup;
  - a Gmail app password or a paid email service;
  - Google tiles inside Leaflet, which is against Google's terms;
  - a Google API key or billing;
  - positions shown to employees or other teams;
  - a hard delete of a zone check-ins point at.

## Out of scope
- Zone shapes other than circles.
- Live tracking.
- Ping positions, which are never stored.
- Google's official map, which needs a card.
