// Slice N: the HR full backup. backupSheets turns the export_all reply into one sheet per table; the file is read back with xlsx-read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupSheets, backupFile } from '../js/backup-rules.js';
import { readXlsx } from '../js/xlsx-read.js';

const DATA = {
  profiles: [{ id: 'a', emp_code: '0012', full_name: 'Asha', wfh_eligible: true, doj: '2020-04-03', date_of_leaving: null }, { id: 'b', emp_code: '7', full_name: '=SUM(A1)', extra: 5 }],
  holidays: [],
  attendance_audit: [{ id: 1, new_value: '{"a":1}', details: { x: [1, 2] }, n: 2.5 }],
};

test('BK-01 one sheet per table in the server\'s order, after an info sheet; the header is the union of the keys', () => {
  const sheets = backupSheets(DATA, '2026-12-17');
  assert.deepEqual(sheets.map((s) => s.sheet), ['Backup info', 'profiles', 'holidays', 'attendance_audit']);
  const p = sheets[1].rows;
  assert.deepEqual(p[0].map((c) => c.v), ['id', 'emp_code', 'full_name', 'wfh_eligible', 'doj', 'date_of_leaving', 'extra']);
  assert.equal(sheets.every((s) => s.title === false), true);
});

test('BK-02 values are kept as stored: text stays text (leading zeros, a formula-looking name), numbers stay numbers, null is empty, booleans and JSON become text', () => {
  const [, p, , a] = backupSheets(DATA, '2026-12-17');
  assert.deepEqual(p.rows[1].map((c) => c.v), ['a', '0012', 'Asha', 'true', '2020-04-03', '', '']);
  assert.deepEqual(p.rows[2].map((c) => c.v), ['b', '7', '=SUM(A1)', '', '', '', 5]);
  assert.deepEqual(a.rows[1].map((c) => c.v), [1, '{"a":1}', '{"x":[1,2]}', 2.5]);
});

test('BK-03 the info sheet gives the day and the row count of every table; an empty table shows a note, not a blank sheet', () => {
  const [info, , h] = backupSheets(DATA, '2026-12-17');
  const text = info.rows.map((r) => r.map((c) => c.v).join('|')).join('\n');
  assert.match(text, /2026-12-17/);
  assert.match(text, /profiles\|2/);
  assert.match(text, /holidays\|0/);
  assert.equal(h.rows[0][0].v, '(no rows)');
});

test('BK-04 a cell over the Excel limit is cut so the file stays valid', () => {
  const [, s] = backupSheets({ t: [{ big: 'x'.repeat(40000) }] }, '2026-12-17');
  assert.equal(s.rows[1][0].v.length, 32000);
});

test('BK-05 the finished file is one valid workbook that reads back with every sheet\'s data (first sheet read by our reader)', async () => {
  const bytes = backupFile(DATA, '2026-12-17');
  const { rows } = await readXlsx(bytes);
  assert.equal(rows[0][0], 'IPPE attendance backup');
  const names = Buffer.from(bytes).toString('latin1');
  for (const n of ['Backup info', 'profiles', 'holidays', 'attendance_audit']) assert.ok(names.includes(`name="${n}"`), n);
});

test('BK-06 zone_people (who each zone is for, Spec R1) is exported as its own sheet, listed on the info sheet, and reads back', async () => {
  const data = {
    zones: [{ id: 1, name: 'Site B', scope: 'people' }],
    zone_people: [{ zone_id: 1, person_id: 'a' }, { zone_id: 1, person_id: 'b' }],
  };
  const sheets = backupSheets(data, '2026-12-31');
  assert.deepEqual(sheets.map((s) => s.sheet), ['Backup info', 'zones', 'zone_people']);
  assert.deepEqual(sheets[2].rows[0].map((c) => c.v), ['zone_id', 'person_id']);
  assert.equal(sheets[2].rows.length, 3, 'a header and two people');
  assert.ok(sheets[0].rows.some((r) => r[0].v === 'zone_people' && r[1].v === 2), 'the info sheet counts its rows');
  const bytes = backupFile(data, '2026-12-31');
  await readXlsx(bytes); // a valid workbook
  assert.ok(Buffer.from(bytes).toString('latin1').includes('name="zone_people"'));
});
