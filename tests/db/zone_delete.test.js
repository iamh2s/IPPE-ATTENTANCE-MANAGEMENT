// Spec O (docs/specs/O-map-in-app.md) O5, O6, O12 to O16: a zone is deleted (softly) only with a 6-digit code emailed to
// the person first; the Apps Script takes the queued emails with mail_take. docs/CONTRACT.md sections 4, 6, 8, 9 and 13.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, HQ, north, addDays, SCHEMA_FILE } from './harness.js';

const D = '2026-12-16';  // a Wednesday; every call below runs on a pinned clock
const iso = (hms, day = D) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+05:30`).toISOString();  // India time
const at = (w, hms, fn, day = D) => w.db.withClock(iso(hms, day), fn);
const start = (w, who, z, hms = '10:00', day = D) => at(w, hms, () => w.db.rpc(who, 'zone_delete_start', { p_id: z.id }), day);
const finish = (w, who, z, code, hms = '10:01', day = D) =>
  at(w, hms, () => w.db.rpc(who, 'zone_delete_finish', { p_id: z.id, p_code: code }), day);
const newKey = async (db) => (await db.sql('select private.new_backup_key() as k'))[0].k;
const take = (w, key, hms = '10:00', day = D) => at(w, hms, () => w.db.rpc('anon', 'mail_take', { p_key: key }), day);
const codeOf = (mail) => /\b(\d{6})\b/.exec(mail.body)[1];
const other = (code) => String((Number(code) + 1) % 1e6).padStart(6, '0');
const listed = async (w, who, z) => (await at(w, '11:00', () => w.db.rpc(who, 'get_zones'))).some((x) => x.id === z.id);
const zoneRow = async (w, z) => (await w.db.sql('select active, deleted_at, deleted_by from public.zones where id = $1', [z.id]))[0];
// The plain code, standing alone: not part of a UUID, a hex hash or a timestamp's microseconds.
const holds = (text, code) => new RegExp(`(?<![0-9a-f.])${code}(?![0-9a-f])`).test(text);
const dumpAll = async (w, { skip = () => false } = {}) => {
  const tables = await w.db.sql(`select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                  where c.relkind = 'r' and n.nspname in ('public', 'private', 'auth') order by 1, 2`);
  const out = [];
  for (const { s, t } of tables) if (!skip(s, t)) out.push(...(await w.db.sql(`select '${s}.${t}: ' || x::text as r from ${s}.${t} x`)).map((r) => r.r));
  return out;
};

// A zone each kind of caller may delete: HR's 'everyone' zone and the two supervisors' team zones.
async function zones(w) {
  return {
    office: await w.db.addZone({ by: w.hr, name: 'Office' }),
    yard: await w.db.addZone({ by: w.hr, name: 'Yard', lat: 13.1, lng: 80.3 }),
    site: await w.db.addZone({ by: w.sup, name: 'Sam site', scope: 'team', lat: 13.2, lng: 80.2 }),
    site2: await w.db.addZone({ by: w.sup2, name: 'Sia site', scope: 'team', lat: 13.3, lng: 80.1 }),
  };
}
// Ask for a code and read it from the emailed body, as the Apps Script would send it.
async function codeFor(w, key, who, z, hms = '10:00', day = D) {
  await start(w, who, z, hms, day);
  const mails = await take(w, key, hms, day);
  assert.equal(mails.length, 1, JSON.stringify(mails));
  return codeOf(mails[0]);
}

describe('O12: delete takes an emailed code', { skip: SKIP }, () => {
  test('HR: start returns the masked address and the expiry; one email goes to HR\'s own address; the code deletes the zone', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    const r = await start(w, w.hr, z.office);
    assert.deepEqual(Object.keys(r).sort(), ['email_hint', 'expires_at']);
    assert.equal(r.email_hint, 'h•••@example.com');
    assert.equal(Date.parse(r.expires_at), Date.parse(iso('10:10')), 'ten minutes');
    const mails = await take(w, key, '10:00:30');
    assert.equal(mails.length, 1);
    assert.deepEqual(Object.keys(mails[0]).sort(), ['body', 'subject', 'to']);
    assert.equal(mails[0].to, 'hana.hr@example.com');
    assert.equal(mails[0].subject, 'Your code to delete a zone');
    const code = codeOf(mails[0]);
    assert.match(code, /^\d{6}$/);
    for (const part of ['Office', code, 'It works for 10 minutes.', 'If you didn\'t ask for this, tell HR straight away.']) {
      assert.ok(mails[0].body.includes(part), `body has ${part}: ${mails[0].body}`);
    }
    assert.ok(!/https?:|www\./i.test(mails[0].body), 'no link');
    assert.deepEqual(await take(w, key, '10:00:40'), [], 'taken emails are gone');
    assert.equal(await listed(w, w.hr, z.office), true, 'nothing deleted before the code');

    const done = await finish(w, w.hr, z.office, code, '10:02');
    assert.deepEqual(Object.keys(done).sort(), ['deleted_at', 'id']);
    assert.equal(done.id, z.office.id);
    assert.equal(Date.parse(done.deleted_at), Date.parse(iso('10:02')));
    assert.deepEqual(await zoneRow(w, z.office), { active: false, deleted_at: new Date(iso('10:02')), deleted_by: w.hr.id });
    await rejectsWith(finish(w, w.hr, z.office, code, '10:03'), 'invalid_input');  // a deleted zone is an unknown id

    const audit = await w.db.sql(`select changed_by, old_value, new_value from public.attendance_audit
                                   where action = 'zone_change' and (new_value::jsonb ->> 'id')::bigint = $1`, [z.office.id]);
    assert.equal(audit.length, 1, 'one audit row');
    assert.equal(audit[0].changed_by, w.hr.id);
    assert.deepEqual(JSON.parse(audit[0].new_value), { id: z.office.id, name: 'Office', changed: { deleted: true }, confirmed: 'emailed code' });
    assert.deepEqual(JSON.parse(audit[0].old_value), { deleted: false });
  });

  test('who may delete: HR any zone, a supervisor only their own team zones; an employee and anon nobody\'s', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    for (const zone of [z.office, z.site2]) await rejectsWith(start(w, w.sup, zone), 'forbidden');
    for (const zone of [z.office, z.site]) await rejectsWith(start(w, w.e1, zone), 'forbidden');
    await rejectsWith(at(w, '10:00', () => w.db.rpc(w.e1, 'zone_delete_finish', { p_id: z.site.id, p_code: '123456' })), 'forbidden');
    await denied(at(w, '10:00', () => w.db.rpc('anon', 'zone_delete_start', { p_id: z.site.id })));
    await denied(at(w, '10:00', () => w.db.rpc('anon', 'zone_delete_finish', { p_id: z.site.id, p_code: '123456' })));
    await rejectsWith(start(w, w.hr, { id: 999999 }), 'invalid_input');

    assert.equal((await start(w, w.sup, z.site)).email_hint, 's•••@example.com');
    const sam = codeOf((await take(w, key))[0]);
    await rejectsWith(finish(w, w.sup, z.site2, sam), 'forbidden');
    assert.equal((await finish(w, w.sup, z.site, sam)).id, z.site.id, 'a supervisor deletes their own team zone');

    const hana = await codeFor(w, key, w.hr, z.site2, '10:05');
    assert.equal((await finish(w, w.hr, z.site2, hana, '10:06')).id, z.site2.id, 'HR deletes a supervisor\'s zone');
    assert.deepEqual([await listed(w, w.hr, z.site), await listed(w, w.hr, z.site2)], [false, false]);
  });

  test('the edit rule is checked again at the code: a supervisor no longer a supervisor gets forbidden', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const code = await codeFor(w, await newKey(w.db), w.sup, z.site);
    await w.db.sql(`update public.profiles set role = 'employee' where id = $1`, [w.sup.id]);
    await rejectsWith(finish(w, w.sup, z.site, code), 'forbidden');
    assert.equal((await zoneRow(w, z.site)).deleted_at, null);
  });
});

describe('O13: code rules', { skip: SKIP }, () => {
  test('no delete without the right code, even for HR: never asked, a malformed code, then wrong tries until the 5th ends it', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    await rejectsWith(finish(w, w.hr, z.office, '123456'), 'code_expired');  // never asked
    const code = await codeFor(w, await newKey(w.db), w.hr, z.office);
    for (const bad of ['12345', '1234567', 'abcdef', '', ' 123456', '12 456', '١٢٣٤٥٦', null]) {
      await rejectsWith(finish(w, w.hr, z.office, bad), 'invalid_input');  // no try used
    }
    for (const left of [4, 3, 2, 1]) {
      assert.deepEqual(await finish(w, w.hr, z.office, other(code)), { error: 'code_wrong', tries_left: left });
    }
    assert.deepEqual(await finish(w, w.hr, z.office, other(code)), { error: 'code_tries', tries_left: 0 }, 'the 5th wrong try');
    await rejectsWith(finish(w, w.hr, z.office, code), 'code_expired');  // the right code, too late
    assert.equal(await listed(w, w.hr, z.office), true, 'still there');
  });

  test('a code belongs to one person and one zone and works once; asking again replaces it and drops its untaken email', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    const hari = await codeFor(w, key, w.hr2, z.office);
    await rejectsWith(finish(w, w.hr, z.office, hari), 'code_expired');  // another person's code: Hana has none
    const hana = await codeFor(w, key, w.hr, z.office, '10:01');
    if (hana !== hari) assert.deepEqual(await finish(w, w.hr, z.office, hari, '10:02'), { error: 'code_wrong', tries_left: 4 });
    await rejectsWith(finish(w, w.hr, z.yard, hana, '10:02'), 'code_expired');  // another zone's code

    const first = await codeFor(w, key, w.hr, z.yard, '10:03');  // asking for another zone ends the Office code
    await rejectsWith(finish(w, w.hr, z.office, hana, '10:04'), 'code_expired');
    await start(w, w.hr, z.yard, '10:05');  // asking again: the earlier Yard code ends, and only the new email goes
    const mails = await take(w, key, '10:05:30');
    assert.equal(mails.length, 1, 'one email, the new code\'s');
    const second = codeOf(mails[0]);
    if (first !== second) assert.deepEqual(await finish(w, w.hr, z.yard, first, '10:06'), { error: 'code_wrong', tries_left: 4 });
    assert.equal((await finish(w, w.hr, z.yard, second, '10:06')).id, z.yard.id);
    await rejectsWith(finish(w, w.hr2, z.office, hari, '10:10'), 'code_expired');  // ten minutes after Hari's 10:00 code
  });

  test('a code lasts 10 minutes, and so does its email', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    await start(w, w.hr, z.office, '10:00');
    assert.deepEqual(await take(w, key, '10:10'), [], 'an expired email is never sent');
    const late = await codeFor(w, key, w.hr, z.office, '10:20');
    await rejectsWith(finish(w, w.hr, z.office, late, '10:30'), 'code_expired');
    const code = await codeFor(w, key, w.hr, z.office, '10:40');
    assert.equal((await finish(w, w.hr, z.office, code, '10:49:59')).id, z.office.id, 'a second before it expires');
  });

  test('a person gets 5 codes an hour (rate_limited); others are not held back', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    for (const m of ['10:00', '10:01', '10:02', '10:03', '10:04']) await start(w, w.hr, z.office, m);
    await rejectsWith(start(w, w.hr, z.office, '10:05'), 'rate_limited');
    await rejectsWith(start(w, w.hr, z.yard, '10:59:59'), 'rate_limited');
    await start(w, w.hr2, z.office, '10:05');
    assert.ok((await start(w, w.hr, z.office, '11:00:30')).email_hint, 'the 10:00 code is over an hour old');
  });

  test('a person gets 10 codes an India day (rate_limited), counted from the asking: taken emails and replaced codes still count', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    for (const m of ['09:00', '09:01', '09:02', '09:03', '09:04']) {
      await start(w, w.hr, z.office, m);
      assert.equal((await take(w, key, m)).length, 1);  // the email is taken: the outbox is empty again
    }
    for (const m of ['10:00', '10:01', '10:02', '10:03', '10:04']) await start(w, w.hr, m === '10:02' ? z.yard : z.office, m);  // each replaces the last
    await rejectsWith(start(w, w.hr, z.office, '11:30'), 'rate_limited');  // nothing in the last hour: the day's 10 are used
    await at(w, '12:00', () => w.db.sql('select private.night_close()'));  // a late or manual run keeps the day's codes
    await rejectsWith(start(w, w.hr, z.yard, '12:30'), 'rate_limited');
    await rejectsWith(start(w, w.hr, z.office, '23:59:59'), 'rate_limited');
    assert.ok((await start(w, w.hr2, z.office, '12:30')).email_hint, 'others are not held back');
    assert.ok((await start(w, w.sup, z.site, '12:31')).email_hint, 'a supervisor neither');
    assert.ok((await start(w, w.hr, z.office, '00:00', addDays(D, 1))).email_hint, '00:00 India is a new day (still the same UTC day)');
  });

  test('the app sends 80 code emails an India day (mail_cap), counted apart from the queue; the next India day starts again', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    const more = [];  // 8 people x their 10 a day = the app's 80, then a 9th person
    for (let i = 3; i <= 7; i++) more.push(await w.db.addPerson({ role: 'hr', full_name: `Hal HR${i}`, emp_code: `HR${i}`, email: `hal.hr${i}@example.com` }));
    const ninth = more.pop();
    const who = [[w.hr, z.office], [w.hr2, z.yard], [w.sup, z.site], [w.sup2, z.site2], ...more.map((p, i) => [p, i % 2 ? z.office : z.yard])];
    const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const codes = [];
    for (let round = 0; round < 10; round++) {  // 13 minutes apart: under each person's 5 an hour
      const clock = hm(8 * 60 + 13 * round);
      for (const [p, zone] of who) await start(w, p, zone, clock);
      codes.push(...(await take(w, key, clock)).map(codeOf));  // taking the emails does not reset the day's count
    }
    assert.equal(codes.length, 80);
    assert.ok(codes.every((c) => /^\d{6}$/.test(c)) && new Set(codes).size > 1, 'six digits, not one fixed code');
    await rejectsWith(start(w, ninth, z.office, '12:20'), 'mail_cap');
    await rejectsWith(start(w, ninth, z.yard, '23:50'), 'mail_cap');
    await rejectsWith(start(w, w.hr, z.office, '23:50'), 'rate_limited');  // their own 10 are used first
    assert.ok((await start(w, w.hr, z.office, '00:30', addDays(D, 1))).email_hint, '00:30 India is a new day (still the same UTC day)');
    assert.ok((await start(w, ninth, z.yard, '00:31', addDays(D, 1))).email_hint);
  });

  test('only a salted hash is kept; the code comes from strong random, never random()', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const code = await codeFor(w, await newKey(w.db), w.hr, z.office);
    const rows = await w.db.sql(`select to_jsonb(c)::text as r, c.hash <> sha256(convert_to($1, 'UTF8')) as salted from private.zone_codes c`, [code]);
    assert.equal(rows.length, 1);
    assert.ok(!holds(rows[0].r, code), rows[0].r);
    assert.equal(rows[0].salted, true, 'not a bare sha256 of the code');
    const schema = readFileSync(SCHEMA_FILE, 'utf8').replace(/--[^\n]*/g, '');
    assert.ok(!/(?<![\w.])random\s*\(/i.test(schema), 'schema.sql calls random() nowhere');
  });
});

describe('O14: mail_take', { skip: SKIP }, () => {
  test('anon with the backup key only; a wrong key is refused and takes nothing', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    await start(w, w.hr, z.office);
    for (const p_key of [null, '', 'wrong', key.toUpperCase(), `${key} `]) await rejectsWith(take(w, p_key), 'forbidden');
    await denied(at(w, '10:00', () => w.db.rpc(w.hr, 'mail_take', { p_key: key })));
    await denied(at(w, '10:00', () => w.db.rpc(w.e1, 'mail_take', { p_key: key })));
    assert.equal((await take(w, key)).length, 1, 'still queued for the right key');
  });

  test('120 right-key calls an hour, its own budget apart from backup_page', async (t) => {
    const w = await world(t);
    const key = await newKey(w.db);
    for (let i = 0; i < 120; i++) assert.deepEqual(await take(w, key, '10:00'), []);
    await rejectsWith(take(w, key, '10:30'), 'rate_limited');
    assert.ok((await at(w, '10:30', () => w.db.rpc('anon', 'backup_page', { p_key: key }))).tables, 'the backup still runs');
    assert.deepEqual(await take(w, key, '11:00:01'), []);
  });
});

describe('O5, O6: a deleted zone', { skip: SKIP }, () => {
  test('never applies, is never listed, can\'t be edited or switched on; old check-ins keep its name', async (t) => {
    const w = await world(t);
    const z = {  // Office at HQ is the only zone that applies to e1 and e2; Sia's site applies only to her team
      office: await w.db.addZone({ by: w.hr, name: 'Office' }),
      site2: await w.db.addZone({ by: w.sup2, name: 'Sia site', scope: 'team', lat: 13.3, lng: 80.1 }),
    };
    const far = north(HQ, 2000);
    const pos = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20 });
    await at(w, '09:00', () => w.db.rpc(w.e1, 'check_in', pos(HQ)));
    await rejectsWith(at(w, '09:05', () => w.db.rpc(w.e2, 'check_in', pos(far))), 'out_of_zone');
    const code = await codeFor(w, await newKey(w.db), w.hr, z.office);
    await finish(w, w.hr, z.office, code);
    await rejectsWith(finish(w, w.hr, z.site2, code, '10:02'), 'code_expired');  // used once

    assert.equal((await w.db.sql('select count(*)::int as n from private.zones_for($1) z where z.id = $2', [w.e2.id, z.office.id]))[0].n, 0);
    const e2 = await at(w, '10:05', () => w.db.rpc(w.e2, 'check_in', pos(far)));
    assert.equal(e2.in_zone_id, null, 'no zone applies to e2 any more');
    const ping = await at(w, '10:10', () => w.db.rpc(w.e1, 'ping_location', pos(HQ)));
    assert.deepEqual([ping.in_zone_id, ping.zone_name], [z.office.id, 'Office'], 'the morning check-in keeps the zone and its name');

    for (const who of [w.hr, w.hr2, w.sup]) assert.equal(await listed(w, who, z.office), false, who.email);
    for (const p of [{ id: z.office.id, name: 'Back' }, { id: z.office.id, active: true }, { id: z.office.id }]) {
      await rejectsWith(at(w, '10:20', () => w.db.rpc(w.hr, 'upsert_zone', { p })), 'invalid_input');
    }
    assert.deepEqual(await zoneRow(w, z.office), { active: false, deleted_at: new Date(iso('10:01')), deleted_by: w.hr.id });
    await rejectsWith(start(w, w.hr, z.office, '10:30'), 'invalid_input');
  });
});

describe('O16: where codes and addresses never appear', { skip: SKIP }, () => {
  test('not in the backup, any table once taken, or the audit; the code and mail tables are private, RLS on, no grants', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    await start(w, w.hr, z.office);
    const head = await at(w, '10:00', () => w.db.rpc('anon', 'backup_page', { p_key: key }));
    const backup = [];
    for (const { table } of head.tables) {
      for (let after = null, more = true; more;) {
        const p = await at(w, '10:00', () => w.db.rpc('anon', 'backup_page', { p_key: key, p_table: table, p_after: after, p_limit: 5000 }));
        backup.push(JSON.stringify(p.rows));
        after = p.next;
        more = after !== null;
      }
    }
    assert.ok(!head.tables.some((x) => ['zone_codes', 'mail_outbox', 'mail_days'].includes(x.table)), JSON.stringify(head.tables));
    const code = codeOf((await take(w, key, '10:00:30'))[0]);
    assert.ok(!holds(backup.join('\n'), code), 'the backup holds no code');
    await finish(w, w.hr, z.office, code);
    for (const r of await dumpAll(w)) assert.ok(!holds(r, code), `the plain code stays nowhere: ${r}`);
    for (const r of await dumpAll(w, { skip: (s, tbl) => s === 'auth' || tbl === 'profiles' })) {
      assert.ok(!r.includes('hana.hr@example.com'), `no address outside the profiles: ${r}`);
    }
    const audit = JSON.stringify(await w.db.sql('select * from public.attendance_audit'));
    assert.ok(!audit.includes('@') && !holds(audit, code), audit);

    const priv = await w.db.sql(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                  where n.nspname = 'private' and c.relname in ('zone_codes', 'mail_outbox', 'mail_days') order by 1`);
    assert.deepEqual(priv, [{ relname: 'mail_days', relrowsecurity: true }, { relname: 'mail_outbox', relrowsecurity: true },
      { relname: 'zone_codes', relrowsecurity: true }]);
    for (const tbl of ['zone_codes', 'mail_outbox', 'mail_days']) {
      for (const who of ['anon', w.hr]) await denied(w.db.query(who, `select * from private.${tbl}`));
    }
  });

  test('night_close erases codes over an hour old and expired emails nobody took; live ones stay', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    await start(w, w.hr, z.office, '10:00');    // never taken, long expired by midnight
    await start(w, w.hr2, z.office, '23:58');   // still live at 00:05
    await w.db.withClock(iso('00:05', addDays(D, 1)), () => w.db.sql('select private.night_close()'));
    const count = async (tbl) => (await w.db.sql(`select count(*)::int as n from private.${tbl}`))[0].n;
    assert.deepEqual([await count('zone_codes'), await count('mail_outbox')], [1, 1]);
    const mails = await take(w, key, '00:05:30', addDays(D, 1));
    assert.deepEqual(mails.map((m) => m.to), ['hari.hr@example.com']);
    assert.equal((await finish(w, w.hr2, z.office, codeOf(mails[0]), '00:06', addDays(D, 1))).id, z.office.id);
  });
});

describe('schema.sql twice with spec O in place', { skip: SKIP }, () => {
  test('a deleted zone stays deleted and a live code still works', async (t) => {
    const w = await world(t);
    const z = await zones(w);
    const key = await newKey(w.db);
    await finish(w, w.hr, z.office, await codeFor(w, key, w.hr, z.office));
    const code = await codeFor(w, key, w.hr, z.yard, '10:02');
    const schema = readFileSync(SCHEMA_FILE, 'utf8');
    await w.db.exec(schema);
    await w.db.exec(schema);
    assert.equal(await listed(w, w.hr, z.office), false);
    assert.equal((await zoneRow(w, z.office)).deleted_by, w.hr.id);
    assert.equal((await finish(w, w.hr, z.yard, code, '10:03')).id, z.yard.id);
  });
});
