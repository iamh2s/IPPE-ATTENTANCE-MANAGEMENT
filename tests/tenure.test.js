// Tenure bands (slice P, Thursday): from date of joining to today, or to the date of leaving. Exact calendar anniversaries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TENURE, monthsCompleted, tenureBand, tenureText } from '../js/tenure-rules.js';
import { FAMILIES } from '../js/dom.js';

const tag = (doj, to, leaving) => tenureBand(doj, to, leaving)?.tagline;

test('TN-01 the table has the seven bands with the owner\'s draft taglines, each on an existing colour pair', () => {
  assert.deepEqual(TENURE.map((b) => b.tagline), ['Just joined, welcome!', 'Finding their feet', 'Growing with IPPE', 'Trusted hand', 'Pillar of the team', 'IPPE veteran', 'IPPE legend']);
  assert.deepEqual(TENURE.map((b) => b.minMonths), [0, 6, 12, 60, 120, 180, 240]);
  for (const b of TENURE) assert.ok(b.fam in FAMILIES, b.fam);
});

test('TN-02 no band without a date of joining, or when it is after the end day', () => {
  assert.equal(tenureBand('', '2026-12-16'), null);
  assert.equal(tenureBand(null, '2026-12-16'), null);
  assert.equal(tenureBand(undefined, '2026-12-16'), null);
  assert.equal(tenureBand('2027-01-01', '2026-12-16'), null);
});

test('TN-03 months completed count exact calendar anniversaries (the day before is still the earlier band)', () => {
  assert.equal(monthsCompleted('2026-06-16', '2026-12-15'), 5);
  assert.equal(monthsCompleted('2026-06-16', '2026-12-16'), 6);
  assert.equal(monthsCompleted('2025-12-16', '2026-12-15'), 11);
  assert.equal(monthsCompleted('2025-12-16', '2026-12-16'), 12);
  assert.equal(monthsCompleted('2026-12-16', '2026-12-16'), 0);
});

test('TN-04 a month-end joining day clamps: 31 Jan counts a month on 28 Feb, a leap day counts a year on 28 Feb', () => {
  assert.equal(monthsCompleted('2026-01-31', '2026-02-27'), 0);
  assert.equal(monthsCompleted('2026-01-31', '2026-02-28'), 1);
  assert.equal(monthsCompleted('2024-02-29', '2025-02-27'), 11);
  assert.equal(monthsCompleted('2024-02-29', '2025-02-28'), 12);
});

test('TN-05 every boundary: 6 months, 1, 5, 10, 15 and 20 years', () => {
  assert.equal(tag('2026-06-17', '2026-12-16'), 'Just joined, welcome!');
  assert.equal(tag('2026-06-16', '2026-12-16'), 'Finding their feet');
  assert.equal(tag('2025-12-17', '2026-12-16'), 'Finding their feet');
  assert.equal(tag('2025-12-16', '2026-12-16'), 'Growing with IPPE');
  assert.equal(tag('2021-12-17', '2026-12-16'), 'Growing with IPPE');
  assert.equal(tag('2021-12-16', '2026-12-16'), 'Trusted hand');
  assert.equal(tag('2016-12-16', '2026-12-16'), 'Pillar of the team');
  assert.equal(tag('2011-12-16', '2026-12-16'), 'IPPE veteran');
  assert.equal(tag('2006-12-17', '2026-12-16'), 'IPPE veteran');
  assert.equal(tag('2006-12-16', '2026-12-16'), 'IPPE legend');
  assert.equal(tag('1990-01-01', '2026-12-16'), 'IPPE legend');
});

test('TN-06 a date of leaving ends the count there, not today', () => {
  assert.equal(tag('2020-01-01', '2026-12-16', '2022-06-01'), 'Growing with IPPE');
  assert.equal(tag('2020-01-01', '2026-12-16', null), 'Trusted hand');
  assert.equal(tag('2026-01-01', '2026-12-16', '2026-03-01'), 'Just joined, welcome!');
});

test('TN-07 the duration in words', () => {
  assert.equal(tenureText('2026-12-16', '2026-12-16'), 'less than a month');
  assert.equal(tenureText('2026-07-16', '2026-12-16'), '5 months');
  assert.equal(tenureText('2026-11-16', '2026-12-16'), '1 month');
  assert.equal(tenureText('2025-12-16', '2026-12-16'), '1 year');
  assert.equal(tenureText('2024-09-16', '2026-12-16'), '2 years 3 months');
  assert.equal(tenureText('2025-11-16', '2026-12-16'), '1 year 1 month');
  assert.equal(tenureText('', '2026-12-16'), '');
});

test('TN-08 the date of leaving may be empty, but not before the date of joining', async () => {
  const { leavingProblem } = await import('../js/tenure-rules.js');
  assert.equal(leavingProblem('2020-01-01', ''), '');
  assert.equal(leavingProblem('', '2026-01-01'), '');
  assert.equal(leavingProblem('2020-01-01', '2020-01-01'), '');
  assert.equal(leavingProblem('2020-01-01', '2026-01-01'), '');
  assert.match(leavingProblem('2020-01-01', '2019-12-31'), /before the date of joining/);
});
