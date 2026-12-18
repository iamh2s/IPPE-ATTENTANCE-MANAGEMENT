// Departments (HR and owners): the controlled list people are put in. Add, rename, switch off and on; never deleted.
import { rpc, state, loadDepartments } from './api.js';
import { $, el, emptyRow, run, say, fail } from './dom.js';
import { departmentProblem } from './departments-rules.js';

let editing = null; // the department in the form, or null for a new one

export function init() {
  $('#dep-form').addEventListener('submit', submit);
  $('#dep-clear').addEventListener('click', reset);
}

export async function show() {
  if (!(await run(() => loadDepartments(true).then(() => true), $('#sec-departments')))) return;
  render();
}

function reset() {
  editing = null;
  $('#dep-form').reset();
  $('#dep-form-h').textContent = 'Add department';
}

function edit(d) {
  editing = d;
  $('#dep-form-h').textContent = `Rename ${d.name}`;
  $('#dep-name').value = d.name;
  $('#dep-name').focus();
}

async function submit(ev) {
  ev.preventDefault();
  const name = $('#dep-name').value;
  const problem = departmentProblem(name, state.departments, editing?.id);
  if (problem) return fail(problem);
  await run(async () => {
    await rpc('save_department', { p: { ...(editing && { id: editing.id }), name: name.trim() } });
    await loadDepartments(true);
    reset();
    render();
    say(`Saved ${name.trim()}.`);
    $('#dep-name').focus();
  }, $('#dep-form'));
}

async function toggle(d) {
  await run(async () => {
    await rpc('save_department', { p: { id: d.id, active: !d.active } });
    await loadDepartments(true);
    render();
    say(d.active ? `${d.name} is switched off. People in it keep it, and it cannot be picked for anyone else.` : `${d.name} is switched on.`);
    $(`tr[data-id="${d.id}"] .toggle`)?.focus(); // the row was rebuilt: put keyboard focus back
  }, $('#sec-departments'));
}

function render() {
  const list = [...state.departments].sort((a, b) => a.name.localeCompare(b.name));
  $('#dep-table tbody').replaceChildren(
    ...(list.length ? [] : [emptyRow(3, 'No departments yet. Add the first one above.')]),
    ...list.map((d) =>
      el(
        'tr',
        { 'data-id': d.id, class: d.active ? '' : 'off' },
        el('th', { scope: 'row' }, d.name),
        el('td', {}, el('span', { class: 'pill', 'data-on': d.active ? '1' : '0' }, d.active ? 'On' : 'Off')),
        el(
          'td',
          { class: 'acts' },
          el('button', { type: 'button', class: 'btn small', 'aria-label': `Rename ${d.name}`, onclick: () => edit(d) }, 'Rename'),
          el('button', { type: 'button', class: 'btn small toggle', 'aria-label': `${d.active ? 'Switch off' : 'Switch on'} ${d.name}`, onclick: () => toggle(d) }, d.active ? 'Switch off' : 'Switch on'),
        ),
      ),
    ),
  );
}
