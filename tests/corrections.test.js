// "Fix my times": the pure rules (js/corrections.js). No browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WINDOW_DAYS, FIELDS, canFix, fixProblem, fixArgs, changeText, statusLabel, askedOn, INVALID_REQUEST } from '../js/corrections.js';

const TODAY = '2026-12-16';
const ok = { date: '2026-12-15', field: 'check_in', time: '09:05', reason: 'Forgot to check in, was on site.' };

test('C-01 a day can be fixed when it is today or in the last 31 days, never in the future or older', () => {
  assert.equal(WINDOW_DAYS, 31);
  assert.equal(canFix('2026-12-16', TODAY), true);
  assert.equal(canFix('2026-11-15', TODAY), true, '31 days back');
  assert.equal(canFix('2026-11-14', TODAY), false, '32 days back');
  assert.equal(canFix('2026-12-17', TODAY), false);
  assert.equal(canFix('', TODAY), false);
  assert.equal(canFix('not a date', TODAY), false);
});

test('C-02 the four fields are the four times the server accepts, with plain labels', () => {
  assert.deepEqual(FIELDS.map(([k]) => k), ['check_in', 'lunch_start', 'lunch_end', 'check_out']);
  assert.deepEqual(FIELDS.map(([, label]) => label), ['Check-in', 'Lunch out', 'Lunch in', 'Check-out']);
});

test('C-03 a good request has no problem', () => {
  assert.equal(fixProblem({ ...ok, today: TODAY }), '');
});

test('C-04 each missing or bad part gets its own message', () => {
  const p = (o) => fixProblem({ ...ok, today: TODAY, ...o });
  assert.match(p({ date: '2026-12-17' }), /last 31 days/);
  assert.match(p({ date: '2026-10-01' }), /last 31 days/);
  assert.match(p({ field: 'status' }), /which time/i);
  assert.match(p({ time: '' }), /time/i);
  assert.match(p({ time: '25:00' }), /time/i);
  assert.match(p({ time: '9:5' }), /time/i);
  assert.match(p({ reason: '   ' }), /reason/i);
  assert.equal(p({ reason: 'x'.repeat(300) }), '', '300 characters is allowed');
  assert.match(p({ reason: 'x'.repeat(301) }), /300/);
});

test('C-04b the time cannot be later than now when the day is today; earlier days take any time', () => {
  const p = (o) => fixProblem({ ...ok, today: TODAY, nowHm: '10:30', ...o });
  assert.match(p({ date: TODAY, time: '10:31' }), /not happened/);
  assert.equal(p({ date: TODAY, time: '10:30' }), '');
  assert.equal(p({ date: '2026-12-15', time: '23:59' }), '');
});

test('C-04c the reason refuses exactly the server\'s set: one sample from each range', () => {
  const p = (reason) => fixProblem({ ...ok, today: TODAY, reason });
  const samples = {
    'U+0001-U+001F': ['\u0001', '\u0009', '\u000a', '\u001f'],
    'U+007F-U+009F': ['\u007f', '\u0085', '\u009f'],
    'U+061C': ['\u061c'],
    'U+200B, U+200E-U+200F': ['\u200b', '\u200e', '\u200f'],
    'U+2028-U+202E': ['\u2028', '\u2029', '\u202a', '\u202e'],
    'U+2060-U+2064': ['\u2060', '\u2064'],
    'U+2066-U+206F': ['\u2066', '\u2069', '\u206a', '\u206f'],
    'U+FEFF': ['\ufeff'],
    'U+FFF9-U+FFFB': ['\ufff9', '\ufffb'],
    'tags U+E0000-U+E007F': ['\u{e0000}', '\u{e0020}', '\u{e007f}'],
  };
  for (const [range, list] of Object.entries(samples)) for (const ch of list) assert.match(p(`ab${ch}cd`), /plain text/, `${range} ${JSON.stringify(ch)}`);
});

test('C-04d just outside those ranges, and ordinary text including Tamil and emoji, is accepted', () => {
  const p = (reason) => fixProblem({ ...ok, today: TODAY, reason });
  for (const fine of ['\u0020', '\u00a0', '\u200a', '\u200c', '\u200d', '\u2010', '\u2027', '\u2065', '\u2070', '\ufefe', '\ufffc', '\u061b', '\u061d', '\u{dffff}', '\u{e0080}']) assert.equal(p(`ab${fine}cd`), '', JSON.stringify(fine));
  assert.equal(p('தாமதம், பேருந்து தாமதமானது'), '', 'Tamil');
  assert.equal(p('Bus broke down 🙂 👍🏽'), '', 'emoji');
  assert.equal(p('Plain, with: punctuation (and numbers 12).'), '');
});

test('C-05 the RPC argument is one object p with the trimmed reason', () => {
  assert.deepEqual(fixArgs({ ...ok, reason: '  Forgot.  ' }), { p: { att_date: '2026-12-15', field: 'check_in', time: '09:05', reason: 'Forgot.' } });
});

test('C-06 a request reads as "Check-in to 9:05 AM", the time in India time from the real reply format', () => {
  assert.equal(changeText({ field: 'check_in', new_time: '2026-12-16T03:35:00+00:00' }), 'Check-in to 9:05 AM');
  assert.equal(changeText({ field: 'lunch_end', new_time: '2026-12-16T08:40:00+00:00' }), 'Lunch in to 2:10 PM');
  assert.equal(changeText({ field: 'check_out', new_time: '2026-12-16T18:29:00+00:00' }), 'Check-out to 11:59 PM');
  assert.equal(changeText({ field: 'other', new_time: '2026-12-16T04:30:00+00:00' }), 'other to 10:00 AM');
});

test('C-06b "asked on" is the India date and time', () => {
  assert.equal(askedOn('2026-12-16T18:35:00.5+00:00'), '2026-12-17 12:05 AM');
});

test('C-06c invalid_input on this form tells the person what to check', () => {
  assert.match(INVALID_REQUEST, /plain text, 1 to 300 characters/);
});

test('C-07 status words are plain: pending is "Waiting"', () => {
  assert.equal(statusLabel('pending'), 'Waiting');
  assert.equal(statusLabel('approved'), 'Approved');
  assert.equal(statusLabel('rejected'), 'Rejected');
  assert.equal(statusLabel('weird'), 'weird');
});
