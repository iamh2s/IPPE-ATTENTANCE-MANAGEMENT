# Spec Q: employees see their zones on the app's own map; Google's map dropped (a delta to Spec O)

Status: approved by the owner on 30 Dec 2026 ("Yes, build it"). Spec P is dropped.

**The owner's words, 30 Dec 2026:**
- "noo need of google map i need the excat location link from google map and i need the emp also see the zone for the hr and supervisor dropped this map are good only"
- Asked how to get the exact spot: "i need excact map on app itself and i need emp also see the map for the zone verification"
- Asked which zones an employee sees: "Only their own zones (Recommended)"

## Objective

1. **Keep Spec O's free map for everyone:** Leaflet with OpenStreetMap tiles. There is no Google map in the app, no Google key and no card. Spec P is dropped. Its commits were never pushed, and they are reverted.
2. **Employees see their zones in the app.** The map shows the zones their check-in uses and where they are now, so they can check that they are inside a zone before they check in.
3. **HR and supervisors place zones exactly, as today** (Spec N and O). They can click or drag on the map, type the numbers, or paste either a full Google Maps link or the numbers copied from Google Maps. The help text now also explains how to copy the numbers on a phone.

## Current behaviour

- **Employees see no zones.** `get_zones()` is for HR and supervisors only. The check-in screen says only "Inside <zone>" or "You are outside the zone", and only after the server decides.
- **`private.zones_for(person)` already lists the zones that apply to a person:**
  - HR's zones for everyone;
  - the team zones made by the person's own supervisor, if those zones are active and not deleted and the supervisor is still active.

  `check_in` and `ping_location` use exactly this list. They skip the zone rule on a day the person is on OD.
- **The paste box refuses short share links** (maps.app.goo.gl), and its help explains only the computer way to copy the numbers.

## New behaviour

**Q1. Revert Spec P.**
- Undo 49d7cb0..e76f476 in one commit: `git revert --no-commit 6a83c01..e76f476`, then the status line below, then a single commit.
- This brings back the Spec O state of Leaflet, vendor/, the OpenStreetMap CSP, the privacy notice line, the deploy copy and their tests.
- docs/specs/P-google-map.md stays, with its status changed to "dropped by the owner on 30 Dec 2026 (see Spec Q)".
- After this commit, the tree equals 6a83c01 except for that status line.

**Q2. Backend: `public.my_zones()`, for any signed-in, active person (employee, supervisor or HR).**
- **It returns** `{"zones": [{"name", "lat", "lng", "radius_m"}], "on_od_today": bool}`.
- **The zones are exactly `private.zones_for(me)`,** so the map shows what check-in uses. The answer carries no ids, no creator, no scope and nothing about other people.
- **Limits and access:**
  - rate-limited by `private.check_rate('read', private.read_limit())`;
  - executable by `authenticated` only;
  - revoked from `public` and `anon`.
- **Tests:**
  - each role gets exactly its `zones_for` list;
  - a deleted zone, an inactive zone and another team's zone are never listed;
  - a team zone stops showing once its supervisor is made inactive;
  - `on_od_today` matches `on_od`;
  - `anon` is refused;
  - the rate limit applies;
  - tests/db/safeupdate.test.js stays green.

**Q3. Frontend: a "Show my zones" button on the check-in screen.**
- **Loading:** the map loads only when the button is pressed. Nothing is fetched from OpenStreetMap before then, which also saves phone data.
- **What it shows:**
  - each zone's circle and name, reusing Spec O's read-only map;
  - the person's position as a dot, read once from the phone's location when the map opens and again with a "Check again" button. This uses the same location permission as check-in.
- **Privacy of the position:** it is drawn only on the person's own screen. The map never saves the position and never sends it to our server.
- **A text line under the map gives the answer in words.** It is also the keyboard and screen-reader path:
  - "You are inside <zone> (±13 m)."
  - "You are about 240 m outside <nearest zone> (±13 m)." The distance is measured to the circle's edge.
  - "Your location is off, so only the zones are shown."
  - "No work zones are set for you yet." This shows when the list is empty.
  - "You are on OD today, so you can check in anywhere." This shows when `on_od_today` is true.

  The line also says that the map is a guide and that check-in decides.
- **Keyboard:** map shapes stay out of the Tab order (Spec O's rule). The button, "Check again" and the text line are the keyboard path.
- **Screen sizes:** it works at a 375 px phone width and on desktop.

**Q4. The paste box's help text covers a phone too.**
- It adds: "On a phone, touch and hold the exact spot in Google Maps until a red pin drops, then copy the numbers shown at the top and paste them here."
- The short-link message says that share links can't be read, and it gives both ways.
- Frontend checks the wording against Google's own help page.
- This is a text change only; the parsing doesn't change.

**Q5. The privacy notice covers the new map.** The OpenStreetMap sentence now also covers the check-in screen's map. When a person opens that map, OpenStreetMap receives their IP address and the map area, which lies around their zones and where they are. Security writes the line. The owner pastes it into Policies → Privacy.

## Success criteria

- **After Q1:** `git diff 6a83c01 HEAD` shows only the status line in docs/specs/P-google-map.md, and the full suite is green.
- **An employee sees exactly their own zones** (`zones_for`) and their own position. The text line gives the right sentence for each case: inside, outside, location off, no zones and OD.
- **No request reaches OpenStreetMap from the check-in screen** before "Show my zones" is pressed. The map saves and sends nothing about the position.
- **Unchanged:**
  - `check_in` and `ping_location`;
  - zone editing and deleting by HR and supervisors;
  - History;
  - Spec O's CSP.
- **Release checks:** the full suite is green at the agents' HEAD, security's review is clear, and the tester's browser check passes at 375 px and on desktop.

## Boundaries

- **Free only:** Leaflet (vendored) and OpenStreetMap tiles, as in Spec O, within OpenStreetMap's tile policy (attribution shown, light use). No Google map, key or card, and no new service.
- **Going live:**
  - `my_zones` goes live only when the owner pastes schema.sql themself;
  - the push happens only with the owner's typed OK.
- **No real zones** until staff are told.

## Out of scope (deferred)

- **Pasting a phone Share link** (maps.app.goo.gl). It needs a small server helper to open the link. Add it only if copying the numbers turns out to be too hard.
- **A satellite view or a place search box** on the map.
- **Following the person live** on the map.

## Who does what

1. **frontend:** Q1, alone and first, telling the others when it lands. Then Q3 and Q4, with tests.
2. **backend:** Q2, after Q1 lands.
3. **security:**
   - Q5;
   - tests for Q2 and Q3: no OpenStreetMap request before the button, and the grants on `my_zones`;
   - then the review.
4. **tester:** the browser check, after frontend's commit.
5. **devops:** after the revert, check the deploy tests and CI-02.
