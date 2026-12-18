// Audit log (HR): date range + employee filter, newest first, paged. CSV exports every row in range, not just the page.
import { rpc, state, label } from './api.js';
import { $, el, emptyRow, run, say, fail, fill, off, on, onExport, download, stamp, today, addDays, isDate, fmtDate, fmtTime } from './dom.js';
import { askedOn } from './corrections.js';
import { toCsv } from './report.js';
import * as backup from './backup.js';

const PAGE = 50;
const CHUNK = 1000; // server maximum per call
const EXPORT_CAP = 50 * CHUNK; // stays under the 60 reads per minute limit
export const ACTIONS = {
  insert: 'Marked',
  update: 'Changed',
  delete: 'Removed',
  role_change: 'Role change',
  team_change: 'Team change',
  profile_change: 'Profile change',
  active_change: 'Active change',
  code_change: 'Status code change',
  link: 'Google account linked',
  zone_change: 'Work zone change',
  checkin_change: 'Check-in time change',
  comp_off_change: 'Comp-off change',
  holiday_change: 'Holiday change',
  rules_change: 'Work hours change',
  export_all: 'Full backup downloaded',
  leave_adjust: 'Leave balance adjustment',
  policy_edit: 'Policy change',
  owner_change: 'Owner change',
  overtime_change: 'Overtime change',
  department_change: 'Department change',
};
export const auditTime = askedOn; // the India date and a 12-hour time
const fresh = stamp();
let page = 0;
let hasNext = false;

export function init() {
  $('#aud-to').value = today();
  $('#aud-from').value = addDays(today(), -6);
  $('#aud-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    load(0);
  });
  on($('#aud-newer'), () => load(page - 1));
  on($('#aud-older'), () => load(page + 1));
  onExport($('#aud-csv'), exportCsv);
  backup.init();
}

export function show() {
  fill($('#aud-emp'), [['', 'All employees'], ...state.profiles.map((p) => [p.id, label(p.id)])], $('#aud-emp').value);
  return load(0);
}

const filters = () => ({ p_from: $('#aud-from').value, p_to: $('#aud-to').value, p_employee: $('#aud-emp').value || null });
const who = (id) => (id ? label(id) : 'System'); // no actor = SQL editor or service role
// Team changes store supervisor ids; show names. Everything else is shown as stored.
const val = (r, v) => (v == null ? '' : r.action === 'team_change' ? label(v) : v);

async function load(n) {
  const f = filters();
  if (!isDate(f.p_from) || !isDate(f.p_to)) return fail('Pick both dates.');
  const ok = fresh();
  // Ask for one extra row: if it comes back there is a next page.
  const res = await run(() => rpc('get_audit', { ...f, p_limit: PAGE + 1, p_offset: n * PAGE }), $('#sec-audit'));
  if (!res || !ok()) return;
  page = n;
  hasNext = res.length > PAGE;
  render(res.slice(0, PAGE), f);
}

function render(list, f) {
  $('#aud-table caption').textContent = `Changes from ${fmtDate(f.p_from)} to ${fmtDate(f.p_to)}, newest first`;
  $('#aud-table tbody').replaceChildren(
    ...(list.length
      ? list.map((r) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row' }, fmtTime(r.changed_at)),
            el('td', {}, who(r.changed_by)),
            el('td', {}, ACTIONS[r.action] ?? r.action),
            el('td', {}, r.employee_id ? label(r.employee_id) : ''),
            el('td', {}, r.att_date ? fmtDate(r.att_date) : ''),
            el('td', { class: 'wide' }, val(r, r.old_value)),
            el('td', { class: 'wide' }, val(r, r.new_value)),
          ),
        )
      : [emptyRow(7, 'No changes in this range.')]),
  );
  $('#aud-page').textContent = `Page ${page + 1}`;
  off($('#aud-newer'), page === 0);
  off($('#aud-older'), !hasNext);
}

async function exportCsv() {
  const f = filters();
  if (!isDate(f.p_from) || !isDate(f.p_to)) return fail('Pick both dates.');
  say('Preparing export…');
  const all = [];
  for (let offset = 0; offset < EXPORT_CAP; offset += CHUNK) {
    const part = await rpc('get_audit', { ...f, p_limit: CHUNK, p_offset: offset });
    all.push(...part);
    if (part.length < CHUNK) break;
  }
  const rows = all.map((r) => ({
    changed_at: auditTime(r.changed_at),
    changed_by: who(r.changed_by),
    action: r.action,
    employee: r.employee_id ? label(r.employee_id) : '',
    att_date: r.att_date,
    old_value: val(r, r.old_value),
    new_value: val(r, r.new_value),
  }));
  download(`audit-${f.p_from}-to-${f.p_to}.csv`, toCsv(rows, ['changed_at', 'changed_by', 'action', 'employee', 'att_date', 'old_value', 'new_value']));
  say(all.length >= EXPORT_CAP ? `Downloaded the newest ${all.length} rows. Narrow the date range to get the rest.` : `Downloaded ${all.length} rows.`);
}
