// Spec O browser check (tester, 2026-12-28): the zone-delete screen's answer to the code caps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const zones = readFileSync(new URL('../js/zones.js', import.meta.url), 'utf8');

// Steps that found it: sign in as a supervisor, Zones, Delete an own team zone, "Email me a code" then "Email me a new code" five more times.
// The 6th ask in an hour is refused with rate_limited. It used to say "Too many requests. Wait a minute and try again." (the shared
// write-budget text), so the person waited a minute and was refused again. It now names the real caps (frontend 11d9875).
test('ZO-01 a refused code request names the caps (5 an hour, 10 a day), not "wait a minute"', () => {
  const m = /const CODE_CAP = "([^"]+)"/.exec(zones);
  assert.ok(m, 'js/zones.js has a message for the code caps');
  assert.match(m[1], /5 an hour and 10 a day/);
  assert.doesNotMatch(m[1], /wait a minute/i);
  assert.match(zones, /e\?\.code === 'rate_limited' \? CODE_CAP/, 'zone_delete_start\'s rate_limited is answered with it');
});
