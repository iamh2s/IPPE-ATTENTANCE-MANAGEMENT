// Reports (HR): one row per employee for a month, a column per status code, present total, all-time comp-off balance.
import { rpc, state } from './api.js';
import { filterNames } from './departments-rules.js';
import { $, el, chip, emptyRow, run, say, fail, fill, onExport, download, downloadXlsx, stamp, today, monthRange, monthName, isMonth } from './dom.js';
import { summarizeMonth, toCsv } from './report.js';
import { buildGrid, gridXlsx, workTotals } from './grid.js';

const fresh = stamp();
let data = null; // { ym, byEmp: Map(employee id -> records), checks: Map(employee id -> get_checkins rows), used: Set(status), comp: Map(employee id -> comp-off) }
let view = { cols: [], list: [] };

export function init() {
  $('#rep-month').value = today().slice(0, 7);
  $('#rep-month').addEventListener('change', show);
  $('#rep-dept').addEventListener('change', () => {
    fillEmployees();
    render();
  });
  $('#rep-emp').addEventListener('change', render);
  onExport($('#rep-csv'), exportCsv);
  onExport($('#rep-xlsx'), exportXlsx);
  onExport($('#rep-pdf'), () => window.print());
}

export async function show() {
  const ym = $('#rep-month').value;
  if (!isMonth(ym)) return fail('Enter a month as YYYY-MM.');
  const [p_from, p_to] = monthRange(ym);
  const ok = fresh();
  const res = await run(
    () => Promise.all([rpc('get_attendance', { p_from, p_to }), rpc('get_comp_off'), rpc('get_checkins', { p_from, p_to })]),
    $('#sec-reports'),
  );
  if (!res || !ok()) return;
  const byEmp = new Map();
  for (const r of res[0]) byEmp.set(r.employee_id, [...(byEmp.get(r.employee_id) ?? []), r]);
  const checks = new Map();
  for (const c of res[2]) checks.set(c.employee_id, [...(checks.get(c.employee_id) ?? []), c]);
  data = { ym, byEmp, checks, used: new Set(res[0].map((r) => r.status)), comp: new Map(res[1].map((c) => [c.employee_id, c])) };
  const depts = filterNames(state.departments, state.profiles);
  fill($('#rep-dept'), [['', 'All departments'], ...depts.map((d) => [d, d])], $('#rep-dept').value);
  fillEmployees();
  render();
}

function fillEmployees() {
  const dept = $('#rep-dept').value;
  const list = state.profiles.filter((p) => !dept || p.department === dept);
  fill($('#rep-emp'), [['', 'All employees'], ...list.map((p) => [p.id, `${p.full_name} (${p.emp_code})`])], $('#rep-emp').value);
}

function render() {
  const dept = $('#rep-dept').value;
  const emp = $('#rep-emp').value;
  // Inactive people only appear when they have records this month.
  const list = state.profiles
    .filter((p) => (p.active || data.byEmp.has(p.id)) && (!dept || p.department === dept) && (!emp || p.id === emp))
    .map((p) => ({ p, s: summarizeMonth(data.byEmp.get(p.id) ?? [], state.codes), w: workTotals(data.checks.get(p.id) ?? [], data.byEmp.get(p.id) ?? []), balance: data.comp.get(p.id)?.balance ?? 0 }));
  const cols = state.codes.filter((c) => c.active || data.used.has(c.code));
  view = { cols, list };

  $('#rep-table caption').textContent = `Monthly report, ${monthName(data.ym)}${dept ? `, ${dept}` : ''}`;
  const th = (t, cls) => el('th', { scope: 'col', class: cls }, t);
  $('#rep-table thead').replaceChildren(
    el('tr', {}, th('Name'), th('Code'), th('Department'), ...cols.map((c) => th(chip(c.code, c), 'num')), th('Present days', 'num'), th('Days marked', 'num'), th('Hours worked', 'num'), th('Late days', 'num'), th('Comp-off balance', 'num')),
  );
  const colCount = 8 + cols.length;
  $('#rep-table tbody').replaceChildren(
    ...(list.length ? [] : [emptyRow(colCount, 'No employees match these filters.')]),
    ...list.map(({ p, s, w, balance }) =>
      el(
        'tr',
        { class: p.active ? '' : 'off' },
        el('th', { scope: 'row' }, p.full_name),
        el('td', {}, p.emp_code),
        el('td', {}, p.department ?? ''),
        ...cols.map((c) => el('td', { class: 'num' }, String(s.counts[c.code] ?? 0))),
        el('td', { class: 'num' }, String(s.present)),
        el('td', { class: 'num' }, String(s.marked)),
        el('td', { class: 'num' }, String(w.hours)),
        el('td', { class: 'num' }, String(w.late)),
        el('td', { class: 'num' }, String(balance)),
      ),
    ),
  );
  $('#rep-legend').replaceChildren(...cols.map((c) => el('li', {}, chip(c.code, c), ` ${c.label}`)));
}

// Book1 layout: a row per employee, a column per day, then totals.
const sheet = () =>
  buildGrid({
    ym: data.ym,
    holidays: state.holidays,
    codes: view.cols, // active codes plus any used this month, as on screen; zero-use codes keep their column
    people: view.list.map(({ p, balance }) => ({ ...p, balance, records: data.byEmp.get(p.id) ?? [], checkins: data.checks.get(p.id) ?? [] })),
  });

function exportCsv() {
  if (!view.list.length) return say('Nothing to export.', 'info');
  const g = sheet();
  const name = `report-${data.ym}.csv`;
  download(name, toCsv(g.csv, g.columns));
  say(`Downloaded ${name}.`);
}

function exportXlsx() {
  if (!view.list.length) return say('Nothing to export.', 'info');
  const name = `report-${data.ym}.xlsx`;
  downloadXlsx(name, gridXlsx(`ATTENDANCE - ${monthName(data.ym).toUpperCase()}`, sheet()));
  say(`Downloaded ${name}.`);
}
