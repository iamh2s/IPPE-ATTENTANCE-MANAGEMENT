// Spec Q2: my_zones() shows anyone signed in the zones where their check-in counts (exactly private.zones_for, which
// check_in uses), by name, with no id, creator or scope; and whether an approved OD today skips the zone check.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, HQ, addDays } from './harness.js';

const D = '2026-12-16';  // a Wednesday; every call below runs on a pinned clock
const at = (w, fn, day = D, hms = '10:00:00') => w.db.withClock(new Date(`${day}T${hms}+05:30`).toISOString(), fn);
const mine = (w, who, day) => at(w, () => w.db.rpc(who, 'my_zones'), day);
const names = (r) => r.zones.map((z) => z.name);

// Names sort apart from creation order. Old yard is switched off, Gone yard deleted (left active, so deleted_at alone
// must keep it out), Beta site is Sam's switched-off team zone.
async function zones(w) {
  await w.db.addZone({ by: w.hr, name: 'Zeta office', ...HQ });
  await w.db.addZone({ by: w.sup, name: 'Alpha site', scope: 'team', lat: 13.2, lng: 80.2, radius_m: 300 });
  await w.db.addZone({ by: w.sup2, name: 'Mid site', scope: 'team', lat: 13.3, lng: 80.1 });
  await w.db.addZone({ by: w.hr, name: 'Old yard', lat: 13.1, lng: 80.3, active: false });
  await w.db.addZone({ by: w.sup, name: 'Beta site', scope: 'team', lat: 13.4, lng: 80.4, active: false });
  const gone = await w.db.addZone({ by: w.hr, name: 'Gone yard', lat: 13.5, lng: 80.5 });
  await w.db.sql('update public.zones set deleted_at = now(), deleted_by = $1 where id = $2', [w.hr.id, gone.id]);
}

describe('Q2: my_zones', { skip: SKIP }, () => {
  test('each role gets exactly its zones_for list, by name, only name, lat, lng and radius_m; never deleted, off or another team\'s', async (t) => {
    const w = await world(t);
    await zones(w);
    const expected = {
      hr: ['Zeta office'], hr2: ['Zeta office'], free: ['Zeta office'],
      sup: ['Zeta office'], sup2: ['Zeta office'],  // a supervisor's own team zones never apply to them
      e1: ['Alpha site', 'Zeta office'], e2: ['Alpha site', 'Zeta office'], wfh: ['Alpha site', 'Zeta office'],
      e4: ['Mid site', 'Zeta office'],
    };
    for (const [k, list] of Object.entries(expected)) {
      const r = await mine(w, w[k]);
      assert.deepEqual(Object.keys(r).sort(), ['on_od_today', 'zones'], k);
      const want = await w.db.sql('select name, lat, lng, radius_m from private.zones_for($1) order by name', [w[k].id]);
      assert.deepEqual(r.zones, want, `${k}: exactly what check_in uses`);
      assert.deepEqual(names(r), list, k);
      for (const z of r.zones) assert.deepEqual(Object.keys(z).sort(), ['lat', 'lng', 'name', 'radius_m'], `${k}: no id, creator or scope`);
    }
    assert.deepEqual((await mine(w, w.e1)).zones[0], { name: 'Alpha site', lat: 13.2, lng: 80.2, radius_m: 300 });
  });

  test('no zone at all gives an empty list, not null', async (t) => {
    const w = await world(t);
    assert.deepEqual(await mine(w, w.e1), { zones: [], on_od_today: false });
  });

  test('a team zone stops showing once its supervisor is made inactive, and shows again once active', async (t) => {
    const w = await world(t);
    await zones(w);
    await at(w, () => w.db.rpc(w.hr, 'set_active', { p_profile: w.sup.id, p_active: false }));
    assert.deepEqual(names(await mine(w, w.e1)), ['Zeta office']);
    assert.deepEqual(names(await mine(w, w.e4)), ['Mid site', 'Zeta office'], 'another team keeps its zone');
    await at(w, () => w.db.rpc(w.hr, 'set_active', { p_profile: w.sup.id, p_active: true }));
    assert.deepEqual(names(await mine(w, w.e1)), ['Alpha site', 'Zeta office']);
  });

  test('on_od_today is private.on_od for the India day: an approved OD today only', async (t) => {
    const w = await world(t);
    const od = (who, day, status) => w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at)
      values ($1, $2, 'Site B', 'Client visit', $3, $1, case when $3 = 'pending' then null else $4::uuid end, case when $3 = 'pending' then null else now() end)`,
      [who.id, day, status, w.hr.id]);
    await od(w.e1, D, 'approved');
    await od(w.e2, D, 'pending');
    await od(w.wfh, D, 'rejected');
    await od(w.e4, addDays(D, -1), 'approved');
    await od(w.sup, addDays(D, 1), 'approved');
    for (const k of ['e1', 'e2', 'wfh', 'e4', 'sup', 'hr']) {
      const [{ v }] = await at(w, () => w.db.sql('select private.on_od($1, private.today()) as v', [w[k].id]));
      assert.equal((await mine(w, w[k])).on_od_today, v, k);
    }
    assert.equal((await mine(w, w.e1)).on_od_today, true);
    assert.equal((await mine(w, w.e2)).on_od_today, false, 'pending');
    assert.equal((await mine(w, w.e4)).on_od_today, false, 'yesterday\'s');
    assert.equal((await mine(w, w.sup)).on_od_today, false, 'tomorrow\'s');
    assert.equal((await mine(w, w.sup, addDays(D, 1))).on_od_today, true, 'tomorrow it is today\'s');
    assert.equal((await mine(w, w.e1, D, '23:59:59')).on_od_today, true, '23:59 India is still the 16th');
    assert.equal((await mine(w, w.e1, addDays(D, 1), '00:00:00')).on_od_today, false, '00:00 India is the 17th (still the 16th in UTC)');
  });

  test('anon is refused; so are a Google user with no profile and an inactive person', async (t) => {
    const w = await world(t);
    await zones(w);
    await denied(at(w, () => w.db.rpc('anon', 'my_zones')));
    await rejectsWith(mine(w, w.stranger), 'not_registered');
    await rejectsWith(mine(w, w.off), 'inactive');
    const [g] = await w.db.sql(`select has_function_privilege('anon', 'public.my_zones()', 'execute') as anon,
                                       has_function_privilege('authenticated', 'public.my_zones()', 'execute') as auth`);
    assert.deepEqual(g, { anon: false, auth: true });
  });

  test('it spends the read budget: 60 a minute with the other reads, then rate_limited', async (t) => {
    const w = await world(t);
    const [{ n }] = await w.db.sql('select private.read_limit() as n');
    for (let i = 0; i < n; i++) await mine(w, w.e1);
    await rejectsWith(mine(w, w.e1), 'rate_limited');
    await rejectsWith(at(w, () => w.db.rpc(w.e1, 'get_holidays', { p_from: D, p_to: D })), 'rate_limited');  // one budget
    assert.ok((await mine(w, w.e2)).zones, 'another person is not held back');
    await w.db.ageRateLog('2 minutes');
    assert.ok((await mine(w, w.e1)).zones, 'a minute later it works again');
  });
});
