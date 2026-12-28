// Spec O browser check (tester, 2026-12-28): a gap found on the zone-delete screen. { todo: 'bug' } keeps the suite green until it is fixed; remove the mark with the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const zones = readFileSync(new URL('../js/zones.js', import.meta.url), 'utf8');

// Steps: sign in as a supervisor, Zones, Delete an own team zone, "Email me a code" then "Email me a new code" five more times.
// The 6th ask in an hour is refused with rate_limited (O13: 5 codes an hour). The screen says "Too many requests. Wait a minute and
// try again." (the shared write-budget text), so the person waits a minute and is refused again; the cap lasts up to an hour.
// docs/CONTRACT.md suggests "You've asked for 5 codes in the last hour. Try again later." for exactly this call.
test('ZO-01 a refused code request says the cap is hourly, not "wait a minute"', { todo: 'bug' }, () => {
  assert.match(zones, /hour/i, 'js/zones.js has a message for the 5-codes-an-hour cap');
});
