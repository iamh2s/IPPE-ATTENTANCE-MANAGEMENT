// Spec O12 to O14, all three parts together (tester, 2026-12-28): zone_delete_start / mail_take / zone_delete_finish in PGlite
// ->  the real sendCodes() in scripts/backup/drive-backup.gs  ->  a fake MailApp  ->  the code in the email deletes the zone.
// Only the Google and HTTP edges are fake: UrlFetchApp posts the JSON PostgREST would receive to the real function as role anon
// and gets the function's own reply (or PostgREST's error JSON); MailApp keeps what it was asked to send; console keeps what was logged.
// The script is synchronous and PGlite is not, so the script runs in a worker thread (this same file) that blocks on each fetch
// while the main thread answers it (the same design as drive-backup-e2e.test.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, workerData, parentPort, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { world, rejectsWith, SKIP, SCHEMA_FILE } from './harness.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/backup/drive-backup.gs', import.meta.url));
const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';
const PUB = 'sb_publishable_test';

// ---- the worker: sendCodes() from drive-backup.gs with a fake MailApp ---------------------------------------------------------
function inWorker() {
  const { props, port, flag, quota, entry, cacheIn } = workerData;
  const sent = [];
  const logs = [];
  const fetchSync = (req) => { // ask the main thread, then sleep until it answers
    port.postMessage(req);
    Atomics.wait(flag, 0, 0);
    Atomics.store(flag, 0, 0);
    return receiveMessageOnPort(port).message;
  };
  const cache = new Set(cacheIn); // Apps Script's script cache, as far as doPost's debounce uses it (a 60 s TTL is not modelled: a key set in one run is set in the next)
  const ctx = vm.createContext({
    Date,
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? '1' : null), put: (k) => { cache.add(k); } }) },
    ContentService: { MimeType: { TEXT: 'text' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: () => {} }) },
    UrlFetchApp: { fetch: (url, opts) => { const r = fetchSync({ url, opts }); return { getResponseCode: () => r.code, getContentText: () => r.text ?? '' }; } },
    MailApp: { getRemainingDailyQuota: () => quota - sent.length, sendEmail: (m) => { sent.push(m); } },
  });
  vm.runInContext(readFileSync(SCRIPT, 'utf8'), ctx);
  let error = null;
  let answer = null;
  try { answer = ctx[entry]({})?.text ?? null; } catch (e) { error = String(e.message); }
  parentPort.postMessage({ error, sent, logs, answer, cache: [...cache] });
}

// ---- the main thread: PostgREST in front of PGlite ----------------------------------------------------------------------------
/** What PostgREST does with POST /rest/v1/rpc/<fn> for role anon: the JSON body is the named arguments. */
async function postgrest(db, url, opts) {
  const m = new RegExp(`^${URL_BASE.replace(/\./g, '\\.')}/rest/v1/rpc/(\\w+)$`).exec(url);
  if (!m || opts.method !== 'post' || opts.contentType !== 'application/json') return { code: 404, text: '{}' };
  if (opts.headers?.apikey !== PUB || opts.headers?.Authorization !== `Bearer ${PUB}`) return { code: 401, text: '{"message":"Invalid API key"}' };
  const args = JSON.parse(opts.payload);
  const keys = Object.keys(args);
  assert.ok(keys.every((k) => /^\w+$/.test(k)), 'argument names');
  try {
    const rows = await db.query('anon', `select public.${m[1]}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})::text as r`, keys.map((k) => args[k]));
    return { code: 200, text: rows[0].r };
  } catch (e) {
    return { code: e.code === '42883' ? 404 : 400, text: JSON.stringify({ code: e.code, details: null, hint: null, message: e.message }) };
  }
}

/** Runs sendCodes() (the trigger) or doPost() (the web app hook: entry 'doPost') against db with this BACKUP_KEY. Returns {error, sent, logs, calls, answer, cache}. */
async function runSendCodes(db, key, { quota = 100, entry = 'sendCodes', cache = [] } = {}) {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const calls = [];
  port1.on('message', async (req) => {
    const r = await postgrest(db, req.url, req.opts);
    calls.push({ fn: req.url.split('/').pop(), body: JSON.parse(req.opts.payload), code: r.code });
    port1.postMessage(r);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
  const props = { SUPABASE_URL: URL_BASE, SUPABASE_PUBLISHABLE_KEY: PUB, BACKUP_KEY: key };
  const worker = new Worker(new URL(import.meta.url), { workerData: { props, port: port2, flag, quota, entry, cacheIn: cache }, transferList: [port2] });
  const done = await new Promise((ok, fail) => { worker.once('message', ok); worker.once('error', fail); });
  port1.close();
  await worker.terminate();
  return { ...done, calls };
}

// ---- helpers ------------------------------------------------------------------------------------------------------------------
const newKey = async (db) => (await db.sql('select private.new_backup_key() as k'))[0].k;
const emailOf = async (db, who) => (await db.sql('select email from public.profiles where id = $1', [who.id]))[0].email;
const codeIn = (body) => /(?<![0-9a-f.])(\d{6})(?![0-9a-f])/.exec(body)[1];
const zoneRow = async (db, z) => (await db.sql('select active, deleted_at, deleted_by from public.zones where id = $1', [z.id]))[0];
const finish = (w, who, z, p_code) => w.db.rpc(who, 'zone_delete_finish', { p_id: z.id, p_code });

function main() {
  describe('zone-delete codes, end to end: zone_delete_start -> mail_take -> sendCodes() -> email -> zone_delete_finish', { skip: SKIP }, () => {
    test('HR: the emailed code deletes the zone; a second run sends nothing', async (t) => {
      const w = await world(t);
      const key = await newKey(w.db);
      const zone = await w.db.addZone({ by: w.hr, name: 'Head "office", gate 2' });
      const start = await w.db.rpc(w.hr, 'zone_delete_start', { p_id: zone.id });
      assert.deepEqual(Object.keys(start).sort(), ['email_hint', 'expires_at']);

      const run = await runSendCodes(w.db, key);
      assert.equal(run.error, null);
      assert.deepEqual(run.calls.map((c) => [c.fn, c.code]), [['mail_take', 200]], 'one request');
      assert.deepEqual(run.calls[0].body, { p_key: key });
      assert.equal(run.sent.length, 1);
      const mail = run.sent[0];
      const hana = await emailOf(w.db, w.hr);
      assert.deepEqual(Object.keys(mail).sort(), ['body', 'name', 'subject', 'to']);
      assert.equal(mail.to, hana);
      assert.equal(mail.name, 'IPPE Attendance');
      assert.equal(mail.subject, 'Your code to delete a zone');
      assert.match(mail.body, /Head "office", gate 2/, 'the zone is named');
      assert.match(mail.body, /It works for 10 minutes\./);
      assert.match(mail.body, /If you didn't ask for this, tell HR straight away\./);
      assert.doesNotMatch(mail.body, /https?:|www\./i, 'no link');
      const code = codeIn(mail.body);
      assert.match(code, /^\d{6}$/);
      assert.equal(run.logs.some((l) => l.includes(code) || l.includes(hana)), false, `logs: ${JSON.stringify(run.logs)}`);

      // the code from that email, and no other, deletes the zone
      assert.equal((await zoneRow(w.db, zone)).deleted_at, null);
      const wrong = await finish(w, w.hr, zone, String((Number(code) + 1) % 1e6).padStart(6, '0'));
      assert.equal(wrong.error, 'code_wrong');
      const done = await finish(w, w.hr, zone, code);
      assert.deepEqual(Object.keys(done).sort(), ['deleted_at', 'id']);
      const gone = await zoneRow(w.db, zone);
      assert.ok(gone.deleted_at, 'deleted_at set');
      assert.equal(gone.deleted_by, w.hr.id);
      assert.equal(gone.active, false);
      assert.equal((await w.db.rpc(w.hr, 'get_zones')).some((z) => z.id === zone.id), false, 'no longer listed');

      // the queue was emptied by the first run: a second run sends nothing and asks once
      const again = await runSendCodes(w.db, key);
      assert.equal(again.error, null);
      assert.equal(again.sent.length, 0);
      assert.deepEqual(again.calls.map((c) => c.fn), ['mail_take']);
      assert.equal(again.logs.length, 0, 'an idle run logs nothing');
    });

    test('a supervisor: the code goes to the supervisor\'s own address and deletes the supervisor\'s team zone, and nobody else\'s code does', async (t) => {
      const w = await world(t);
      const key = await newKey(w.db);
      const site = await w.db.addZone({ by: w.sup, name: 'Sam site', scope: 'team', lat: 13.2, lng: 80.2 });
      const office = await w.db.addZone({ by: w.hr, name: 'Office' });
      await w.db.rpc(w.sup, 'zone_delete_start', { p_id: site.id });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: office.id });

      const run = await runSendCodes(w.db, key);
      assert.equal(run.error, null);
      assert.equal(run.sent.length, 2);
      const forSam = run.sent.find((m) => m.body.includes('Sam site'));
      const forHana = run.sent.find((m) => m !== forSam);
      assert.equal(forSam.to, await emailOf(w.db, w.sup));
      assert.equal(forHana.to, await emailOf(w.db, w.hr));
      assert.match(forSam.body, /Sam site/);
      assert.match(forHana.body, /Office/);

      // HR's code does not work for the supervisor's zone, nor the supervisor's code for HR's
      assert.equal((await finish(w, w.sup, site, codeIn(forHana.body))).error, 'code_wrong');
      await rejectsWith(finish(w, w.sup, office, codeIn(forSam.body)), 'forbidden');
      const done = await finish(w, w.sup, site, codeIn(forSam.body));
      assert.ok(done.deleted_at);
      assert.equal((await zoneRow(w.db, site)).deleted_by, w.sup.id);
      assert.equal((await zoneRow(w.db, office)).deleted_at, null, 'HR\'s zone is untouched');
    });

    test('a run with a wrong key fails with a plain error and takes nothing; the next run with the right key still sends the email', async (t) => {
      const w = await world(t);
      const key = await newKey(w.db);
      const zone = await w.db.addZone({ by: w.hr, name: 'Yard' });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: zone.id });
      const bad = await runSendCodes(w.db, 'not-the-key');
      assert.match(bad.error, /^mail_take failed: HTTP 400 forbidden\.$/);
      assert.equal(bad.sent.length, 0);
      assert.equal(bad.logs.some((l) => /\d{6}|@/.test(l)), false);
      const ok = await runSendCodes(w.db, key);
      assert.equal(ok.error, null);
      assert.equal(ok.sent.length, 1, 'the email waited');
      assert.match(ok.sent[0].body, /Yard/);
    });

    test('an email that has expired is not sent: a run after 10 minutes sends nothing', async (t) => {
      const w = await world(t);
      const key = await newKey(w.db);
      const zone = await w.db.addZone({ by: w.hr, name: 'Yard' });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: zone.id });
      const later = new Date(Date.now() + 11 * 60e3).toISOString();
      const run = await w.db.withClock(later, () => runSendCodes(w.db, key));
      assert.equal(run.error, null);
      assert.equal(run.sent.length, 0, 'the code is dead, so the email is not worth sending');
    });

    // ---- the fast path (O14): zone_delete_start -> net.http_post (stub) -> doPost() -> the same sendCodes() ----------------------
    const HOOK_URL = 'https://script.google.com/macros/s/TESTonly0123456789abcdefghij/exec'; // made up, and shaped so security's CI-01 secret scan (TEST... ids) lets it through
    const hookCalls = (db) => db.sql('select url, body, timeout_ms from net.calls order by n');
    // PGlite has no pg_net: a stub net.http_post with the real signature records its calls; schema.sql is applied again over it,
    // as the owner's paste would be after the extension exists (the same stub as mail_hook.test.js).
    async function hookWorld(t, { url = HOOK_URL } = {}) {
      const w = await world(t);
      await w.db.exec(`
        create schema net;
        create table net.calls (n bigint generated always as identity primary key, url text, body jsonb, timeout_ms int);
        create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                                      headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
                                      timeout_milliseconds int default 2000) returns bigint
        language sql as $$ insert into net.calls (url, body, timeout_ms) values (url, body, timeout_milliseconds) returning n $$;`);
      await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
      if (url) await w.db.sql('select private.set_mail_url($1)', [url]);
      w.key = await newKey(w.db);
      w.zone = await w.db.addZone({ by: w.hr, name: 'Fast yard' });
      return w;
    }

    test('fast path: start posts once to the stored URL; doPost sends the email at once and its code deletes the zone; a later trigger run sends nothing', async (t) => {
      const w = await hookWorld(t);
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: w.zone.id });
      assert.deepEqual(await hookCalls(w.db), [{ url: HOOK_URL, body: {}, timeout_ms: 10000 }], 'one post, to the stored URL, empty body');

      const post = await runSendCodes(w.db, w.key, { entry: 'doPost' });  // what Google runs when pg_net's POST arrives
      assert.equal(post.error, null);
      assert.equal(post.answer, 'ok');
      assert.equal(post.sent.length, 1);
      assert.equal(post.sent[0].to, await emailOf(w.db, w.hr));
      assert.match(post.sent[0].body, /Fast yard/);
      assert.deepEqual(post.logs, [], 'nothing logged');

      const done = await finish(w, w.hr, w.zone, codeIn(post.sent[0].body));
      assert.ok(done.deleted_at, 'the emailed code deletes the zone');
      assert.equal((await zoneRow(w.db, w.zone)).deleted_by, w.hr.id);

      const later = await runSendCodes(w.db, w.key);  // the every-minute trigger
      assert.equal(later.error, null);
      assert.equal(later.sent.length, 0, 'the post already took the email: no second email');
      assert.equal((await hookCalls(w.db)).length, 1, 'the trigger run posts nothing');
    });

    test('no stored URL: start posts nothing, and the minute trigger alone delivers the email and the code deletes the zone', async (t) => {
      const w = await hookWorld(t, { url: null });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: w.zone.id });
      assert.deepEqual(await hookCalls(w.db), [], 'no URL, no post');

      const run = await runSendCodes(w.db, w.key);
      assert.equal(run.error, null);
      assert.equal(run.sent.length, 1);
      assert.ok((await finish(w, w.hr, w.zone, codeIn(run.sent[0].body))).deleted_at);
      assert.equal((await hookCalls(w.db)).length, 0);
    });

    test('doPost debounce (T-166): a second post within 60 s sends nothing and fetches nothing; the minute trigger still delivers that email', async (t) => {
      const w = await hookWorld(t);
      const other = await w.db.addZone({ by: w.hr2, name: 'Second yard', lat: 13.1, lng: 80.3 });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: w.zone.id });
      const first = await runSendCodes(w.db, w.key, { entry: 'doPost' });
      assert.equal(first.sent.length, 1);
      assert.deepEqual(first.cache.length, 1, 'the guard is set');

      await w.db.rpc(w.hr2, 'zone_delete_start', { p_id: other.id });
      assert.equal((await hookCalls(w.db)).length, 2, 'the database posted again');
      const second = await runSendCodes(w.db, w.key, { entry: 'doPost', cache: first.cache });
      assert.equal(second.answer, 'ok');
      assert.equal(second.sent.length, 0);
      assert.equal(second.calls.length, 0, 'no request to the database at all');

      const trigger = await runSendCodes(w.db, w.key);
      assert.equal(trigger.sent.length, 1, 'the trigger sends what the debounce left');
      assert.match(trigger.sent[0].body, /Second yard/);
      assert.equal(trigger.sent[0].to, await emailOf(w.db, w.hr2));
    });

    test('the daily mail quota is respected: an email past the quota is not sent, and the log says so without naming anything', async (t) => {
      const w = await world(t);
      const key = await newKey(w.db);
      const zone = await w.db.addZone({ by: w.hr, name: 'Yard' });
      await w.db.rpc(w.hr, 'zone_delete_start', { p_id: zone.id });
      const run = await runSendCodes(w.db, key, { quota: 0 });
      assert.equal(run.sent.length, 0);
      assert.deepEqual(run.logs, ['Codes: the daily email quota ran out; some codes were not sent.']);
    });
  });
}

if (isMainThread) main(); else inWorker();
