// Status codes (HR): add, edit, deactivate. Codes are never deleted, so old attendance rows keep their meaning.
import { rpc, state, loadCodes } from './api.js';
import { $, el, chip, emptyRow, run, say, fail } from './dom.js';

const PRESENT = { 1: '1 day', 0.5: 'Half day', 0: 'Not present' };
let editing = false;

export function init() {
  $('#code-form').addEventListener('submit', submit);
  $('#code-clear').addEventListener('click', reset);
}

export const show = render;

function reset() {
  editing = false;
  $('#code-form').reset();
  $('#code-code').readOnly = false;
  $('#code-form-h').textContent = 'Add status code';
}

function edit(c) {
  editing = true;
  $('#code-form-h').textContent = `Edit ${c.code}`;
  $('#code-code').value = c.code;
  $('#code-code').readOnly = true; // the code is the key
  $('#code-label').value = c.label;
  $('#code-pv').value = String(Number(c.present_value));
  $('#code-sort').value = c.sort;
  $('#code-co').checked = c.is_comp_off;
  $('#code-active').checked = c.active;
  $('#code-label').focus();
}

async function submit(ev) {
  ev.preventDefault();
  const code = $('#code-code').value.trim().toUpperCase();
  if (!editing && state.codeOf.has(code)) return fail({ code: 'duplicate' }); // saving would silently overwrite it
  await run(async () => {
    // upsert_status_code takes ONE argument named p (a jsonb object), so the payload is wrapped
    await rpc('upsert_status_code', {
      p: {
        code,
        label: $('#code-label').value.trim(),
        present_value: Number($('#code-pv').value),
        is_comp_off: $('#code-co').checked,
        active: $('#code-active').checked,
        sort: Number($('#code-sort').value),
      },
    });
    await loadCodes();
    reset();
    render();
    say(`Saved code ${code}.`);
  }, $('#code-form'));
}

async function toggle(c) {
  await run(async () => {
    await rpc('upsert_status_code', { p: { code: c.code, active: !c.active } }); // keys left out keep their value
    await loadCodes();
    render();
    say(`${c.code} is now ${c.active ? 'inactive' : 'active'}.`);
    $(`tr[data-code="${c.code}"] .toggle`)?.focus();
  }, $('#sec-codes'));
}

function render() {
  $('#code-table tbody').replaceChildren(
    ...(state.codes.length ? [] : [emptyRow(7, 'No status codes yet. Add the first one above.')]),
    ...state.codes.map((c) =>
      el(
        'tr',
        { 'data-code': c.code, class: c.active ? '' : 'off' },
        el('th', { scope: 'row' }, chip(c.code, c)),
        el('td', {}, c.label),
        el('td', {}, PRESENT[Number(c.present_value)] ?? String(c.present_value)),
        el('td', {}, c.is_comp_off ? 'Uses a comp-off day' : ''),
        el('td', { class: 'num' }, String(c.sort)),
        el('td', {}, el('span', { class: 'pill', 'data-on': c.active ? '1' : '0' }, c.active ? 'Active' : 'Inactive')),
        el(
          'td',
          { class: 'acts' },
          el('button', { type: 'button', class: 'btn small', 'aria-label': `Edit ${c.code}`, onclick: () => edit(c) }, 'Edit'),
          el('button', { type: 'button', class: 'btn small toggle', 'aria-label': `${c.active ? 'Deactivate' : 'Activate'} ${c.code}`, onclick: () => toggle(c) }, c.active ? 'Deactivate' : 'Activate'),
        ),
      ),
    ),
  );
}
