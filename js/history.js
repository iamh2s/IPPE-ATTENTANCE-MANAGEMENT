// Attendance history (slice Q, read-only): every day of one person, or of everyone the signed-in user may see, with the person's header,
// a month-by-month summary, filters and exports. The server decides who is visible (get_history); the rules and sums are in history-rules.js.
import { rpc, state } from './api.js';
import { filterNames } from './departments-rules.js';
import { $, el, fill, run, say, fail, emptyRow, onExport, download, downloadXlsx, stamp, today, addDays, fmtDate, chip, family, monthName, ROLES, positionBits } from './dom.js';
import { pinsMap } from './map.js';
import { accuracyText } from './geo.js';
import { toCsv } from './report.js';
import { toXlsx } from './xlsx.js';
import { STYLES } from './grid.js';
import { fmtHours } from './hours.js';
import { tenureBadge } from './tenure.js';
import { balanceDetail } from './balance-rules.js';
import { presetRange, twelveMonthsFrom, chunks, historyRows, monthSummary, monthEdges, permCounts, lateCutDays, cutText, filterRows, dayFraction } from './history-rules.js';

const fresh = stamp();
const SHOW_MAX = 1500; // rows drawn at once; the downloads hold all of them
const EVERYONE_DAYS = 31; // everyone on screen: one month
// everyone in an export: up to 12 calendar months, read a month at a time
let view = { person: '', from: '', to: '', people: [], days: [], rows: [], balance: null, note: '' };

const hr = () => state.me.role === 'hr';
const canMap = () => state.me.role !== 'employee'; // the server sends positions to HR and to a supervisor's own team only; the map is for them
const yes = (b) => (b ? 'Yes' : 'No');
const hours = (min) => (min === null ? '' : fmtHours(min));
const decimal = (min) => (min === null ? '' : Math.round((min / 60) * 100) / 100);
const filters = () => ({ q: $('#hist-q').value, department: $('#hist-dept').value, worker: $('#hist-worker').value, status: $('#hist-status').value });

export function init() {
  $('#hist-form').addEventListener('submit', (ev) => (ev.preventDefault(), load()));
  $('#hist-range').addEventListener('change', syncDates);
  for (const id of ['#hist-q', '#hist-dept', '#hist-worker', '#hist-status']) $(id).addEventListener('input', render);
  onExport($('#hist-xlsx'), () => exportFile('xlsx'));
  onExport($('#hist-csv'), () => exportFile('csv'));
  onExport($('#hist-pdf'), () => window.print());
}

export async function show() {
  const me = state.me;
  const people = [...state.profiles].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const keep = $('#hist-person').value;
  fill($('#hist-person'), [...(me.role === 'employee' ? [] : [['', 'Everyone I can see']]), ...people.map((p) => [p.id, `${p.full_name} (${p.emp_code ?? ''})`])], keep || (me.role === 'employee' ? me.id : ''));
  fill($('#hist-dept'), [['', 'All departments'], ...filterNames(state.departments, people).map((d) => [d, d])], $('#hist-dept').value);
  fill($('#hist-status'), [['', 'All statuses'], ['-', 'No record ( - )'], ...state.codes.map((c) => [c.code, `${c.label} (${c.code})`])], $('#hist-status').value);
  $('#hist-note').textContent = `One person: any range, up to all time. Everyone: one month at a time on screen (${EVERYONE_DAYS} days), up to 12 months in a download.`;
  syncDates();
  await load();
}

// ---- the map of saved check-in positions (Spec O8): loaded the first time a row in view has one, never for an employee ----
let mapReady = null;
let zonesDrawn = false;
let drawn = 0;
const ready = () => (mapReady ??= pinsMap($('#hist-map')).catch((e) => ((mapReady = null), Promise.reject(e))));
const keyOf = (r) => `${r.id}|${r.date}`;
const hasPlace = (r) => Number.isFinite(r.inLat) && Number.isFinite(r.inLng);
const pinLabel = (r) => [r.name, fmtDate(r.date), r.checkIn, accuracyText(r.inAcc)].filter(Boolean).join(', ');

async function drawMap(rows) {
  const host = $('#hist-map');
  const pins = canMap() ? rows.filter(hasPlace).map((r) => ({ key: keyOf(r), lat: r.inLat, lng: r.inLng, label: pinLabel(r) })) : [];
  const mine = ++drawn;
  host.hidden = pins.length === 0;
  if (!pins.length) return;
  try {
    const map = await ready();
    if (mine !== drawn) return; // a newer list is on its way
    $('#hist-map-note').textContent = '';
    map.resize();
    map.pins(pins);
    if (!zonesDrawn) {
      const zones = await rpc('get_zones').catch(() => null); // context only: no zones, still pins
      if (zones) (map.zones(zones), (zonesDrawn = true));
    }
  } catch {
    host.hidden = true;
    $('#hist-map-note').textContent = 'The map could not be loaded. The Google Maps links still work.';
  }
}

async function showOnMap(r) {
  try {
    const map = await ready();
    $('#hist-map').hidden = false;
    map.resize();
    if (map.show(keyOf(r))) say(`Showing ${r.name}, ${fmtDate(r.date)} on the map.`);
  } catch {
    fail('The map could not be loaded. Use "View on Google Maps" instead.');
  }
}

// A named range fills the dates; "Choose dates" lets the person type them.
function syncDates() {
  const kind = $('#hist-range').value;
  const custom = kind === 'custom';
  $('#hist-from').disabled = $('#hist-to').disabled = !custom;
  if (custom) return;
  const [from, to] = presetRange(kind, today(), state.byId.get($('#hist-person').value)?.doj);
  $('#hist-from').value = from;
  $('#hist-to').value = to;
}

// Reads a range from the server in the pieces it allows and joins them.
async function readRange(person, from, to, by) {
  const people = new Map();
  const days = [];
  for (const [a, b] of chunks(from, to, by)) {
    const res = await rpc('get_history', { p_from: a, p_to: b, p_person: person || null });
    for (const p of res.people) people.set(p.id, p);
    days.push(...res.days);
  }
  return { people: [...people.values()], days };
}

// The 3rd permission and the 3rd late of a calendar month cost half a day however the dates cut the month, so the months at the edges are read whole (up to today).
// `all` are the unfiltered rows of from..to.
async function monthPerms(person, from, to, all, by) {
  const extra = [];
  for (const [a, b] of monthEdges(from, to, today())) extra.push(...historyRows({ ...(await readRange(person, a, b, by)), from: a, to: b, today: today(), holidays: state.holidays }));
  const whole = [...all, ...extra];
  return { perms: permCounts(whole), cuts: lateCutDays(whole) };
}

function dates() {
  const person = $('#hist-person').value;
  if ($('#hist-range').value !== 'custom') syncDates(); // "all time" depends on the person
  let from = $('#hist-from').value;
  let to = $('#hist-to').value;
  if (!from || !to) return fail('Choose both dates.');
  if (to > today()) to = today();
  if (from > to) return fail('The first date must be on or before the last date.');
  let note = '';
  if (!person && (Date.parse(to) - Date.parse(from)) / 864e5 + 1 > EVERYONE_DAYS) {
    from = addDays(to, -(EVERYONE_DAYS - 1));
    note = `Everyone is shown one month at a time: ${fmtDate(from)} to ${fmtDate(to)}. Pick one person to see a longer range, or download for up to 12 months.`;
  }
  return { person, from, to, note, asked: $('#hist-from').value };
}

async function load() {
  const d = dates();
  if (!d) return;
  const ok = fresh();
  const res = await run(
    () => Promise.all([readRange(d.person, d.from, d.to, d.person ? 'year' : 'month').then(async (r) => ({ ...r, ...(await monthPerms(d.person, d.from, d.to, historyRows({ ...r, from: d.from, to: d.to, today: today(), holidays: state.holidays }), d.person ? 'year' : 'month')) })), d.person ? rpc('get_leave_balance', { p_employee: d.person }).then((b) => b?.[0] ?? null, () => null) : null]),
    $('#sec-history'),
  );
  if (!res || !ok()) return;
  view = { ...d, ...res[0], rows: [], balance: res[1], note: d.note };
  view.rows = historyRows({ ...res[0], from: d.from, to: d.to, today: today(), holidays: state.holidays });
  render();
}

const cell = (...kids) => el('td', {}, ...kids);

function header() {
  const p = view.person && view.people.find((x) => x.id === view.person);
  $('#hist-head').hidden = !p;
  if (!p) return;
  $('#hist-name').textContent = p.full_name;
  const info = [
    ['Employee code', p.emp_code], ['Department', p.department], ['Type of work', p.worker_type === 'labour' ? 'Labour' : 'Admin'], ['Role', ROLES[p.role]],
    ['Supervisor', p.supervisor_name], ['Date of joining', p.doj && fmtDate(p.doj)], ['Date of leaving', p.date_of_leaving && fmtDate(p.date_of_leaving)],
    ['Phone', p.phone], ['Working from home allowed', yes(p.wfh_eligible)], ['Active', yes(p.active)],
  ];
  $('#hist-info').replaceChildren(...info.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v || '-')]));
  $('#hist-tenure').replaceChildren(...[tenureBadge(p.doj, p.date_of_leaving)].filter(Boolean));
  $('#hist-bal').replaceChildren(...(view.balance ? balanceDetail(view.balance, today()).flatMap((l) => [el('dt', {}, l.label), el('dd', { class: l.over ? 'over' : '' }, l.text)]) : []));
}

function render() {
  const list = filterRows(view.rows, filters());
  const every = !view.person;
  const { months, totals } = monthSummary(list, state.codeOf, view.perms, view.cuts);
  header();
  $('#hist-limit').textContent = view.note;

  $('#hist-sum caption').textContent = `Month by month, ${fmtDate(view.from)} to ${fmtDate(view.to)}`;
  const sumRows = every ? months : [...months, ...totals];
  $('#hist-sum tbody').replaceChildren(
    ...(sumRows.length ? [] : [emptyRow(10, 'No marked days in this range.')]),
    ...sumRows.map((s) =>
      el('tr', { class: s.ym === 'Total' ? 'total' : '' }, el('th', { scope: 'row' }, s.name), cell(s.ym === 'Total' ? 'Total' : monthName(s.ym)), ...[s.present, s.leave, s.absent, s.perm, s.late].map((v) => el('td', { class: 'num' }, String(v))), el('td', { class: 'num' }, hours(s.minutes)), el('td', { class: 'num' }, String(s.deducted))),
    ),
  );

  $('#hist-table caption').textContent = `Day by day: ${list.length} rows${list.length > SHOW_MAX ? `, the newest ${SHOW_MAX} shown (download for all)` : ''}`;
  $('#hist-by').hidden = !hr();
  drawMap(list.slice(0, SHOW_MAX));
  $('#hist-table tbody').replaceChildren(
    ...(list.length ? [] : [emptyRow(15, 'No days to show for these filters.')]),
    ...list.slice(0, SHOW_MAX).map((r) =>
      el(
        'tr',
        { class: r.off ? 'sun' : '' },
        el('th', { scope: 'row' }, r.name, el('span', { class: 'muted block' }, r.code)),
        cell(fmtDate(r.date)),
        cell(r.day),
        cell(r.recorded && r.status ? [chip(r.status, state.codeOf.get(r.status)), r.auto ? el('span', { class: 'muted' }, ' Auto') : ''] : el('span', { class: 'muted' }, '-')),
        cell(r.checkIn, r.lateMin ? el('span', { class: 'muted block' }, `Late ${r.lateMin} min`) : '', view.cuts?.has(`${r.id}|${r.date}`) ? el('span', { class: 'block' }, cutText(view.cuts.get(`${r.id}|${r.date}`))) : '', el('span', { class: 'block' }, ...positionBits(r.inLat, r.inLng, r.inAcc, `${r.name}, ${fmtDate(r.date)}`), ...(canMap() && hasPlace(r) ? [' ', el('button', { type: 'button', class: 'btn small', 'aria-label': `Show ${r.name}, ${fmtDate(r.date)} on the map`, onclick: () => showOnMap(r) }, 'Show on map')] : []))),
        cell(r.checkOut),
        cell(r.awayMin ? hours(r.awayMin) : ''),
        cell(hours(r.net)),
        cell(r.lateMin ? String(r.lateMin) : ''),
        cell(r.checkOut ? yes(r.autoOut) : ''),
        cell(r.perm),
        cell(r.note),
        hr() ? cell(r.by) : null,
      ),
    ),
  );
}

// ---- downloads: the same rows as the screen, filtered the same way; everyone is read again, a month at a time, for up to 12 months ----
async function exportData() {
  const f = filters();
  let { people, days, from, to } = view;
  let clipped = false;
  if (!view.person) {
    // the range asked for, not the one month on screen; at most 12 months
    const floor = twelveMonthsFrom(to);
    from = view.asked < floor ? floor : view.asked;
    clipped = view.asked < floor;
    ({ people, days } = await readRange('', from, to, 'month'));
  }
  const all = historyRows({ people, days, from, to, today: today(), holidays: state.holidays });
  const rows = filterRows(all, f);
  const { perms, cuts } = await monthPerms(view.person, from, to, all, view.person ? 'year' : 'month');
  return { people, rows, from, to, clipped, sum: monthSummary(rows, state.codeOf, perms, cuts) };
}

const COLS = ['Person', 'Code', 'Date', 'Day', 'Status', 'Check-in', 'Check-out', 'Switched off (hours)', 'Hours worked', 'Late minutes', 'Auto check-out', 'Permission', 'Note', 'Auto mark'];

async function exportFile(kind) {
  const ok = fresh();
  const data = await run(exportData, $('#sec-history'));
  if (!data || !ok()) return;
  if (!data.rows.length) return say('Nothing to export.', 'info');
  const who = view.person ? (data.people[0]?.full_name ?? 'person') : 'everyone';
  const base = `attendance-history-${who.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${data.from}-to-${data.to}`;
  const by = hr();
  const cols = by ? [...COLS, 'Marked by'] : COLS;
  if (kind === 'csv') {
    const line = (r) => [r.name, r.code, r.date, r.day, r.recorded ? r.status : '-', r.checkIn, r.checkOut, r.awayMin ? decimal(r.awayMin) : '', decimal(r.net), r.lateMin || '', r.checkOut ? yes(r.autoOut) : '', r.perm, r.note, r.auto ? 'Auto' : '', ...(by ? [r.by] : [])];
    download(`${base}.csv`, toCsv(data.rows.map((r) => Object.fromEntries(line(r).map((v, i) => [cols[i], v]))), cols));
  } else {
    const styles = { ...STYLES, time: { align: 'center', fmt: 'h:mm AM/PM' }, num: { align: 'center', fmt: '0.00' } };
    const t = (iso) => ({ v: dayFraction(iso), s: 'time' });
    const body = data.rows.map((r) => [
      { v: r.name, s: 'text' }, { v: r.code, s: 'mid' }, { v: fmtDate(r.date), s: 'mid' }, { v: r.day, s: 'mid' },
      { v: r.recorded ? r.status : '-', s: STYLES[family(r.status, state.codeOf.get(r.status))] && r.recorded && r.status ? family(r.status, state.codeOf.get(r.status)) : 'mid' },
      t(r.raw.in), t(r.raw.out), { v: r.awayMin ? decimal(r.awayMin) : '', s: 'num' }, { v: decimal(r.net), s: 'num' }, { v: r.lateMin || '', s: 'mid' },
      { v: r.checkOut ? yes(r.autoOut) : '', s: 'mid' }, { v: r.perm, s: 'mid' }, { v: r.note, s: 'text' }, { v: r.auto ? 'Auto' : '', s: 'mid' }, ...(by ? [{ v: r.by, s: 'text' }] : []),
    ]);
    const sumCols = ['Person', 'Month', 'Present', 'Leave', 'Absent', 'Permission', 'Late days', 'Hours worked', 'Days deducted'];
    const sumRows = [...data.sum.months, ...data.sum.totals].map((s) => [{ v: s.name, s: 'text' }, { v: s.ym === 'Total' ? 'Total' : monthName(s.ym), s: 'mid' }, ...[s.present, s.leave, s.absent, s.perm, s.late].map((v) => ({ v, s: 'mid' })), { v: decimal(s.minutes), s: 'num' }, { v: s.deducted, s: 'mid' }]);
    const peopleCols = ['Person', 'Code', 'Department', 'Type of work', 'Role', 'Supervisor', 'Date of joining', 'Date of leaving', 'Phone', 'Working from home', 'Active'];
    const peopleRows = data.people.map((p) => [p.full_name, p.emp_code, p.department, p.worker_type === 'labour' ? 'Labour' : 'Admin', ROLES[p.role], p.supervisor_name, p.doj && fmtDate(p.doj), p.date_of_leaving && fmtDate(p.date_of_leaving), p.phone, yes(p.wfh_eligible), yes(p.active)].map((v) => ({ v: v ?? '', s: 'text' })));
    const head = (c) => c.map((v) => ({ v, s: 'head' }));
    const sheets = [
      { sheet: 'History', rows: [[{ v: `ATTENDANCE HISTORY - ${who.toUpperCase()} - ${fmtDate(data.from)} TO ${fmtDate(data.to)}`, s: 'title' }], head(cols), ...body], widths: [24, 10, 14, 7, 9, 12, 12, 12, 12, 12, 10, 12, 22, 28, 9, 18], freeze: [1, 2] },
      { sheet: 'Monthly summary', rows: [head(sumCols), ...sumRows], widths: [24, 16, 9, 9, 9, 11, 10, 13, 14], freeze: [1, 1], title: false },
      { sheet: 'People', rows: [head(peopleCols), ...peopleRows], widths: [24, 10, 18, 13, 12, 22, 14, 14, 16, 16, 8], freeze: [1, 1], title: false },
    ];
    downloadXlsx(`${base}.xlsx`, toXlsx({ styles, sheets }));
  }
  say(`Downloaded ${base}.${kind}.${data.clipped ? ' Everyone is limited to 12 months: the file starts at the first day of the oldest of the 12 months.' : ''}`);
}
