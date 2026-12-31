// Spec R1: zones for chosen people. zones.kind ('hr' or 'team', fixed at creation), scope 'people' with public.zone_people,
// upsert_zone's scope and people, get_zones' kind and people, and private.zones_for (what check_in, ping_location and my_zones use).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, HQ, north } from './harness.js';

const AT = '2026-12-16T04:30:00Z';  // a Wednesday, 10:00 in India
const up = (w, who, p) => w.db.rpc(who, 'upsert_zone', { p });
const get = (w, who) => w.db.rpc(who, 'get_zones');
const zonesOf = async (w, who) => (await w.db.sql('select name from private.zones_for($1) order by name', [who.id])).map((r) => r.name);
const checkIn = (w, who, pos) => w.db.withClock(AT, () => w.db.rpc(who, 'check_in', { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: 20 }));
const listed = async (w, zone) => (await w.db.sql('select person_id from public.zone_people where zone_id = $1 order by person_id', [zone.id])).map((r) => r.person_id);
const ids = (...people) => people.map((p) => p.id);
const SITE = north(HQ, 5000);  // 5 km from the office: only the chosen zone covers it

describe('R1: zones for chosen people', { skip: SKIP }, () => {
  test('HR\'s chosen zone counts only for its people, an employee, a supervisor or HR; others get out_of_zone there', async (t) => {
    const w = await world(t);
    await up(w, w.hr, { name: 'Head office', ...HQ });  // so everyone has a zone, and the site is outside it
    const z = await up(w, w.hr, { name: 'Site', ...SITE, scope: 'people', people: ids(w.e1, w.sup, w.hr2) });
    assert.deepEqual([z.kind, z.scope, [...z.people].sort()], ['hr', 'people', ids(w.e1, w.sup, w.hr2).sort()]);
    for (const who of [w.e1, w.sup, w.hr2]) assert.deepEqual(await zonesOf(w, who), ['Head office', 'Site']);
    for (const who of [w.e2, w.e4, w.hr]) assert.deepEqual(await zonesOf(w, who), ['Head office']);
    assert.equal((await checkIn(w, w.e1, SITE)).zone_name, 'Site');
    await rejectsWith(checkIn(w, w.e2, SITE), 'out_of_zone');
  });

  test('the defaults stay: HR makes an everyone zone of kind hr, a supervisor a whole-team zone of kind team', async (t) => {
    const w = await world(t);
    const a = await up(w, w.hr, { name: 'A', ...HQ });
    const b = await up(w, w.sup, { name: 'B', ...HQ });
    assert.deepEqual([a.kind, a.scope, 'people' in a], ['hr', 'everyone', false]);
    assert.deepEqual([b.kind, b.scope, 'people' in b], ['team', 'team', false]);
    const c = await up(w, w.hr, { name: 'C', ...HQ, scope: 'everyone' });
    assert.equal(c.scope, 'everyone');
  });

  test('a supervisor chooses from their own team only, and the zone counts for those people while they stay on the team and the supervisor is active', async (t) => {
    const w = await world(t);
    await up(w, w.hr, { name: 'Head office', ...HQ });
    const z = await up(w, w.sup, { name: 'Yard', ...SITE, scope: 'people', people: ids(w.e1) });
    assert.deepEqual([z.kind, z.scope, z.people, z.can_edit], ['team', 'people', ids(w.e1), true]);
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office', 'Yard']);
    assert.deepEqual(await zonesOf(w, w.e2), ['Head office'], 'a team member not chosen');
    assert.deepEqual(await zonesOf(w, w.sup), ['Head office'], 'never the supervisor themself');
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.sup.id, p_active: false });
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office'], 'the supervisor is inactive');
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.sup.id, p_active: true });
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office', 'Yard']);
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup2.id });
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office'], 'moved to another team');
    await rejectsWith(checkIn(w, w.e1, SITE), 'out_of_zone');
  });

  test('a supervisor is forbidden to choose outside the team, to make an everyone zone, or to change a zone\'s kind; HR may not change a kind either', async (t) => {
    const w = await world(t);
    await rejectsWith(up(w, w.sup, { name: 'X', ...SITE, scope: 'people', people: ids(w.e1, w.e4) }), 'forbidden');  // e4 is sup2's
    await rejectsWith(up(w, w.sup, { name: 'X', ...SITE, scope: 'people', people: ids(w.sup) }), 'forbidden');
    await rejectsWith(up(w, w.sup, { name: 'X', ...SITE, scope: 'people', people: ids(w.free) }), 'forbidden');
    await rejectsWith(up(w, w.sup, { name: 'X', ...SITE, scope: 'everyone' }), 'forbidden');
    const mine = await up(w, w.sup, { name: 'Mine', ...SITE, scope: 'people', people: ids(w.e1) });
    await rejectsWith(up(w, w.sup, { id: mine.id, scope: 'everyone' }), 'forbidden');
    await rejectsWith(up(w, w.sup, { id: mine.id, people: ids(w.e4) }), 'forbidden');
    const hrs = await up(w, w.hr, { name: 'HQ', ...HQ });
    await rejectsWith(up(w, w.hr, { id: hrs.id, scope: 'team' }), 'forbidden');
    await rejectsWith(up(w, w.hr, { id: mine.id, scope: 'everyone' }), 'forbidden');
    await rejectsWith(up(w, w.hr, { name: 'Y', ...HQ, scope: 'team' }), 'forbidden');
    for (const scope of ['all', 'Everyone', null]) await rejectsWith(up(w, w.hr, { name: 'Y', ...HQ, scope }), 'forbidden', 'any other scope would change the kind');
    await rejectsWith(up(w, w.sup, { id: mine.id, scope: null }), 'forbidden');
    assert.deepEqual(await listed(w, mine), ids(w.e1));
    assert.equal((await w.db.sql('select count(*)::int as n from public.zones'))[0].n, 2);
  });

  test('HR edits a supervisor\'s zone within its kind, choosing only from that supervisor\'s team', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Yard', ...SITE });
    const r = await up(w, w.hr, { id: z.id, scope: 'people', people: ids(w.e2, w.wfh) });
    assert.deepEqual([r.kind, r.scope, r.created_by], ['team', 'people', w.sup.id]);
    assert.deepEqual(await listed(w, z), ids(w.e2, w.wfh).sort());
    await rejectsWith(up(w, w.hr, { id: z.id, people: ids(w.e2, w.e4) }), 'forbidden');
    await rejectsWith(up(w, w.hr, { id: z.id, people: ids(w.hr2) }), 'forbidden');
    assert.deepEqual(await listed(w, z), ids(w.e2, w.wfh).sort(), 'unchanged');
    assert.equal((await up(w, w.hr, { id: z.id, scope: 'team' })).scope, 'team');
    assert.deepEqual(await listed(w, z), [], 'back to the whole team: the list goes');
  });

  test('people replaces the list; taking a person off stops the zone for them at once, in zones_for, check_in and my_zones', async (t) => {
    const w = await world(t);
    await up(w, w.hr, { name: 'Head office', ...HQ });
    const z = await up(w, w.hr, { name: 'Site', ...SITE, scope: 'people', people: ids(w.e1, w.e2) });
    const r = await up(w, w.hr, { id: z.id, people: ids(w.e2) });
    assert.deepEqual(r.people, ids(w.e2));
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office']);
    await rejectsWith(checkIn(w, w.e1, SITE), 'out_of_zone');
    assert.deepEqual((await w.db.withClock(AT, () => w.db.rpc(w.e1, 'my_zones'))).zones.map((x) => x.name), ['Head office']);
    assert.equal((await up(w, w.hr, { id: z.id, name: 'Site 2' })).people.length, 1, 'an edit without people keeps the list');
    const all = await up(w, w.hr, { id: z.id, scope: 'everyone' });
    assert.deepEqual([all.scope, 'people' in all], ['everyone', false]);
    assert.deepEqual(await listed(w, z), []);
    assert.deepEqual(await zonesOf(w, w.e1), ['Head office', 'Site 2']);
  });

  test('invalid_input: people with another scope, a people zone without people, empty, repeated, unknown, inactive or malformed ids', async (t) => {
    const w = await world(t);
    const bad = [
      { scope: 'everyone', people: ids(w.e1) },
      { people: ids(w.e1) },  // the default scope is everyone
      { scope: 'people' },
      { scope: 'people', people: [] },
      { scope: 'people', people: ids(w.e1, w.e1) },
      { scope: 'people', people: ['00000000-0000-4000-8000-000000000000'] },
      { scope: 'people', people: ids(w.off) },
      { scope: 'people', people: ['not-a-uuid'] },
      { scope: 'people', people: [null] },
      { scope: 'people', people: [1] },
      { scope: 'people', people: w.e1.id },
    ];
    for (const p of bad) await rejectsWith(up(w, w.hr, { name: 'X', ...SITE, ...p }), 'invalid_input');
    await rejectsWith(up(w, w.sup, { name: 'X', ...SITE, scope: 'team', people: ids(w.e1) }), 'invalid_input');
    const team = await up(w, w.sup, { name: 'T', ...SITE });
    await rejectsWith(up(w, w.sup, { id: team.id, scope: 'people' }), 'invalid_input', 'a switch to people names them');
    assert.equal((await w.db.sql('select count(*)::int as n from public.zones'))[0].n, 1);
    assert.equal((await w.db.sql('select count(*)::int as n from public.zone_people'))[0].n, 0);
  });

  test('get_zones: every zone has its kind; people only on the people zones the caller may edit', async (t) => {
    const w = await world(t);
    await up(w, w.hr, { name: 'A everyone', ...HQ });
    await up(w, w.hr, { name: 'B hr people', ...SITE, scope: 'people', people: ids(w.e1, w.hr2) });
    await up(w, w.sup, { name: 'C sup people', ...SITE, scope: 'people', people: ids(w.e2) });
    await up(w, w.sup2, { name: 'D sup2 team', ...SITE });
    const byName = (list) => Object.fromEntries(list.map((z) => [z.name, z]));
    const hr = byName(await get(w, w.hr));
    assert.deepEqual(Object.values(hr).map((z) => [z.name, z.kind, z.scope, z.people === undefined ? null : [...z.people].sort()]), [
      ['A everyone', 'hr', 'everyone', null], ['B hr people', 'hr', 'people', ids(w.e1, w.hr2).sort()],
      ['C sup people', 'team', 'people', ids(w.e2)], ['D sup2 team', 'team', 'team', null]]);
    const sup = byName(await get(w, w.sup));
    assert.deepEqual(Object.keys(sup), ['A everyone', 'C sup people']);
    assert.deepEqual([sup['C sup people'].people, 'people' in sup['A everyone']], [ids(w.e2), false]);
    assert.deepEqual(Object.keys(byName(await get(w, w.sup2))), ['A everyone', 'D sup2 team']);
  });

  test('a supervisor may still delete their own chosen-people zone; nobody else\'s', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Yard', ...SITE, scope: 'people', people: ids(w.e1) });
    assert.ok((await w.db.rpc(w.sup, 'zone_delete_start', { p_id: z.id })).expires_at);
    await rejectsWith(w.db.rpc(w.sup2, 'zone_delete_start', { p_id: z.id }), 'forbidden');
  });

  test('every change of scope or people is audited', async (t) => {
    const w = await world(t);
    const z = await up(w, w.hr, { name: 'Site', ...SITE });
    await up(w, w.hr, { id: z.id, scope: 'people', people: ids(w.e1) });
    await up(w, w.hr, { id: z.id, people: ids(w.e1) });  // no change: no row
    const rows = await w.db.sql(`select old_value, new_value from public.attendance_audit where action = 'zone_change' order by id`);
    assert.equal(rows.length, 2);
    assert.deepEqual(JSON.parse(rows[1].old_value), { scope: 'everyone', people: null });
    assert.deepEqual(JSON.parse(rows[1].new_value).changed, { scope: 'people', people: ids(w.e1) });
  });

  test('a zone written without a kind takes it from its scope (older writers, tests); kind and scope must agree', async (t) => {
    const w = await world(t);
    const a = await w.db.addZone({ by: w.hr, name: 'A', ...HQ });
    const b = await w.db.addZone({ by: w.sup, name: 'B', ...HQ, scope: 'team' });
    assert.deepEqual([a.kind, b.kind], ['hr', 'team']);
    for (const [scope, kind] of [['team', 'hr'], ['everyone', 'team'], ['people', null], ['all', 'hr']]) {
      await assert.rejects(w.db.sql(`insert into public.zones (name, lat, lng, scope, kind, created_by) values ('x', 1, 1, $1, $2, $3)`, [scope, kind, w.hr.id]), { code: '23514' });
    }
  });

  test('zone_people has one key column (the backup pages by it), a person is on a zone at most once, and export_all carries it', async (t) => {
    const w = await world(t);
    const [k] = await w.db.sql(`select array_agg(a.attname)::text[] as pk from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = 'public.zone_people'::regclass and i.indisprimary`);
    assert.deepEqual(k.pk, ['id']);
    const z = await up(w, w.hr, { name: 'Site', ...SITE, scope: 'people', people: ids(w.e1) });
    await assert.rejects(w.db.sql('insert into public.zone_people (zone_id, person_id) values ($1, $2)', [z.id, w.e1.id]), { code: '23505' });
    const all = await w.db.rpc(w.hr, 'export_all', {});
    assert.deepEqual(all.zone_people.map((r) => [r.zone_id, r.person_id]), [[z.id, w.e1.id]]);
  });

  test('zone_people is reached only through the functions: RLS on, no grant', async (t) => {
    const w = await world(t);
    const [r] = await w.db.sql(`select c.relrowsecurity as rls, has_table_privilege('authenticated', c.oid, 'select') as auth,
                                       has_table_privilege('anon', c.oid, 'select') as anon from pg_class c where c.oid = 'public.zone_people'::regclass`);
    assert.deepEqual(r, { rls: true, auth: false, anon: false });
    await denied(w.db.query(w.hr, 'select * from public.zone_people'));
  });
});
