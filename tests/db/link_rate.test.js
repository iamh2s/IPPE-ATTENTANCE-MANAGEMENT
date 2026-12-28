// link_profile's own rate limit: 10 calls per user per minute, class 'link' (docs/CONTRACT.md section 9).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, row } from './harness.js';

const LINK_LIMIT = 10;
const READ_LIMIT = 60;
const WRITE_LIMIT = 30;
const link = (w, who) => w.db.rpc(who, 'link_profile');

describe('link_profile: 10 calls per user per minute, its own class', { skip: SKIP }, () => {
  test('the first call links, 9 more succeed, the 11th is rate_limited and writes nothing', async (t) => {
    const w = await world(t);
    const una = await w.db.addUser({ email: 'una.unlinked@example.com' });
    for (let i = 0; i < LINK_LIMIT; i++) assert.equal((await link(w, una)).id, w.unlinked.id);
    await rejectsWith(link(w, una), 'rate_limited');
    assert.equal((await w.db.auditFor(w.unlinked, 'link')).length, 1);
  });

  test('the limit is checked before the profile is read: an over-limit caller learns nothing, not even inactive', async (t) => {
    const w = await world(t);
    for (let i = 0; i < LINK_LIMIT; i++) await link(w, w.e1);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.e1.id]);
    await rejectsWith(link(w, w.e1), 'rate_limited');
  });

  test('another user is not affected', async (t) => {
    const w = await world(t);
    for (let i = 0; i < LINK_LIMIT; i++) await link(w, w.e1);
    await rejectsWith(link(w, w.e1), 'rate_limited');
    assert.equal((await link(w, w.e2)).id, w.e2.id);
  });

  test('after a minute the counter starts again', async (t) => {
    const w = await world(t);
    for (let i = 0; i < LINK_LIMIT; i++) await link(w, w.e1);
    await rejectsWith(link(w, w.e1), 'rate_limited');
    await w.db.ageRateLog('61 seconds');
    assert.equal((await link(w, w.e1)).id, w.e1.id);
  });

  test('link calls use none of the read or write budget', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    for (let i = 0; i < LINK_LIMIT; i++) await link(w, w.sup);
    for (let i = 0; i < READ_LIMIT; i++) await w.db.rpc(w.sup, 'get_comp_off', {});
    await rejectsWith(w.db.rpc(w.sup, 'get_comp_off', {}), 'rate_limited');
    for (let i = 0; i < WRITE_LIMIT; i++) await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, i % 2 ? 'A' : 'P')] });
    await rejectsWith(w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] }), 'rate_limited');
  });

  test('a full read and write budget does not block signing in', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    for (let i = 0; i < READ_LIMIT; i++) await w.db.rpc(w.sup, 'get_comp_off', {});
    for (let i = 0; i < WRITE_LIMIT; i++) await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, i % 2 ? 'A' : 'P')] });
    await rejectsWith(w.db.rpc(w.sup, 'get_comp_off', {}), 'rate_limited');
    for (let i = 0; i < LINK_LIMIT; i++) assert.equal((await link(w, w.sup)).id, w.sup.id);
    await rejectsWith(link(w, w.sup), 'rate_limited');
  });

  // shortcut: a failed call's rate-log row rolls back with its error (each RPC call is one transaction),
  // so not_registered and inactive calls are not counted. Counting them needs an autonomous transaction (dblink or
  // pg_background), which we do not use. Probing is still bounded: the email comes from the caller's own verified
  // Google identity, so each Google account can only ever learn about itself.
  test('not_registered calls are not counted, and probe nothing but the caller\'s own address', async (t) => {
    const w = await world(t);
    for (let i = 0; i < LINK_LIMIT + 5; i++) await rejectsWith(link(w, w.stranger), 'not_registered');
    const [{ n }] = await w.db.sql(`select count(*)::int as n from private.rate_log where user_id = $1`, [w.stranger.sub]);
    assert.equal(n, 0);
  });
});
