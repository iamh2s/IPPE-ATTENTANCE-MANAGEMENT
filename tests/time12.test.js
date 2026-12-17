// 12-hour clock text for everything a person reads (owner: "don't use railway time"). Logic keeps the 24-hour HH:MM value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock12, hm12, showTime, dayRuleText, actionText, fmtTime } from '../js/hours.js';
import { changeText, askedOn } from '../js/corrections.js';
import { fmtTime as fmtStamp } from '../js/dom.js';

test('T12-01 clock12 turns minutes since midnight into h:mm AM/PM, with 12 for noon and midnight and no padded hour', () => {
  assert.equal(clock12(0), '12:00 AM');
  assert.equal(clock12(5), '12:05 AM');
  assert.equal(clock12(540), '9:00 AM');
  assert.equal(clock12(555), '9:15 AM');
  assert.equal(clock12(719), '11:59 AM');
  assert.equal(clock12(720), '12:00 PM');
  assert.equal(clock12(1080), '6:00 PM');
  assert.equal(clock12(1439), '11:59 PM');
});

test('T12-02 hm12 does the same from an HH:MM value, and says nothing for an empty one', () => {
  assert.equal(hm12('18:00'), '6:00 PM');
  assert.equal(hm12('09:05'), '9:05 AM');
  assert.equal(hm12('00:00'), '12:00 AM');
  assert.equal(hm12(''), '');
});

test('T12-03 showTime is the India clock of a moment, whatever the device zone, in 12-hour text; fmtTime stays 24-hour for logic', () => {
  assert.equal(showTime('2026-12-16T03:35:00+00:00'), '9:05 AM');
  assert.equal(showTime('2026-12-16T12:30:00+00:00'), '6:00 PM');
  assert.equal(showTime('2026-12-16T18:30:00+00:00'), '12:00 AM');
  assert.equal(showTime('2026-12-16T18:31:00+00:00'), '12:01 AM');
  assert.equal(fmtTime('2026-12-16T12:30:00+00:00'), '18:00');
});

test('T12-04 the work-rule sentence and the action messages use 12-hour text', () => {
  assert.equal(dayRuleText('2026-12-16'), 'Work is 9:00 AM to 6:00 PM. Late after 9:15 AM.');
  assert.equal(actionText('check_out', { check_in: '2026-12-16T03:30:00Z', check_out: '2026-12-16T12:30:00Z' }), 'Checked out at 6:00 PM. Worked 9 h 00 min.');
  assert.equal(actionText('check_in', { check_in: '2026-12-16T03:50:00Z' }), 'Checked in at 9:20 AM (late).');
});

test('T12-05 request texts and the stamp are 12-hour, in India time', () => {
  assert.equal(changeText({ field: 'check_out', new_time: '2026-12-16T12:29:00+00:00' }), 'Check-out to 5:59 PM');
  assert.equal(askedOn('2026-12-16T18:35:00.5+00:00'), '2026-12-17 12:05 AM');
  assert.equal(fmtStamp('2026-12-16T09:35:00+00:00'), '16 Dec 2026, 3:05 PM');
});

test('T12-06 no source line that shows a time uses the 24-hour form: the js files never call the 24-hour fmtTime for display', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const bad = [];
  for (const f of readdirSync(new URL('../js/', import.meta.url)).filter((n) => n.endsWith('.js'))) {
    const src = readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
    if (/hour12\s*:\s*false|toLocaleString\('en-GB'\)|timeStyle/.test(src.replace(/\/\/.*$/gm, '')) && f !== 'hours.js') bad.push(f);
  }
  assert.deepEqual(bad, []);
});

test('T12-07 across the whole day, no card or action text shows an afternoon time in 24-hour form (13:00 to 23:59)', () => {
  for (let m = 0; m < 1440; m++) {
    const iso = new Date(Date.parse('2026-12-16T00:00:00+05:30') + m * 60000).toISOString();
    const text = [showTime(iso), actionText('check_in', { check_in: iso }), actionText('check_out', { check_in: iso, check_out: iso }), changeText({ field: 'check_in', new_time: iso }), askedOn(iso), fmtStamp(iso)].join(' | ');
    assert.doesNotMatch(text, /\b(1[3-9]|2[0-3]):[0-5]\d\b/, text);
    assert.match(showTime(iso), /^(1[0-2]|[1-9]):[0-5]\d (AM|PM)$/, text);
  }
});
