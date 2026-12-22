# Spec N: Google Maps for work zones and check-in positions (V1)

Status: proposed, 22 Dec 2026. This is a delta to Spec M (check-in v2) and to the zone screen.

The owner asked for two things: "Also show check-ins", and "HR should append and extract the zone areas for the location place".

## Objective
- **Zones from Google Maps.** HR adds or edits a work zone by pasting what Google Maps gives them: the copied coordinates, or a full Google Maps link. The app extracts the latitude and longitude. Each zone gets a "View on Google Maps" link so HR can check where it is.
- **Check-in positions.** The app saves where a person was at check-in, and HR can open that spot on Google Maps.
- **Zero cost.** The app only links to Google Maps. It uses no Maps API, no API key, no Google script and no billing account.

## Current behaviour
- **Zones.** HR types the latitude and longitude, or uses "Use my location" (`js/zones.js`). A zone is a circle with a radius of 100 to 2000 m, and HR can add, edit and switch off zones.
- **Positions.** The app compares a position and never stores it (`schema.sql`: "A person's position is never stored anywhere"). `ping_location` runs every 2 minutes and stores nothing.
- **Privacy notice.** The notice (`policies.privacy`) is empty on the live site.

## New behaviour

### N-A: zones from Google Maps (frontend only)
- **N1.** In the zone form, HR can paste either of these, and the latitude and longitude fill in:
  - the numbers Google Maps copies when you right-click a spot and click them, for example `12.97160, 77.59460`;
  - a full Google Maps link.

  The parser reads link formats in this order:
  1. `!3d<lat>!4d<lng>`: the place's pin. This one is preferred.
  2. `q=`, `query=` or `ll=` followed by `<lat>,<lng>`.
  3. `@<lat>,<lng>,`: the map's centre, used only as a last resort.
- **N2.** Short links (`maps.app.goo.gl`, `goo.gl/maps`) and any other text the app can't read fill in nothing. The message tells HR to right-click the place in Google Maps and copy its numbers instead. The app never opens or fetches a pasted link.
- **N3.** Each zone in the list gets a "View on Google Maps" link:
  - the address is `https://www.google.com/maps/search/?api=1&query=<lat>,<lng>`;
  - it opens in a new tab with `rel="noopener noreferrer"`;
  - the address is built only from finite numbers within range.
- The parse and URL helpers are pure functions in `js/geo.js` and are tested. `zones.js` only wires them up.

### N-B: check-in positions for HR (database and frontend)
- **N4.** The day's first check-in saves the position the phone sent, if it is usable. Usable means all three values are present, the point is on the globe, and the accuracy is within `private.max_accuracy()`.
  - It goes into new nullable columns on `public.checkins`: `in_lat`, `in_lng` and `in_accuracy_m`.
  - Later ON-again switches, check-out and `ping_location` store nothing new.
- **N5.** This applies to every role, and to WFH, OD and permission check-ins too, so a WFH check-in records the person's home. Without a position, check-in works exactly as it does today, and the zones still decide.
- **N6.** Only HR, including the owner, can read saved positions.
  - HR reads them through the RPCs it already uses to see check-in times.
  - For anyone else the fields are absent.
  - No table grants change.
- **N7.** HR sees "View on Google Maps" and "±N m" next to each check-in time that has a saved position, wherever HR already sees check-in times.
- **N8.** Saved positions are erased 90 days after their day.
  - The nightly job does the erasing, and the times stay.
  - Drive backups hold positions for as long as the backup is kept: 30 daily copies, then monthly copies for 12 months. The privacy notice says so.
- **N9.** The Drive backup and restore carry the new columns, with a round-trip test. `export_all` still leaves `checkins` out.

### N-C: privacy notice
- **N10.** `docs/privacy-notice.md` is a plain-English draft for HR to paste into the app's Privacy page before staff start. It covers:
  - what is recorded: check-in and check-out times, the position at check-in, and whether the person was inside a work zone;
  - why it is recorded;
  - who sees it: HR;
  - how long it is kept: 90 days, and up to 12 months in backups;
  - whom to ask.

## Commands
- **Full suite:** `node --test` (about 8 minutes; run it in the background).
- **One file:** `node --test tests/<file>`.
- **Security folder:** `node --test security/`.

## Project structure
| Path | What lives there |
|---|---|
| `js/geo.js` | Pure location rules |
| `js/zones.js` | The zone screen |
| HR's check-in views | Agents confirm which files |
| `supabase/schema.sql` | The schema, pasted by hand and paste-twice safe |
| `docs/CONTRACT.md` | The contract |
| `tests/`, `security/` | Tests |
| `scripts/backup/` | Drive backup and restore |

## Success criteria (tests first)
- **Unit tests:**
  - every N1 format;
  - the N2 rejections;
  - out-of-range numbers;
  - the N3 URL is built only from valid numbers.
- **Database tests (PGlite):**
  - N4 saves a usable position on the first ON only;
  - an unusable or missing position leaves the columns null;
  - N5 covers WFH, OD and permission check-ins;
  - N6: HR sees positions, and a supervisor, an employee and anon never do (security tests too);
  - N8 erases positions after 90 days and not before;
  - `ping_location` still stores nothing;
  - `schema.sql` applies twice cleanly.
- **Backup:** the N9 round trip with positions.
- **Before release:** the full suite and the security folder are green, and the master recomputes the release fingerprint.

## Boundaries
- **Always:**
  - write tests first;
  - keep it zero cost, with links only;
  - validate numbers before building a URL;
  - keep `schema.sql` all-or-nothing and paste-twice safe.
- **Ask the owner first:**
  - a different retention period;
  - supervisors or staff seeing positions;
  - storing check-out or ping positions;
  - a map inside the app.
- **Never:**
  - a Google Maps API key, billing account or script;
  - fetching pasted links;
  - positions shown to anyone but HR;
  - storing ping positions;
  - live changes without the owner's paste.

## Out of scope (deferred)
- **A map inside the app.** It needs Google billing with a card.
- **Drawing zone shapes.** Zones stay circles.
- **Detecting faked GPS.** Google Maps reads the same phone location a fake-location app changes.
- **Check-out positions, and supervisors or staff seeing positions.**
- **Exporting the zone list.** This would only be needed if "extract" meant downloading the zones.

## Open questions (settled by the owner's approval)
- Is 90 days the right retention for saved positions?
- Is HR the only role that may see them?
