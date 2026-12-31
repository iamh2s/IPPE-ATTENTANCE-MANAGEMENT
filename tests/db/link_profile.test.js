// link_profile: first Google login (docs/CONTRACT.md section 6).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP } from './harness.js';

const PROFILE_KEYS = ['active', 'date_of_leaving', 'department', 'doj', 'email', 'emp_code', 'full_name', 'id', 'is_owner', 'phone', 'role', 'supervisor_id', 'web_checkin', 'wfh_eligible', 'worker_type'];
const userId = async (db, id) => (await db.sql(`select user_id from public.profiles where id = $1`, [id]))[0].user_id;

describe('link_profile', { skip: SKIP }, () => {
  test('a Google user whose email matches an unlinked active profile is linked and gets the profile JSON', async (t) => {
    const w = await world(t);
    const g = await w.db.addUser({ email: 'una.unlinked@example.com' });
    const p = await w.db.rpc(g, 'link_profile');
    assert.deepEqual(Object.keys(p).sort(), PROFILE_KEYS);
    assert.equal(p.id, w.unlinked.id);
    assert.equal(p.email, 'una.unlinked@example.com');
    assert.equal(p.role, 'employee');
    assert.equal(await userId(w.db, w.unlinked.id), g.sub);
  });

  test('the email match ignores case', async (t) => {
    const w = await world(t);
    const g = await w.db.addUser({ email: 'Una.UNLINKED@Example.com' });
    assert.equal((await w.db.rpc(g, 'link_profile')).id, w.unlinked.id);
  });

  test('after linking, the person can use the app (a normal RPC no longer says not_registered)', async (t) => {
    const w = await world(t);
    const g = await w.db.addUser({ email: 'una.unlinked@example.com' });
    await w.db.rpc(g, 'link_profile');
    assert.deepEqual(await w.db.rpc(g, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }), []);
  });

  test('calling it again returns the same profile and links nothing new', async (t) => {
    const w = await world(t);
    const first = await w.db.rpc(w.e1, 'link_profile');
    const second = await w.db.rpc(w.e1, 'link_profile');
    assert.deepEqual(second, first);
    assert.equal(first.id, w.e1.id);
    assert.equal((await w.db.auditFor(w.e1, 'link')).length, 0, 'already linked, so no new link event');
  });

  test('linking writes one audit row with action link, naming the email and the Auth user', async (t) => {
    const w = await world(t);
    const g = await w.db.addUser({ email: 'una.unlinked@example.com' });
    await w.db.rpc(g, 'link_profile');
    await w.db.rpc(g, 'link_profile');
    const rows = await w.db.auditFor(w.unlinked, 'link');
    assert.equal(rows.length, 1);
    const text = `${rows[0].old_value ?? ''} ${rows[0].new_value ?? ''}`;
    assert.ok(text.includes('una.unlinked@example.com'), 'the audit row names the email: ' + text);
    assert.ok(text.includes(g.sub), 'the audit row names the Auth user id: ' + text);
  });

  test('a user who signed in with anything but Google is refused and nothing is linked', async (t) => {
    const w = await world(t);
    const g = await w.db.addUser({ email: 'una.unlinked@example.com', provider: 'email' });
    await assert.rejects(w.db.rpc(g, 'link_profile'), (e) => ['not_registered', 'forbidden'].includes(e.message));
    assert.equal(await userId(w.db, w.unlinked.id), null);
    assert.equal((await w.db.auditFor(w.unlinked, 'link')).length, 0);
  });

  test('an already linked user who is not on Google is refused too', async (t) => {
    const w = await world(t);
    const imposter = { ...w.e1, provider: 'github' };
    await assert.rejects(w.db.rpc(imposter, 'link_profile'), (e) => ['not_registered', 'forbidden'].includes(e.message));
  });

  test('a Google user with no matching profile gets not_registered and creates nothing', async (t) => {
    const w = await world(t);
    const before = (await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n;
    await rejectsWith(w.db.rpc(w.stranger, 'link_profile'), 'not_registered');
    assert.equal((await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n, before);
  });

  test('only unlinked profiles can be claimed: a second Google account with the same email cannot take over', async (t) => {
    const w = await world(t);
    const thief = await w.db.addUser({ email: 'eve.one@example.com' }); // e1's profile is already linked to e1
    await rejectsWith(w.db.rpc(thief, 'link_profile'), 'not_registered');
    assert.equal(await userId(w.db, w.e1.id), w.e1.sub);
  });

  test('a deactivated profile that was never linked cannot be claimed', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.unlinked.id]);
    const g = await w.db.addUser({ email: 'una.unlinked@example.com' });
    await rejectsWith(w.db.rpc(g, 'link_profile'), 'not_registered');
    assert.equal(await userId(w.db, w.unlinked.id), null);
  });

  test('a linked profile that was deactivated gets inactive', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.off, 'link_profile'), 'inactive');
  });

  test('anon cannot call it', async (t) => {
    const w = await world(t);
    await denied(w.db.rpc('anon', 'link_profile'));
  });

  test('two different Google accounts cannot end up on one profile', async (t) => {
    const w = await world(t);
    const a = await w.db.addUser({ email: 'una.unlinked@example.com' });
    const b = await w.db.addUser({ email: 'una.unlinked@example.com' });
    await w.db.rpc(a, 'link_profile');
    await rejectsWith(w.db.rpc(b, 'link_profile'), 'not_registered');
    assert.equal(await userId(w.db, w.unlinked.id), a.sub);
  });

  describe('the email comes from the verified Google identity, never from the JWT claim', () => {
    test('a JWT email claim that differs from the identity email cannot take over a profile', async (t) => {
      const w = await world(t);
      const attacker = await w.db.addUser({ email: 'attacker@example.com', jwtEmail: 'una.unlinked@example.com' });
      await rejectsWith(w.db.rpc(attacker, 'link_profile'), 'not_registered');
      assert.equal(await userId(w.db, w.unlinked.id), null);
      assert.equal((await w.db.auditFor(w.unlinked, 'link')).length, 0);
    });

    test('the same attack against the first HR fails', async (t) => {
      const w = await world(t);
      const boss = await w.db.addProfile({ email: 'boss@example.com', full_name: 'Boss', emp_code: 'HR9', role: 'hr' });
      const attacker = await w.db.addUser({ email: 'attacker@example.com', jwtEmail: 'boss@example.com' });
      await rejectsWith(w.db.rpc(attacker, 'link_profile'), 'not_registered');
      assert.equal(await userId(w.db, boss.id), null);
    });

    test('the identity email decides even when the JWT claim names someone else', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'una.unlinked@example.com', jwtEmail: 'something.else@example.com' });
      assert.equal((await w.db.rpc(g, 'link_profile')).id, w.unlinked.id);
    });

    test('an identity whose email Google did not verify cannot link', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'una.unlinked@example.com', emailVerified: false });
      await rejectsWith(w.db.rpc(g, 'link_profile'), 'not_registered');
      assert.equal(await userId(w.db, w.unlinked.id), null);
    });

    test('a user with no identity row at all cannot link', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'una.unlinked@example.com', identity: false });
      await rejectsWith(w.db.rpc(g, 'link_profile'), 'not_registered');
    });

    test('a non-Google identity with the right email cannot link, even if the JWT says Google', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'una.unlinked@example.com', provider: 'email' }); // identity provider: email
      await rejectsWith(w.db.rpc({ ...g, provider: 'google' }, 'link_profile'), 'not_registered');
      assert.equal(await userId(w.db, w.unlinked.id), null);
    });

    test('with several identities only the Google one counts, whichever was created first', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'harmless@example.com', identity: false });
      await w.db.addIdentity(g, { provider: 'email', email: 'una.unlinked@example.com', createdAt: '2026-01-01T00:00:00Z' }); // older, other login method
      await w.db.addIdentity(g, { provider: 'google', email: 'harmless@example.com', createdAt: '2026-02-01T00:00:00Z' });
      await rejectsWith(w.db.rpc(g, 'link_profile'), 'not_registered');
      assert.equal(await userId(w.db, w.unlinked.id), null);
    });

    test('a verified Google identity is matched case-insensitively', async (t) => {
      const w = await world(t);
      const g = await w.db.addUser({ email: 'Una.UNLINKED@Example.com' });
      assert.equal((await w.db.rpc(g, 'link_profile')).id, w.unlinked.id);
    });
  });
});
