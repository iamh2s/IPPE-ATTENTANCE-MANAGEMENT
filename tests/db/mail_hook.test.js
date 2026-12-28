// Spec O14, fast path: zone_delete_start wakes the Apps Script at once through pg_net (net.http_post) when the owner has
// set the web app's URL with private.set_mail_url; the every-minute trigger stays the backup. docs/CONTRACT.md 6, 12, 13.
// PGlite has no pg_net: a stub net.http_post records its calls, and schema.sql is applied again over it, as a live paste
// would be after the extension exists.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, SCHEMA_FILE } from './harness.js';

const D = '2026-12-16';  // every call below runs on a pinned clock
const iso = (hms) => new Date(`${D}T${hms.length === 5 ? `${hms}:00` : hms}+05:30`).toISOString();
const at = (w, hms, fn) => w.db.withClock(iso(hms), fn);
const start = (w, who, z, hms = '10:00') => at(w, hms, () => w.db.rpc(who, 'zone_delete_start', { p_id: z.id }));
const take = (w, key, hms = '10:00:30') => at(w, hms, () => w.db.rpc('anon', 'mail_take', { p_key: key }));
const newKey = async (db) => (await db.sql('select private.new_backup_key() as k'))[0].k;
const codeOf = (mail) => /\b(\d{6})\b/.exec(mail.body)[1];

const ID = 'AKfycbTestOnly_0123456789abcdefghij-KLMNOP';  // made up: no real deployment's id is in the repo
const URL_OK = `https://script.google.com/macros/s/${ID}/exec`;
const setUrl = async (db, url) => (await db.sql('select private.set_mail_url($1) as r', [url]))[0].r;
const stored = async (db) => (await db.sql('select url from private.mail_hook')).map((r) => r.url);
const applySchema = (db) => db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
const calls = (db) => db.sql('select url, body, params, timeout_ms, queued from net.calls order by n');

// pg_net's http_post with its real signature, recording each call (and how many emails were queued when it ran).
// Grants as Supabase leaves them: USAGE on net to PUBLIC, http_post to anon and authenticated, the tables readable.
async function stubNet(db) {
  await db.exec(`
    create schema net;
    create table net.calls (n bigint generated always as identity primary key, url text, body jsonb, params jsonb, timeout_ms int, queued int);
    create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                                  headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
                                  timeout_milliseconds int default 2000) returns bigint
    language sql as $$
      insert into net.calls (url, body, params, timeout_ms, queued)
      values (url, body, params, timeout_milliseconds, (select count(*) from private.mail_outbox)::int) returning n
    $$;
    grant usage on schema net to public, anon, authenticated;
    grant execute on function net.http_post(text, jsonb, jsonb, jsonb, int) to anon, authenticated;
    grant select on net.calls to public;`);
  await applySchema(db);  // the owner's paste after pg_net exists
}

async function setup(t, { net = true } = {}) {
  const w = await world(t);
  if (net) await stubNet(w.db);
  w.office = await w.db.addZone({ by: w.hr, name: 'Office' });
  w.yard = await w.db.addZone({ by: w.hr, name: 'Yard', lat: 13.1, lng: 80.3 });
  w.key = await newKey(w.db);
  return w;
}

describe('O14 fast path: the database wakes the Apps Script', { skip: SKIP }, () => {
  test('without pg_net (PGlite, a project without it) a set URL changes nothing: start works, the email waits for the minute trigger', async (t) => {
    const w = await setup(t, { net: false });
    assert.equal(await setUrl(w.db, URL_OK), 'mail hook set');
    const r = await start(w, w.hr, w.office);
    assert.ok(r.email_hint);
    assert.equal((await take(w, w.key)).length, 1);
  });

  test('one call per code, to the stored URL, with an empty body and a 10 s timeout, after the email is queued; none without a URL', async (t) => {
    const w = await setup(t);
    await start(w, w.hr, w.office, '10:00');
    assert.deepEqual(await calls(w.db), [], 'no URL set: never called');
    await setUrl(w.db, URL_OK);
    await start(w, w.hr, w.office, '10:01');
    await start(w, w.hr2, w.yard, '10:02');
    await rejectsWith(start(w, w.sup, w.office, '10:03'), 'forbidden');  // a refused start calls nothing
    const one = { url: URL_OK, body: {}, params: {}, timeout_ms: 10000 };
    assert.deepEqual(await calls(w.db), [{ ...one, queued: 1 }, { ...one, queued: 2 }], 'no code, no address, no key: an empty body');
    assert.equal((await take(w, w.key)).length, 2, 'what the woken script takes: both emails, each once');
    assert.equal(await setUrl(w.db, null), 'mail hook removed');
    assert.deepEqual(await stored(w.db), []);
    await start(w, w.hr, w.yard, '10:04');
    assert.equal((await calls(w.db)).length, 2, 'removed: no more calls');
  });

  test('a failing http_post changes nothing: the code is queued, sent by the minute trigger, and deletes the zone', async (t) => {
    const w = await setup(t);
    await setUrl(w.db, URL_OK);
    await w.db.exec(`create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                       headers jsonb default '{}'::jsonb, timeout_milliseconds int default 2000) returns bigint
                     language plpgsql as $$ begin raise exception 'could not queue the request'; end $$`);
    await start(w, w.hr, w.office);
    const mails = await take(w, w.key);
    assert.equal(mails.length, 1);
    const done = await at(w, '10:01', () => w.db.rpc(w.hr, 'zone_delete_finish', { p_id: w.office.id, p_code: codeOf(mails[0]) }));
    assert.equal(done.id, w.office.id);
  });

  test('set_mail_url takes only an Apps Script web app URL (invalid_input, never echoing it); null removes it', async (t) => {
    const w = await setup(t, { net: false });
    assert.equal(await setUrl(w.db, URL_OK), 'mail hook set');
    assert.equal(await setUrl(w.db, URL_OK), 'mail hook set', 'again: still one row');
    const bad = [
      '', `http://script.google.com/macros/s/${ID}/exec`, `HTTPS://script.google.com/macros/s/${ID}/exec`,
      `https://script.google.com/macros/s/${ID}/dev`, `https://script.google.com/macros/s/${ID}/exec?x=1`,
      `https://script.google.com/macros/s/${ID}/exec#x`, `https://script.google.com/macros/s/${ID}/exec/`,
      `https://script.google.com.evil.example/macros/s/${ID}/exec`, `https://script.google.com@evil.example/macros/s/${ID}/exec`,
      `https://script.googleXcom/macros/s/${ID}/exec`, `https://evil.example/?https://script.google.com/macros/s/${ID}/exec`,
      `https://script.google.com/a/macros/example.com/s/${ID}/exec`, `https://script.google.com/macros/s/${ID}/x/exec`,
      `https://script.google.com/macros/s/${ID}.x/exec`, `https://script.google.com/macros/s/${'a'.repeat(19)}/exec`,
      `https://script.google.com/macros/s/${'a'.repeat(201)}/exec`, `${URL_OK}\n`, ` ${URL_OK}`, `${URL_OK} `,
    ];
    for (const url of bad) await rejectsWith(setUrl(w.db, url), 'invalid_input');
    assert.equal(await setUrl(w.db, `https://script.google.com/macros/s/${'a'.repeat(20)}/exec`), 'mail hook set', '20 is the shortest id');
    assert.equal(await setUrl(w.db, `https://script.google.com/macros/s/${'a'.repeat(200)}/exec`), 'mail hook set', '200 the longest');
    await setUrl(w.db, URL_OK);
    assert.deepEqual(await stored(w.db), [URL_OK], 'a refusal keeps the URL there was');
    await assert.rejects(w.db.sql(`insert into private.mail_hook (id, url) values (true, 'https://evil.example/exec')
                                   on conflict (id) do update set url = excluded.url`), /check constraint/, 'the table holds the same rule');
    assert.equal(await setUrl(w.db, null), 'mail hook removed');
    assert.equal(await setUrl(w.db, null), 'mail hook removed', 'removing twice is fine');
    assert.deepEqual(await stored(w.db), []);
  });

  test('clients can\'t set or read the URL; net is closed to anon and authenticated; the URL is not in the backup or the audit', async (t) => {
    const w = await setup(t);
    await setUrl(w.db, URL_OK);
    for (const who of ['anon', w.hr, w.sup, w.e1]) {
      await denied(w.db.query(who, 'select private.set_mail_url($1)', [URL_OK]));
      await denied(w.db.query(who, 'select private.set_mail_url(null)'));
      await denied(w.db.query(who, 'select url from private.mail_hook'));
      await denied(w.db.query(who, 'select net.http_post($1)', ['https://evil.example/']));
      await denied(w.db.query(who, 'select * from net.calls'));
    }
    assert.deepEqual(await w.db.sql(`
      select r.rolname as role, has_schema_privilege(r.rolname, 'net', 'usage') as usage,
             (select count(*) from pg_proc p where p.pronamespace = 'net'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute'))::int as fns,
             (select count(*) from pg_class c where c.relnamespace = 'net'::regnamespace and c.relkind = 'r'
                and has_table_privilege(r.rolname, c.oid, 'select, insert, update, delete'))::int as tables
      from pg_roles r where r.rolname in ('anon', 'authenticated') order by 1`),
    [{ role: 'anon', usage: false, fns: 0, tables: 0 }, { role: 'authenticated', usage: false, fns: 0, tables: 0 }]);
    assert.deepEqual(await w.db.sql(`select c.relrowsecurity as rls,
        has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
        has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as auth
      from pg_class c where c.oid = 'private.mail_hook'::regclass`), [{ rls: true, anon: false, auth: false }], 'RLS on, no grants');

    await start(w, w.hr, w.office);
    const head = await at(w, '10:00', () => w.db.rpc('anon', 'backup_page', { p_key: w.key }));
    assert.ok(!head.tables.some((x) => x.table === 'mail_hook'), JSON.stringify(head.tables));
    for (const { table } of head.tables) {
      const p = await at(w, '10:00', () => w.db.rpc('anon', 'backup_page', { p_key: w.key, p_table: table, p_after: null, p_limit: 5000 }));
      assert.ok(!JSON.stringify(p.rows).includes(ID), `not in the backup's ${table}`);
    }
    const tables = await w.db.sql(`select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                    where c.relkind = 'r' and n.nspname in ('public', 'private', 'auth') and c.relname <> 'mail_hook'`);
    for (const { s, t: tbl } of tables) {
      const rows = await w.db.sql(`select x::text as r from ${s}.${tbl} x`);
      assert.ok(!rows.some((r) => r.r.includes(ID)), `the URL is only in private.mail_hook, not in ${s}.${tbl}`);
    }
  });

  test('schema.sql applies twice more: the URL stays, the hook still fires once, net stays closed', async (t) => {
    const w = await setup(t);
    await setUrl(w.db, URL_OK);
    await applySchema(w.db);
    await applySchema(w.db);
    assert.deepEqual(await stored(w.db), [URL_OK]);
    await start(w, w.hr, w.office);
    assert.deepEqual((await calls(w.db)).map((c) => c.url), [URL_OK]);
    await denied(w.db.query(w.e1, 'select net.http_post($1)', [URL_OK]));
    assert.equal((await w.db.sql(`select has_schema_privilege('anon', 'net', 'usage') as u`))[0].u, false);
  });
});
