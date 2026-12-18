// Free text is plain text: request_correction (reason), save_day (note), upsert_zone (name) refuse control, invisible
// and direction characters with invalid_input and write nothing. Ordinary non-Latin text stays allowed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, row } from './harness.js';

const DAY = '2026-12-16';
const NOW = '2026-12-16T13:00:00Z';
// A bad character in the middle and at the end, as the app would send it.
const BAD = {
  'newline': '\n', 'tab': '\t', 'carriage return': '\r', 'NUL-adjacent U+0001': '\u0001', 'DEL U+007F': '\u007f', 'C1 U+0085': '\u0085', 'C1 U+009F': '\u009f',
  'right-to-left override U+202E': '\u202e', 'zero-width space U+200B': '\u200b', 'U+200F': '\u200f', 'U+202A': '\u202a', 'U+2060': '\u2060', 'U+2064': '\u2064',
  'U+2066': '\u2066', 'U+2069': '\u2069', 'byte-order mark U+FEFF': '\ufeff',
  'Arabic letter mark U+061C': '\u061c', 'U+200E': '\u200e', 'line separator U+2028': '\u2028', 'paragraph separator U+2029': '\u2029', 'U+206A': '\u206a', 'U+206F': '\u206f',
  'U+FFF9': '\ufff9', 'U+FFFB': '\ufffb', 'tag U+E0000': '\u{e0000}', 'tag U+E0020': '\u{e0020}', 'tag U+E007F': '\u{e007f}',
};
// ZWNJ and ZWJ stay allowed (Hindi and Malayalam keyboards insert them); so do the characters just outside each refused range.
const OK = ['தமிழ் வணக்கம்', 'हिन्दी नोट क\u200d\u200cष \u2027\u2065\u2070\u061b\u061d\ufffc\u{e0080}\u{dffff}', 'Café, naïve – “quotes” (ok) #1', 'Zoë 😀 ok'];

const count = (w, table) => w.db.sql(`select count(*)::int as n from public.${table}`).then((r) => r[0].n);
const reason = (w, text) => w.db.withClock(NOW, () => w.db.rpc(w.e1, 'request_correction', { p: { att_date: ['2026-12-16', '2026-12-15'][(OK.indexOf(text) >> 1) & 1], field: ['check_in', 'check_out'][OK.indexOf(text) & 1], time: '09:00', reason: text } })); // spec M: two fields, so two days
const save = (w, text) => w.db.rpc(w.hr, 'save_day', { p_date: DAY, p_rows: [row(w.e1, 'P', text)] });
const zone = (w, text) => w.db.rpc(w.hr, 'upsert_zone', { p: { name: text, lat: 13.08, lng: 80.27 } });

for (const [what, call, table, good] of [
  ['request_correction reason', reason, 'correction_requests', (r) => r.reason],
  ['save_day note', save, 'attendance', null],
  ['upsert_zone name', zone, 'zones', (r) => r.name],
]) {
  describe(what, { skip: SKIP }, () => {
    for (const [name, ch] of Object.entries(BAD)) {
      test(`${name} is refused, in the middle or at the end, and nothing is written`, async (t) => {
        const w = await world(t);
        const before = await count(w, table);
        await rejectsWith(call(w, `ab${ch}cd`), 'invalid_input');
        await rejectsWith(call(w, `abcd${ch}`), 'invalid_input');
        assert.equal(await count(w, table), before);
        if (table === 'attendance') assert.deepEqual(await w.db.auditFor(w.e1), []);
      });
    }

    test('Tamil, Hindi, accents, punctuation and emoji pass and are stored as sent', async (t) => {
      const w = await world(t);
      for (const text of OK) {
        const r = await call(w, text);
        if (good) assert.equal(good(r), text);
      }
      if (table === 'attendance') assert.equal((await w.db.attendanceOf(w.e1))[0].note, OK[OK.length - 1]);
    });
  });
}

describe('save_day: a refused note rolls back the whole batch', { skip: SKIP }, () => {
  test('one bad note among good rows saves none of them', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.hr, 'save_day', { p_date: DAY, p_rows: [row(w.e1, 'P', 'fine'), row(w.e2, 'A', 'bad\u202enote')] }), 'invalid_input');
    assert.equal(await count(w, 'attendance'), 0);
  });

  test('a row that deletes a mark (no status) is not blocked by its note', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, DAY, 'P');
    assert.deepEqual(await w.db.rpc(w.hr, 'save_day', { p_date: DAY, p_rows: [row(w.e1, null, null)] }), { saved: 0, deleted: 1 });
  });
});
