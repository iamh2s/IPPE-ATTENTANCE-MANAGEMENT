// Reports (HR): one row per employee for a month, a column per status code, present total, all-time comp-off balance.
import { rpc, state } from './api.js';
import { $, el, chip, emptyRow, run, say, fail, fill, onExport, download, stamp, today, monthRange, monthName, isMonth } from './dom.js';
import { summarizeMonth, toCsv } from './report.js';

const fresh = stamp();
let data = null; // { ym, byEmp: Map(employee id -> records), used: Set(status), comp: Map(employee id -> comp-off) }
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
  onExport($('#rep-pdf'), () => window.print());
}

export async function show() {
  const ym = $('#rep-month').value;
  if (!isMonth(ym)) return fail('Enter a month as YYYY-MM.');
  const [p_from, p_to] = monthRange(ym);
  const ok = fresh();
  const res = await run(() => Promise.all([rpc('get_attendance', { p_from, p_to }), rpc('get_comp_off')]), $('#sec-reports'));
  if (!res || !ok()) return;
  const byEmp = new Map();
  for (const r of res[0]) byEmp.set(r.employee_id, [...(byEmp.get(r.employee_id) ?? []), r]);
  data = { ym, byEmp, used: new Set(res[0].map((r) => r.status)), comp: new Map(res[1].map((c) => [c.employee_id, c])) };
  const depts = [...new Set(state.profiles.map((p) => p.department).filter(Boolean))].sort();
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
    .map((p) => ({ p, s: summarizeMonth(data.byEmp.get(p.id) ?? [], state.codes), balance: data.comp.get(p.id)?.balance ?? 0 }));
  const cols = state.codes.filter((c) => c.active || data.used.has(c.code));
  view = { cols, list };

  $('#rep-table caption').textContent = `Monthly report, ${monthName(data.ym)}${dept ? `, ${dept}` : ''}`;
  const th = (t, cls) => el('th', { scope: 'col', class: cls }, t);
  $('#rep-table thead').replaceChildren(
    el('tr', {}, th('Name'), th('Code'), th('Department'), ...cols.map((c) => th(chip(c.code, c), 'num')), th('Present days', 'num'), th('Days marked', 'num'), th('Comp-off balance', 'num')),
  );
  const colCount = 6 + cols.length;
  $('#rep-table tbody').replaceChildren(
    ...(list.length ? [] : [emptyRow(colCount, 'No employees match these filters.')]),
    ...list.map(({ p, s, balance }) =>
      el(
        'tr',
        { class: p.active ? '' : 'off' },
        el('th', { scope: 'row' }, p.full_name),
        el('td', {}, p.emp_code),
        el('td', {}, p.department ?? ''),
        ...cols.map((c) => el('td', { class: 'num' }, String(s.counts[c.code] ?? 0))),
        el('td', { class: 'num' }, String(s.present)),
        el('td', { class: 'num' }, String(s.marked)),
        el('td', { class: 'num' }, String(balance)),
      ),
    ),
  );
  $('#rep-legend').replaceChildren(...cols.map((c) => el('li', {}, chip(c.code, c), ` ${c.label}`)));
}

function exportCsv() {
  if (!view.list.length) return say('Nothing to export.', 'info');
  const codeCols = view.cols.map((c) => c.code);
  const rows = view.list.map(({ p, s, balance }) => ({
    emp_code: p.emp_code,
    full_name: p.full_name,
    department: p.department,
    month: data.ym,
    ...Object.fromEntries(codeCols.map((c) => [c, s.counts[c] ?? 0])),
    present_days: s.present,
    days_marked: s.marked,
    comp_off_balance: balance,
  }));
  const name = `report-${data.ym}.csv`;
  download(name, toCsv(rows, ['emp_code', 'full_name', 'department', 'month', ...codeCols, 'present_days', 'days_marked', 'comp_off_balance']));
  say(`Downloaded ${name}.`);
}
