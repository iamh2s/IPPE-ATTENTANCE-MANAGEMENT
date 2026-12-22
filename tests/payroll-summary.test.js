import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payrollRows } from '../js/payroll-summary.js';
import { isSunday } from '../js/report.js';
import { setWorkRules } from '../js/hours.js';

// India is UTC+5:30, so an offset-stamped string is the India clock time.
const at = (day, hm) => `${day}T${hm}:00+05:30`;

const CODES = [
  { code: 'P', present_value: 1, is_comp_off: false },
  { code: 'A', present_value: 0, is_comp_off: false },
  { code: 'OD', present_value: 1, is_comp_off: false },
  { code: 'WFH', present_value: 1, is_comp_off: false },
  { code: 'CL', present_value: 0, is_comp_off: false },
  { code: 'SL', present_value: 0, is_comp_off: false },
  { code: 'HL', present_value: 0.5, is_comp_off: false },
  { code: 'PERM', present_value: 1, is_comp_off: false },
  { code: 'LOP', present_value: 0, is_comp_off: false },
  { code: 'CO', present_value: 0, is_comp_off: true },
  { code: 'HOL', present_value: 0, is_comp_off: false },
  { code: 'XYZ', present_value: 1, is_comp_off: false },
];
const PERSON = { id: 'e1', emp_code: 'E1', full_name: 'Asha', department: 'Ops' };
const NOBODY = { id: 'e2', emp_code: 'E2', full_name: 'Ravi', department: null };
const mark = (day, status) => ({ employee_id: 'e1', att_date: day, status });

test('each status lands in its column; HL is half a day, PERM and LOP are their own', () => {
  setWorkRules([]);
  const attendance = [
    mark('2026-12-01', 'P'), mark('2026-12-02', 'OD'), mark('2026-12-03', 'WFH'), mark('2026-12-04', 'A'),
    mark('2026-12-05', 'CL'), mark('2026-12-07', 'SL'), mark('2026-12-08', 'HL'), mark('2026-12-09', 'PERM'),
    mark('2026-12-10', 'LOP'), mark('2026-12-11', 'HOL'), mark('2026-12-12', 'XYZ'),
  ];
  const [r] = payrollRows({ people: [PERSON], attendance, checkins: [], codes: CODES });
  assert.deepEqual(
    { present: r.present, absent: r.absent, CL: r.CL, SL: r.SL, HL: r.HL, PERM: r.PERM, LOP: r.LOP, HOL: r.HOL, other: r.other },
    { present: 3, absent: 1, CL: 1, SL: 1, HL: 0.5, PERM: 1, LOP: 1, HOL: 1, other: 1 },
  );
});

test('a Sunday worked earns comp-off, and a comp-off day uses one', () => {
  setWorkRules([]);
  assert.equal(isSunday('2026-12-06'), true, 'fixture: 6 Dec 2026 is a Sunday');
  const attendance = [mark('2026-12-06', 'P'), mark('2026-12-13', 'CO')];
  const [r] = payrollRows({ people: [PERSON], attendance, checkins: [], codes: CODES });
  assert.deepEqual({ sundays: r.sundays, compEarned: r.compEarned, compUsed: r.compUsed, compBalance: r.compBalance }, { sundays: 1, compEarned: 1, compUsed: 1, compBalance: 0 });
});

test('working a holiday earns comp-off like a Sunday', () => {
  setWorkRules([]);
  const attendance = [mark('2026-12-25', 'P')];
  const [r] = payrollRows({ people: [PERSON], attendance, checkins: [], codes: CODES, holidays: new Set(['2026-12-25']) });
  assert.deepEqual({ holidaysWorked: r.holidaysWorked, compEarned: r.compEarned }, { holidaysWorked: 1, compEarned: 1 });
});

test('late days and hours: a day with no check-out counts no hours but still counts as late; auto check-out gives no overtime', () => {
  setWorkRules([]);
  const checkins = [
    { employee_id: 'e1', att_date: '2026-12-01', check_in: at('2026-12-01', '09:00'), check_out: at('2026-12-01', '18:00'), lunch_start: at('2026-12-01', '13:00'), lunch_end: at('2026-12-01', '14:00') },
    { employee_id: 'e1', att_date: '2026-12-02', check_in: at('2026-12-02', '09:30') },
    { employee_id: 'e1', att_date: '2026-12-03', check_in: at('2026-12-03', '09:00'), check_out: at('2026-12-03', '18:30'), lunch_start: at('2026-12-03', '13:00'), lunch_end: at('2026-12-03', '14:00') },
    { employee_id: 'e1', att_date: '2026-12-04', check_in: at('2026-12-04', '09:00'), check_out: at('2026-12-04', '18:30'), auto_out: true },
  ];
  const [r] = payrollRows({ people: [PERSON], attendance: [], checkins, codes: CODES });
  assert.deepEqual({ late: r.late, hours: r.hours, overtime: r.overtime }, { late: 1, hours: 26, overtime: 0.5 });
});

test('a person with no rows gets zeros, and other people are not mixed in', () => {
  setWorkRules([]);
  const attendance = [mark('2026-12-01', 'P')];
  const [a, b] = payrollRows({ people: [PERSON, NOBODY], attendance, checkins: [], codes: CODES });
  assert.equal(a.present, 1);
  assert.deepEqual({ present: b.present, absent: b.absent, compEarned: b.compEarned, hours: b.hours, overtime: b.overtime, late: b.late, department: b.department }, { present: 0, absent: 0, compEarned: 0, hours: 0, overtime: 0, late: 0, department: '' });
});

test('PS-perm the 3rd and later permission cost half a day each, the same rule as History; two or fewer cost nothing', () => {
  setWorkRules([]);
  const run = (days) => payrollRows({ people: [PERSON], attendance: days.map((d) => mark(d, 'PERM')), checkins: [], codes: CODES })[0];
  assert.equal(run([]).permDeducted, 0);
  assert.equal(run(['2026-12-01', '2026-12-02']).permDeducted, 0, 'two are free');
  assert.equal(run(['2026-12-01', '2026-12-02', '2026-12-03']).permDeducted, 0.5, 'the 3rd costs half a day');
  assert.equal(run(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']).permDeducted, 1.5);
});

test('PS-col the Payroll screen and its Excel file show the permission deduction next to Permission', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/payroll.js', import.meta.url), 'utf8');
  assert.match(src, /\['Permission', 'PERM'\], \['Permission deduction \(days\)', 'permDeducted'\]/);
});
