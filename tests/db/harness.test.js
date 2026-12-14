// Checks the shim itself (roles, auth.uid(), auth.jwt()). Runs even when supabase/schema.sql is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.js';

test('shim: auth.uid() and auth.jwt() read request.jwt.claims; anon has no uid', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  const u = await db.addUser({ email: 'a@example.com', provider: 'google' });

  const [me] = await db.query(u, `select auth.uid()::text as uid, auth.jwt() -> 'app_metadata' ->> 'provider' as provider,
                                         auth.jwt() ->> 'email' as email, current_user as role`);
  assert.deepEqual(me, { uid: u.sub, provider: 'google', email: 'a@example.com', role: 'authenticated' });

  const [anon] = await db.query('anon', `select auth.uid() as uid, current_user as role`);
  assert.deepEqual(anon, { uid: null, role: 'anon' });

  const [su] = await db.sql(`select auth.uid() as uid, current_user as role`);
  assert.deepEqual(su, { uid: null, role: 'postgres' }, 'the SQL editor is the superuser with no JWT');
});

test('shim: a non-Google user carries its provider in app_metadata', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  const u = await db.addUser({ provider: 'email' });
  const [r] = await db.query(u, `select auth.jwt() -> 'app_metadata' ->> 'provider' as provider`);
  assert.equal(r.provider, 'email');
});

test('shim: each call is its own transaction and the role does not leak between calls', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  const u = await db.addUser();
  await db.query(u, `select 1`);
  assert.equal((await db.sql(`select current_user as r`))[0].r, 'postgres');
  await assert.rejects(db.query(u, `select 1/0`), { code: '22012' });
  assert.equal((await db.sql(`select current_user as r`))[0].r, 'postgres');
});

test('shim: new tables in public are granted to anon and authenticated by default, like Supabase (schema.sql must revoke)', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.exec(`create table public.probe (a int)`);
  const [r] = await db.sql(`select has_table_privilege('anon', 'public.probe', 'insert') as anon_ins,
                                   has_table_privilege('authenticated', 'public.probe', 'delete') as auth_del`);
  assert.deepEqual(r, { anon_ins: true, auth_del: true });
});
