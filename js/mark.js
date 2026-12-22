// Mark attendance: one day, one row per employee. Supervisor: own team, only P, A and OD. HR: everyone, can clear a day.
import { rpc, state } from './api.js';
import { filterNames } from './departments-rules.js';
import { $, el, run, say, fail, fill, off, on, stamp, today, addDays, isDate, fmtDate, weekday, family, FAMILIES } from './dom.js';
import { isOffDay, holidayName } from './holidays-rules.js';
import { markableCodes } from './mark-rules.js';
import { invalidate } from './dashboard.js';
import { ending } from './session.js';

const fresh = stamp();
const rows = new Map(); // employee id -> { id, p, orig: { status, note }, sel, note, li }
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
  // One listener for the whole list: 120 people would otherwise carry 240.
  $('#mark-list').addEventListener('input', (ev) => {
    const r = rows.get(ev.target.closest('li')?.dataset.id);
    if (r) {
      paint(r);
      refresh();
    }
  });
  on($('#mark-allp'), markAllP);
  on($('#mark-save'), save);
  // Closing or reloading the tab with unsaved edits asks first. Switching sections keeps the edits (see show()).
  addEventListener('beforeunload', (e) => {
    if (dirty() && !ending) e.preventDefault(); // a timeout sign-out is never blocked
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
  const ok = markableCodes(state.codes, { hr: isHr(), wfhEligible: p.wfh_eligible });
  const items = ok.map((c) => [c.code, `${c.code} – ${c.label}`]);
  // A saved value must stay selectable even if its code is inactive or not allowed for this viewer. Re-picking it sends nothing.
  if (current && !ok.some((c) => c.code === current)) items.push([current, `${current} – ${state.codeOf.get(current)?.label ?? ''}`]);
  if (isHr() || !current) items.unshift(['', 'Not marked']); // only HR may clear a saved day
  return items;
}

function build(date, recs) {
  const me = state.me;
  const team = state.profiles.filter((p) => p.active && p.id !== me.id && (isHr() || p.supervisor_id === me.id)); // never the caller's own row: the server refuses it, and one such row fails the whole save
  const sunday = isOffDay(date, state.holidays); // a Sunday or a company holiday
  const locked = !isHr() && sunday; // a supervisor may not change a Sunday or a company holiday (the server refuses it too)
  rows.clear();

  const depts = filterNames(state.departments, team);
  fill($('#mark-dept'), [['', 'All departments'], ...depts.map((d) => [d, d])], $('#mark-dept').value);

  for (const p of team) {
    const rec = recs.get(p.id);
    const orig = { status: rec?.status ?? '', note: rec?.note ?? '' };
    const sel = el('select', { 'aria-label': `Status for ${p.full_name}`, disabled: locked });
    fill(sel, statusOptions(p, orig.status), orig.status);
    // Saving a note re-sends the status, and a supervisor may never send WFH: such a row can only be changed by switching its status.
    const note = el('input', { type: 'text', maxlength: 500, value: orig.note, placeholder: 'Note (optional)', autocomplete: 'off', readOnly: locked || (!isHr() && orig.status === 'WFH'), 'aria-label': `Note for ${p.full_name}` });
    const li = el(
      'li',
      { class: 'person', 'data-id': p.id },
      el('div', { class: 'who' }, el('span', { class: 'nm' }, p.full_name), el('span', { class: 'flag' }, 'Unsaved'), el('span', { class: 'sub' }, [p.emp_code, p.department].filter(Boolean).join(' · '))),
      sel,
      note,
    );
    const r = { id: p.id, p, orig, sel, note, li };
    rows.set(p.id, r);
    paint(r);
  }

  $('#mark-allp').hidden = sunday; // one click must never give everyone comp-off; HR changes one person at a time
  $('#mark-day').textContent = `${weekday(date)}, ${fmtDate(date)}`;
  $('#mark-hint').textContent = sunday
    ? locked
      ? `${holidayName(date, state.holidayNames) ? `Holiday, ${holidayName(date, state.holidayNames)}` : 'Sunday'}: shown as read-only. Sundays and company holidays are marked as holidays; HR changes a day to P or OD when someone worked.`
      : 'Sundays and company holidays are marked HOL automatically after midnight. Change a person only if they worked; their holiday-work request then closes.'
    : team.length
      ? ''
      : isHr()
        ? 'No active employees yet. Add people under People.'
        : 'No active employees are assigned to you. Ask HR to assign your team.';
  $('#mark-summary').hidden = !rows.size;
  $('#mark-list').replaceChildren(...[...rows.values()].map((r) => r.li));
  filter();
  refresh();
}

// A row's look follows its state: unsaved flag, and the picker takes its status colour.
function paint(r) {
  r.li.classList.toggle('changed', changed(r));
  const v = r.sel.value;
  if (v) r.sel.setAttribute('data-fam', family(v, state.codeOf.get(v)));
  else r.sel.removeAttribute('data-fam');
}

// Day summary, unsaved count and Save label. Counts follow what is selected now, saved or not.
function refresh() {
  const all = [...rows.values()];
  const n = all.filter(changed).length;
  const by = {};
  for (const r of all) {
    if (!r.sel.value) continue;
    const f = family(r.sel.value, state.codeOf.get(r.sel.value));
    by[f] = (by[f] ?? 0) + 1;
  }
  const marked = Object.values(by).reduce((a, b) => a + b, 0);

  $('#mark-save').textContent = n ? `Save ${n} change${n > 1 ? 's' : ''}` : 'Save';
  off($('#mark-save'), !n);
  $('#mark-unsaved').textContent = n ? `${n} unsaved` : all.length ? 'All saved' : '';
  $('#mark-progress-text').textContent = `${marked} of ${all.length} marked`;
  $('#mark-progress').max = Math.max(all.length, 1);
  $('#mark-progress').value = marked;
  $('#mark-fams').replaceChildren(
    ...Object.entries(FAMILIES)
      .filter(([f]) => by[f])
      .map(([f, label]) => el('li', {}, el('span', { class: 'chip wide', 'data-fam': f }, `${label} ${by[f]}`))),
  );
}

function filter() {
  const dept = $('#mark-dept').value;
  const q = $('#mark-q').value.trim().toLowerCase();
  let shown = 0;
  for (const r of rows.values()) {
    const hit = (!dept || r.p.department === dept) && (!q || `${r.p.full_name} ${r.p.emp_code}`.toLowerCase().includes(q));
    r.li.hidden = !hit;
    shown += hit;
  }
  $('#mark-count').textContent = `Showing ${shown} of ${rows.size} employees.`;
}

// Fills blank rows that are on screen; never touches a row that already has a status.
function markAllP() {
  let n = 0;
  if (isOffDay(loaded, state.holidays)) return say('Sundays and company holidays cannot be filled in one go.', 'info');
  for (const r of rows.values()) {
    if (r.li.hidden || r.sel.value || ![...r.sel.options].some((o) => o.value === 'P')) continue;
    r.sel.value = 'P';
    paint(r);
    n++;
  }
  refresh();
  if (n) say(`Filled ${n} blank rows with P. Review, then save.`);
  else say('No blank rows to fill.', 'info');
}

async function save() {
  if (!isHr() && isOffDay(loaded, state.holidays)) return say('Sundays and company holidays cannot be changed here.', 'info');
  const changes = [...rows.values()].filter(changed);
  if (!changes.length) return say('No changes to save.', 'info');
  const orphan = changes.find((r) => !r.sel.value && !r.orig.status); // a note with no status has nothing to attach to
  if (orphan) {
    orphan.sel.focus();
    return fail(`Choose a status for ${orphan.p.full_name} or clear the note.`);
  }
  const p_rows = changes.map((r) => ({ employee_id: r.id, status: r.sel.value || null, note: r.note.value.trim() || null }));
  const clearing = p_rows.filter((r) => !r.status).length;
  if (clearing && !confirm(`Remove the saved status of ${clearing} employee${clearing > 1 ? 's' : ''} for this day?`)) return;

  const date = loaded;
  $('#mark-save').textContent = 'Saving…';
  const res = await run(() => rpc('save_day', { p_date: date, p_rows }), $('#mark-save'));
  if (!res) return refresh(); // failed: put the label back, keep every edit
  invalidate(); // the dashboard's numbers are now stale
  await load(); // show what the server now holds
  say(`Saved ${res.saved} change${res.saved === 1 ? '' : 's'}${res.deleted ? `, removed ${res.deleted}` : ''} for ${fmtDate(date)}.`);
}
