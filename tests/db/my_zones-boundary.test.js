// Spec Q2, the India day boundary of my_zones().od (null without an approved OD today; Spec R2 replaced on_od_today). tests/db/my_zones.test.js tries 23:59:59 and 00:00:00, but its mine() helper
// drops the time argument, so both calls run at 10:00 and a UTC-date bug (current_date instead of private.today()) passes it. Here the clock is set for real.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, SKIP, addDays } from './harness.js';

const D = '2026-12-16'; // a Wednesday; India is UTC+5:30, so 00:00-05:29 India on a date is still the day before in UTC
const at = (w, iso, who) => w.db.withClock(new Date(iso).toISOString(), () => w.db.rpc(who, 'my_zones'));

describe('Q2: my_zones od at the India day boundary', { skip: SKIP }, () => {
  test('an approved OD on the 16th counts from 00:00:00 to 23:59:59 India time on the 16th, and not a second before or after', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at)
      values ($1, $2, 'Site B', 'Client visit', 'approved', $1, $3, now())`, [w.e1.id, D, w.hr.id]);
    const od = async (iso) => (await at(w, iso, w.e1)).od !== null;
    assert.equal(await od(`${addDays(D, -1)}T23:59:59+05:30`), false, 'the 15th, one second before');
    assert.equal(await od(`${D}T00:00:00+05:30`), true, 'midnight India starts the 16th (it is still the 15th in UTC)');
    assert.equal(await od(`${D}T10:00:00+05:30`), true);
    assert.equal(await od(`${D}T23:59:59+05:30`), true, '23:59:59 India is still the 16th');
    assert.equal(await od(`${addDays(D, 1)}T00:00:00+05:30`), false, 'midnight India starts the 17th (it is still the 16th in UTC)');
    assert.deepEqual((await at(w, `${D}T10:00:00+05:30`, w.e1)).od, { from: null, to: null }, 'a request made before spec R (no times) is the whole day');
  });

  test('a timed OD gives its window as HH:MM, only to its own person, on its own day, and only while approved', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, from_min, to_min, place, reason, status, requested_by, decided_by, decided_at)
      values ($1, $2, 600, 960, 'Site B', 'Client visit', 'approved', $1, $3, now())`, [w.e1.id, D, w.hr.id]);
    assert.deepEqual((await at(w, `${D}T10:00:00+05:30`, w.e1)).od, { from: '10:00', to: '16:00' });
    assert.equal((await at(w, `${D}T10:00:00+05:30`, w.e2)).od, null, 'another person has none');
    assert.equal((await at(w, `${addDays(D, 1)}T10:00:00+05:30`, w.e1)).od, null, 'the next day has none');
    await w.db.sql(`update public.od_requests set status = 'rejected' where employee_id = $1`, [w.e1.id]);
    assert.equal((await at(w, `${D}T10:00:00+05:30`, w.e1)).od, null, 'a request that is not approved gives none');
  });
});
