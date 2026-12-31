// Late and absent (HR sees everyone; a supervisor sees their own team): counts per team and per person for one month.
// Two SVG bar charts, no library; the table under each chart holds the same numbers. Counts come from late-rules.js.
import { rpc, state } from './api.js';
import { $, el, emptyRow, run, say, fail, onExport, downloadXlsx, stamp, monthRange, monthName, isMonth, today } from './dom.js';
import { lateReport } from './late-rules.js';
import { STYLES } from './grid.js';
import { toXlsx } from './xlsx.js';

const NS = 'http://www.w3.org/2000/svg';
const LATE = '#b7791f'; // amber: late days
const ABSENT = '#c53030'; // red: absences
const fresh = stamp();
let view = { ym: '', rows: [], teams: [] };

const teamName = (id) => (id ? (state.byId.get(id)?.full_name ?? id) : 'No supervisor');
const svgEl = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text != null) n.textContent = text;
  return n;
};

export function init() {
  $('#late-month').value = today().slice(0, 7);
  $('#late-month').addEventListener('change', show);
  onExport($('#late-xlsx'), exportXlsx);
}

export async function show() {
  const ym = $('#late-month').value;
  if (!isMonth(ym)) return fail({ code: 'invalid_input' });
  const [p_from, p_to] = monthRange(ym);
  const ok = fresh();
  const res = await run(() => Promise.all([rpc('get_attendance', { p_from, p_to }), rpc('get_checkins', { p_from, p_to })]), $('#sec-late'));
  if (!res || !ok()) return;
  // Active people only: the RPCs already limit the rows to what this user may see.
  view = { ym, ...lateReport({ people: state.profiles.filter((p) => p.active), attendance: res[0], checkins: res[1], holidays: state.holidays ?? new Set() }) };
  render();
}

// Horizontal bars: one pair per item (late on top, absences below), values printed at the bar ends.
function chart(svg, title, items) {
  const W = 640;
  const LEFT = 200;
  const ROW = 28;
  const BAR = 9;
  const max = Math.max(1, ...items.flatMap((i) => [i.late, i.absent]));
  const len = (v) => ((W - LEFT - 40) * v) / max;
  const t = svgEl('title', { id: `${svg.id}-t` }, title);
  const d = svgEl('desc', {}, items.length ? `${items.length} rows: late days and absences.` : 'No rows.');
  const bars = items.flatMap((it, i) => {
    const y = i * ROW + 4;
    return [
      svgEl('text', { x: LEFT - 8, y: y + BAR, 'text-anchor': 'end', 'font-size': 13 }, it.label),
      svgEl('rect', { x: LEFT, y, width: len(it.late), height: BAR, fill: LATE }),
      svgEl('text', { x: LEFT + len(it.late) + 4, y: y + BAR, 'font-size': 12 }, `${it.late} late`),
      svgEl('rect', { x: LEFT, y: y + BAR + 2, width: len(it.absent), height: BAR, fill: ABSENT }),
      svgEl('text', { x: LEFT + len(it.absent) + 4, y: y + 2 * BAR + 2, 'font-size': 12 }, `${it.absent} absent`),
    ];
  });
  svg.setAttribute('viewBox', `0 0 ${W} ${Math.max(1, items.length) * ROW + 8}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('aria-labelledby', t.id);
  svg.replaceChildren(t, d, ...bars);
}

function render() {
  const month = monthName(view.ym);
  chart($('#late-team-chart'), `Late days and absences by team, ${month}`, view.teams.map((t) => ({ label: `${teamName(t.team)} (${t.people})`, late: t.late, absent: t.absent })));
  chart($('#late-person-chart'), `Late days and absences by person, ${month}`, view.rows.map((r) => ({ label: r.full_name, late: r.late, absent: r.absent })));

  $('#late-team-table caption').textContent = `Late and absent by team, ${month}`;
  $('#late-team-table thead').replaceChildren(el('tr', {}, el('th', { scope: 'col' }, 'Team'), el('th', { scope: 'col', class: 'num' }, 'People'), el('th', { scope: 'col', class: 'num' }, 'Late'), el('th', { scope: 'col', class: 'num' }, '1 h late'), el('th', { scope: 'col', class: 'num' }, 'Absences')));
  $('#late-team-table tbody').replaceChildren(
    ...(view.teams.length ? [] : [emptyRow(5, 'No people to show.')]),
    ...view.teams.map((t) => el('tr', {}, el('th', { scope: 'row' }, teamName(t.team)), el('td', { class: 'num' }, String(t.people)), el('td', { class: 'num' }, String(t.late)), el('td', { class: 'num' }, String(t.hourLate)), el('td', { class: 'num' }, String(t.absent)))),
  );

  $('#late-person-table caption').textContent = `Late and absent by person, ${month}`;
  $('#late-person-table thead').replaceChildren(el('tr', {}, el('th', { scope: 'col' }, 'Employee'), el('th', { scope: 'col' }, 'Code'), el('th', { scope: 'col' }, 'Team'), el('th', { scope: 'col', class: 'num' }, 'Late'), el('th', { scope: 'col', class: 'num' }, '1 h late'), el('th', { scope: 'col', class: 'num' }, 'Absences')));
  $('#late-person-table tbody').replaceChildren(
    ...(view.rows.length ? [] : [emptyRow(6, 'No people to show.')]),
    ...view.rows.map((r) => el('tr', {}, el('th', { scope: 'row' }, r.full_name), el('td', {}, r.emp_code), el('td', {}, teamName(r.team)), el('td', { class: 'num' }, String(r.late)), el('td', { class: 'num' }, String(r.hourLate)), el('td', { class: 'num' }, String(r.absent)))),
  );
}

function exportXlsx() {
  if (!view.rows.length) return say('Nothing to export.', 'info');
  const name = `late-absent-${view.ym}.xlsx`;
  const head = ['Employee Code', 'Employee Name', 'Team', 'Late', '1 h late', 'Absences'];
  const rows = [
    [{ v: `LATE AND ABSENT - ${monthName(view.ym).toUpperCase()}`, s: 'title' }],
    head.map((v) => ({ v, s: 'head' })),
    ...view.rows.map((r) => [
      { v: r.emp_code, s: 'mid' },
      { v: r.full_name, s: 'text' },
      { v: teamName(r.team), s: 'text' },
      { v: r.late, s: 'mid' },
      { v: r.hourLate, s: 'mid' },
      { v: r.absent, s: 'mid' },
    ]),
  ];
  downloadXlsx(name, toXlsx({ rows, styles: STYLES, widths: [14, 26, 24, 12, 12, 12], freeze: [3, 2], sheet: 'LATE' }));
  say(`Downloaded ${name}.`);
}
