// Payroll summary (HR): one row per person for a month, on screen and as an Excel file. Counts come from payroll-summary.js. Spec: docs/specs/J-payroll.md.
import { rpc, state } from './api.js';
import { $, el, emptyRow, run, say, fail, onExport, downloadXlsx, stamp, monthRange, monthName, isMonth, today } from './dom.js';
import { payrollRows } from './payroll-summary.js';
import { STYLES } from './grid.js';
import { toXlsx } from './xlsx.js';

const fresh = stamp();
let view = { ym: '', list: [] };

// One place for the column order: the screen and the Excel file both use it.
const COLS = [
  ['Employee Code', 'emp_code', 'mid'], ['Employee Name', 'full_name', 'text'], ['Department', 'department', 'text'],
  ['Present days', 'present'], ['Absent', 'absent'], ['Casual leave', 'CL'], ['Sick leave', 'SL'], ['Half-day leave (0.5 each)', 'HL'],
  ['Permission', 'PERM'], ['Permission deduction (days)', 'permDeducted'], ['Loss of pay', 'LOP'], ['Holidays', 'HOL'], ['Other codes', 'other'], ['Sundays worked', 'sundays'],
  ['Holidays worked', 'holidaysWorked'], ['Comp-off earned', 'compEarned'], ['Comp-off used', 'compUsed'], ['Comp-off balance', 'compBalance'],
  ['Late', 'late'], ['1 h late', 'hourLate'], ['Late cut (days)', 'lateCut'], ['Total deducted (days)', 'totalDeducted'], ['Hours worked', 'hours'], ['Overtime hours', 'overtime'],
];

export function init() {
  $('#pay-month').value = today().slice(0, 7);
  $('#pay-month').addEventListener('change', show);
  onExport($('#pay-xlsx'), exportXlsx);
}

export async function show() {
  const ym = $('#pay-month').value;
  if (!isMonth(ym)) return fail({ code: 'invalid_input' });
  const [p_from, p_to] = monthRange(ym);
  const ok = fresh();
  const res = await run(() => Promise.all([rpc('get_attendance', { p_from, p_to }), rpc('get_checkins', { p_from, p_to })]), $('#sec-payroll'));
  if (!res || !ok()) return;
  const [attendance, checkins] = res;
  // Inactive people appear only when they have rows this month.
  const withRows = new Set(attendance.map((r) => r.employee_id));
  const people = state.profiles.filter((p) => p.active || withRows.has(p.id));
  view = { ym, list: payrollRows({ people, attendance, checkins, codes: state.codes, holidays: state.holidays ?? new Set() }) };
  render();
}

function render() {
  $('#pay-table caption').textContent = `Payroll summary, ${monthName(view.ym)}`;
  $('#pay-table thead').replaceChildren(el('tr', {}, ...COLS.map(([t], i) => el('th', { scope: 'col', class: i < 3 ? '' : 'num' }, t))));
  $('#pay-table tbody').replaceChildren(
    ...(view.list.length ? [] : [emptyRow(COLS.length, 'No employees to show for this month.')]),
    ...view.list.map((r) =>
      el(
        'tr',
        {},
        el('td', {}, r.emp_code),
        el('th', { scope: 'row' }, r.full_name),
        el('td', {}, r.department),
        ...COLS.slice(3).map(([, k]) => el('td', { class: 'num' }, String(r[k]))),
      ),
    ),
  );
}

function exportXlsx() {
  if (!view.list.length) return say('Nothing to export.', 'info');
  const name = `payroll-${view.ym}.xlsx`;
  const rows = [
    [{ v: `PAYROLL SUMMARY - ${monthName(view.ym).toUpperCase()}`, s: 'title' }],
    COLS.map(([t]) => ({ v: t, s: 'head' })),
    ...view.list.map((r) => COLS.map(([, k, s]) => ({ v: r[k], s: s ?? 'mid' }))),
  ];
  downloadXlsx(name, toXlsx({ rows, styles: STYLES, widths: [14, 26, 18, ...COLS.slice(3).map(() => 12)], freeze: [3, 2], sheet: 'PAYROLL' }));
  say(`Downloaded ${name}.`);
}
