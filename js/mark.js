// Mark attendance: one day, one row per employee. Supervisor: own team, no WFH. HR: everyone, can clear a day.
import { rpc, state } from './api.js';
import { $, el, run, say, fail, fill, off, on, stamp, today, addDays, isDate, fmtDate, weekday } from './dom.js';
import { isSunday } from './report.js';

const fresh = stamp();
const rows = new Map(); // employee id -> { id, p, orig: { status, note }, sel, note, tr }
let loaded = ''; // date the grid currently shows
const isHr = () => state.me.role === 'hr';
const changed = (r) => r.sel.value !== r.orig.status || r.note.value.trim() !== r.orig.note;
const dirty = () => [...rows.values()].some(changed);

export function init() {
  const date = $('#mark-date');
  loaded = date.value = today();
  // HR: the server accepts today +/- 366 days. Supervisor: only the last 7 days (date_locked otherwise).
  date.min = addDays(today(), isHr() ? -366 : -7);
  date.max = isHr() ? addDays(today(), 366) : today();
  date.addEventListener('change', () => {
    if (dirty() && !confirm('Discard unsaved changes?')) date.value = loaded;
    else load();
  });
  $('#mark-filters').hidden = !isHr();
  $('#mark-dept').addEventListener('change', filter);
  $('#mark-q').addEventListener('input', filter);
  on($('#mark-allp'), markAllP);
  on($('#mark-save'), save);
  addEventListener('beforeunload', (e) => {
    if (dirty()) e.preventDefault();
  });
}

// Leaving the section keeps unsaved edits; coming back never overwrites them.
export const show = () => (dirty() ? undefined : load());

async function load() {
  const date = $('#mark-date').value;
  if (!isDate(date)) return fail('Pick a date.');
  // min/max do not stop a typed date, so check here too.
  if (!isHr() && (date < $('#mark-date').min || date > $('#mark-date').max)) return fail({ code: 'date_locked' });
  const ok = fresh();
  const data = await run(() => rpc('get_attendance', { p_from: date, p_to: date }), $('#sec-mark'));
  if (!data || !ok()) return;
  loaded = date;
  build(date, new Map(data.map((r) => [r.employee_id, r])));
}

function statusOptions(p, current) {
  const ok = state.codes.filter((c) => c.active && (c.code !== 'WFH' || (isHr() && p.wfh_eligible)));
  const items = ok.map((c) => [c.code, `${c.code} – ${c.label}`]);
  // A saved value must stay selectable even if its code is inactive or not allowed for this viewer. Re-picking it sends nothing.
  if (current && !ok.some((c) => c.code === current)) items.push([current, `${current} – ${state.codeOf.get(current)?.label ?? ''}`]);
  if (isHr() || !current) items.unshift(['', 'Not marked']); // only HR may clear a saved day
  return items;
}

function build(date, recs) {
  const me = state.me;
  const team = state.profiles.filter((p) => p.active && (isHr() || (p.supervisor_id === me.id && p.id !== me.id)));
  const sunday = isSunday(date);
  const prefill = sunday && state.codeOf.get('HOL')?.active; // blank Sunday rows default to HOL
  rows.clear();

  const depts = [...new Set(team.map((p) => p.department).filter(Boolean))].sort();
  fill($('#mark-dept'), [['', 'All departments'], ...depts.map((d) => [d, d])], $('#mark-dept').value);

  for (const p of team) {
    const rec = recs.get(p.id);
    const orig = { status: rec?.status ?? '', note: rec?.note ?? '' };
    const sel = el('select', { 'aria-label': `Status for ${p.full_name}` });
    fill(sel, statusOptions(p, orig.status), orig.status || (prefill ? 'HOL' : ''));
    // Saving a note re-sends the status, and a supervisor may never send WFH: such a row can only be changed by switching its status.
    const note = el('input', { type: 'text', maxlength: 500, value: orig.note, autocomplete: 'off', readOnly: !isHr() && orig.status === 'WFH', 'aria-label': `Note for ${p.full_name}` });
    const tr = el(
      'tr',
      {},
      el('th', { scope: 'row' }, el('span', { class: 'nm' }, p.full_name), el('span', { class: 'sub' }, [p.emp_code, p.department].filter(Boolean).join(' · '))),
      el('td', { class: 'stack' }, sel, note), // one stacked cell: a separate Note column falls off a 375px screen
    );
    const r = { id: p.id, p, orig, sel, note, tr };
    for (const c of [sel, note]) c.addEventListener('input', () => touch(r));
    rows.set(p.id, r);
    tr.classList.toggle('changed', changed(r));
  }

  $('#mark-table caption').textContent = `${weekday(date)}, ${fmtDate(date)}`;
  $('#mark-hint').textContent = sunday
    ? 'Sunday: blank rows default to HOL. Mark P or OD for people who worked; each earns one comp-off day.'
    : team.length
      ? ''
      : isHr()
        ? 'No active employees yet. Add people under People.'
        : 'No active employees are assigned to you. Ask HR to assign your team.';
  $('#mark-table tbody').replaceChildren(...[...rows.values()].map((r) => r.tr));
  filter();
  refresh();
}

function touch(r) {
  r.tr.classList.toggle('changed', changed(r));
  refresh();
}

function refresh() {
  const n = [...rows.values()].filter(changed).length;
  $('#mark-save').textContent = n ? `Save ${n} change${n > 1 ? 's' : ''}` : 'Save';
  off($('#mark-save'), !n);
}

function filter() {
  const dept = $('#mark-dept').value;
  const q = $('#mark-q').value.trim().toLowerCase();
  let shown = 0;
  for (const r of rows.values()) {
    const hit = (!dept || r.p.department === dept) && (!q || `${r.p.full_name} ${r.p.emp_code}`.toLowerCase().includes(q));
    r.tr.hidden = !hit;
    shown += hit;
  }
  $('#mark-count').textContent = `Showing ${shown} of ${rows.size} employees.`;
}

// Fills blank rows that are on screen; never touches a row that already has a status.
function markAllP() {
  let n = 0;
  for (const r of rows.values()) {
    if (r.tr.hidden || r.sel.value || ![...r.sel.options].some((o) => o.value === 'P')) continue;
    r.sel.value = 'P';
    touch(r);
    n++;
  }
  say(n ? `Filled ${n} blank rows with P. Review, then save.` : 'No blank rows to fill.');
}

async function save() {
  const changes = [...rows.values()].filter(changed);
  if (!changes.length) return say('No changes to save.');
  const orphan = changes.find((r) => !r.sel.value && !r.orig.status); // a note with no status has nothing to attach to
  if (orphan) {
    orphan.sel.focus();
    return fail(`Choose a status for ${orphan.p.full_name} or clear the note.`);
  }
  const p_rows = changes.map((r) => ({ employee_id: r.id, status: r.sel.value || null, note: r.note.value.trim() || null }));
  const clearing = p_rows.filter((r) => !r.status).length;
  if (clearing && !confirm(`Remove the saved status of ${clearing} employee${clearing > 1 ? 's' : ''} for this day?`)) return;

  const date = loaded;
  const res = await run(() => rpc('save_day', { p_date: date, p_rows }), $('#mark-save'));
  if (!res) return;
  await load(); // show what the server now holds
  say(`Saved ${res.saved} change${res.saved === 1 ? '' : 's'}${res.deleted ? `, removed ${res.deleted}` : ''} for ${fmtDate(date)}.`);
}
