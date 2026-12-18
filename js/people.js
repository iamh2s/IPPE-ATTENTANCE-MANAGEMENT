// People (HR): add and edit staff, role, supervisor, WFH flag, soft delete. Each write is its own checked RPC.
import { rpc, state, loadProfiles, label } from './api.js';
import { $, el, emptyRow, ROLES, run, say, fail, fill, onExport, download, fmtDate } from './dom.js';
import { toCsv } from './report.js';
import { tenureBadge } from './tenure.js';
import { leavingProblem } from './tenure-rules.js';
import * as importer from './import.js';
import { pickerItems } from './departments-rules.js';

let editId = ''; // profile being edited; '' = adding
let shown = [];

export function init() {
  $('#ppl-form').addEventListener('submit', submit);
  $('#ppl-clear').addEventListener('click', reset);
  $('#ppl-q').addEventListener('input', render);
  onExport($('#ppl-csv'), exportCsv);
  importer.init(show);
}

export function show() {
  fillSupervisors('', '');
  fillDepartments('');
  [...$('#ppl-role').options].find((o) => o.value === 'hr').disabled = !owner(); // only an owner makes HR (the server refuses anyone else)
  render();
}

const owner = () => !!state.me.is_owner;
// An HR person (an owner too) is changed only by an owner; HR may still edit their own fields.
const ownerOnly = (p) => p.role === 'hr' && !owner();

// The active departments, and the person's current one even if it was switched off, so saving never drops it silently.
const fillDepartments = (current) => fill($('#ppl-dept'), pickerItems(state.departments ?? [], current), current);

// Offer active supervisors; keep the person's current one selectable even if it was deactivated, so saving never drops the link silently.
function fillSupervisors(selfId, current) {
  const sups = state.profiles.filter((s) => s.role === 'supervisor' && s.active && s.id !== selfId);
  const items = [['', 'None'], ...sups.map((s) => [s.id, label(s.id)])];
  if (current && !sups.some((s) => s.id === current)) items.push([current, `${label(current)} (inactive)`]);
  fill($('#ppl-sup'), items, current);
}

function reset() {
  editId = '';
  $('#ppl-form').reset();
  $('#ppl-form-h').textContent = 'Add person';
  $('#ppl-role').disabled = false;
  fillDepartments('');
  fillSupervisors('', '');
}

function edit(p) {
  editId = p.id;
  $('#ppl-form-h').textContent = `Edit ${p.full_name}`;
  $('#ppl-name').value = p.full_name;
  $('#ppl-email').value = p.email;
  $('#ppl-code').value = p.emp_code;
  fillDepartments(p.department ?? '');
  $('#ppl-doj').value = p.doj ?? '';
  $('#ppl-dol').value = p.date_of_leaving ?? '';
  $('#ppl-phone').value = p.phone ?? '';
  $('#ppl-role').value = p.role;
  $('#ppl-role').disabled = ownerOnly(p); // an HR person's own role is an owner's to change
  $('#ppl-worker').value = p.worker_type ?? 'staff';
  $('#ppl-wfh').checked = p.wfh_eligible;
  fillSupervisors(p.id, p.supervisor_id ?? '');
  $('#ppl-name').focus();
}

async function submit(ev) {
  ev.preventDefault();
  const v = (id) => $(id).value.trim();
  const role = $('#ppl-role').value;
  const sup = $('#ppl-sup').value || null;
  const problem = leavingProblem(v('#ppl-doj'), v('#ppl-dol'));
  if (problem) return fail(problem);
  await run(async () => {
    try {
      // upsert_employee takes ONE argument named p (a jsonb object), so the payload is wrapped
      const saved = await rpc('upsert_employee', {
        p: {
          ...(editId && { id: editId }),
          email: v('#ppl-email'),
          full_name: v('#ppl-name'),
          emp_code: v('#ppl-code'),
          department: v('#ppl-dept'),
          doj: v('#ppl-doj'),
          date_of_leaving: v('#ppl-dol'), // '' clears it; only HR reaches this form

          phone: v('#ppl-phone'),
          wfh_eligible: $('#ppl-wfh').checked,
          worker_type: $('#ppl-worker').value,
        },
      });
      editId = saved.id; // if a later step fails, a retry must update this person, not create a duplicate
      const cur = state.byId.get(saved.id); // undefined for a new person: role employee, no supervisor
      if (role !== (cur?.role ?? 'employee')) await rpc('set_role', { p_profile: saved.id, p_role: role });
      if (sup !== (cur?.supervisor_id ?? null)) await rpc('set_supervisor', { p_employee: saved.id, p_supervisor: sup });
      reset();
      say(`Saved ${saved.full_name}.`);
      $('#ppl-name').focus();
    } finally {
      await loadProfiles().catch(() => {}); // show whatever did get saved, even after a partial failure
      fillSupervisors(editId, $('#ppl-sup').value); // keeps the chosen supervisor so a retry does not clear it
      render();
    }
  }, $('#ppl-form'));
}

async function setOwner(p, flag) {
  if (!confirm(flag ? `Make ${p.full_name} an owner? Owners can make and remove HR and owners.` : `Remove ${p.full_name} as an owner? They stay HR.`)) return;
  await run(async () => {
    await rpc('set_owner', { p_profile: p.id, p_owner: flag });
    await loadProfiles();
    render();
    say(flag ? `${p.full_name} is now an owner.` : `${p.full_name} is no longer an owner.`);
  }, $('#sec-people'));
}

async function toggle(p) {
  if (p.active && !confirm(`Deactivate ${p.full_name}? They lose access until restored.`)) return;
  await run(async () => {
    await rpc('set_active', { p_profile: p.id, p_active: !p.active });
    await loadProfiles();
    render();
    say(`${p.full_name} is now ${p.active ? 'inactive' : 'active'}.`);
    $(`tr[data-id="${p.id}"] .toggle`)?.focus(); // the row was rebuilt: put keyboard focus back
  }, $('#sec-people'));
}

function render() {
  const q = $('#ppl-q').value.trim().toLowerCase();
  shown = state.profiles
    .filter((p) => !q || `${p.full_name} ${p.emp_code} ${p.email} ${p.department ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => b.active - a.active || a.full_name.localeCompare(b.full_name));
  $('#ppl-count').textContent = `${shown.length} of ${state.profiles.length} people`;
  $('#ppl-table tbody').replaceChildren(
    ...(shown.length ? [] : [emptyRow(13, q ? 'No one matches your search.' : 'No people yet. Add the first person above.')]),
    ...shown.map((p) =>
      el(
        'tr',
        { 'data-id': p.id, class: p.active ? '' : 'off' },
        el('th', { scope: 'row' }, p.full_name),
        el('td', {}, p.emp_code),
        el('td', {}, p.email),
        el('td', {}, p.department ?? ''),
        el('td', {}, p.doj ? fmtDate(p.doj) : ''),
        el('td', {}, p.date_of_leaving ? fmtDate(p.date_of_leaving) : ''),
        el('td', {}, ROLES[p.role], p.is_owner && [' ', el('span', { class: 'badge' }, 'Owner')]),
        el('td', {}, p.worker_type === 'labour' ? 'Labour' : 'Admin'),
        el('td', {}, tenureBadge(p.doj, p.date_of_leaving) ?? el('span', { class: 'muted' }, 'No joining date')),
        el('td', {}, p.supervisor_id ? label(p.supervisor_id) : ''),
        el('td', {}, p.wfh_eligible ? 'Yes' : 'No'),
        el('td', {}, el('span', { class: 'pill', 'data-on': p.active ? '1' : '0' }, p.active ? 'Active' : 'Inactive')),
        el(
          'td',
          { class: 'acts' },
          ...(ownerOnly(p) && p.id !== state.me.id ? [el('span', { class: 'muted' }, 'Only an owner can change this person.')] : [
            el('button', { type: 'button', class: 'btn small', 'aria-label': `Edit ${p.full_name}`, onclick: () => edit(p) }, 'Edit'),
            ...(ownerOnly(p) ? [] : [el('button', { type: 'button', class: 'btn small toggle', 'aria-label': `${p.active ? 'Deactivate' : 'Restore'} ${p.full_name}`, onclick: () => toggle(p) }, p.active ? 'Deactivate' : 'Restore')]),
          ]),
          ...(owner() && p.role === 'hr' && p.active ? [el('button', { type: 'button', class: 'btn small', 'aria-label': `${p.is_owner ? 'Remove owner from' : 'Make owner'} ${p.full_name}`, onclick: () => setOwner(p, !p.is_owner) }, p.is_owner ? 'Remove owner' : 'Make owner')] : []),
        ),
      ),
    ),
  );
}

function exportCsv() {
  const rows = shown.map((p) => ({
    emp_code: p.emp_code,
    full_name: p.full_name,
    email: p.email,
    department: p.department,
    doj: p.doj ?? '',
    date_of_leaving: p.date_of_leaving ?? '',
    role: p.role,
    worker_type: p.worker_type === 'labour' ? 'Labour' : 'Admin',
    supervisor: p.supervisor_id ? label(p.supervisor_id) : '',
    wfh_eligible: p.wfh_eligible ? 'yes' : 'no',
    active: p.active ? 'yes' : 'no',
  }));
  download('people.csv', toCsv(rows, ['emp_code', 'full_name', 'email', 'department', 'doj', 'date_of_leaving', 'role', 'worker_type', 'supervisor', 'wfh_eligible', 'active']));
  say(`Downloaded people.csv (${rows.length} rows).`);
}
