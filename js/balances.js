// Leave balances (slice P): HR sees everyone's CL, SL, EL and comp-off and adjusts them in steps of 0.5, each with a reason the person can read.
// A supervisor sees their team's balances (the server decides who is visible) but has no form.
import { rpc, state, label } from './api.js';
import { $, el, fill, run, say, fail, emptyRow, onExport, download, today } from './dom.js';
import { toCsv } from './report.js';
import { balanceLines, adjustProblem, adjustText, ADJUST_CODES, JOINER_MONTH } from './balance-rules.js';

let rows = [];

export function init() {
  $('#bal-form').addEventListener('submit', submit);
  $('#bal-joiner').addEventListener('click', joiner);
  $('#bal-q').addEventListener('input', render);
  onExport($('#bal-csv'), exportCsv);
}

export async function show() {
  const hr = state.me.role === 'hr';
  $('#bal-form').hidden = !hr;
  if (hr) {
    fill($('#bal-person'), [['', 'Choose the person'], ...state.profiles.filter((p) => p.active && p.id !== state.me.id).map((p) => [p.id, `${p.full_name} (${p.emp_code})`])], $('#bal-person').value);
    fill($('#bal-code'), ADJUST_CODES.map((c) => [c, c === 'CO' ? 'Comp-off (CO)' : c]), $('#bal-code').value);
  }
  await run(read, $('#sec-balances'));
}

async function read() {
  rows = await rpc('get_leave_balance', { p_employee: null });
  render();
}

function render() {
  const q = $('#bal-q').value.trim().toLowerCase();
  const shown = rows.filter((b) => !q || label(b.employee_id).toLowerCase().includes(q) || (b.full_name ?? '').toLowerCase().includes(q));
  $('#bal-count').textContent = `${shown.length} of ${rows.length} people, ${rows[0]?.year ?? today().slice(0, 4)}`;
  $('#bal-table tbody').replaceChildren(
    ...(shown.length ? [] : [emptyRow(6, 'No one matches.')]),
    ...shown.map((b) => {
      const by = Object.fromEntries(balanceLines(b, today()).map((l) => [l.key, l]));
      const cell = (k) => (by[k] ? el('td', { class: by[k].over ? 'over' : '' }, by[k].text) : el('td', {}, 'Not eligible'));
      return el(
        'tr',
        { 'data-id': b.employee_id },
        el('th', { scope: 'row' }, b.full_name),
        cell('CL'), cell('SL'), cell('EL'), cell('CO'),
        el('td', {}, ...b.adjustments.map((a) => el('div', {}, adjustText(a)))),
      );
    }),
  );
}

async function adjust(list, ok) {
  await run(async () => {
    const person = $('#bal-person').value;
    for (const a of list) await rpc('adjust_leave', { p: { employee_id: person, code: a.code, days: a.days, reason: a.reason } });
    $('#bal-reason').value = '';
    await read(); // not show(): this already runs inside run()
    say(ok);
  }, $('#sec-balances'));
}

async function submit(ev) {
  ev.preventDefault();
  const f = { person: $('#bal-person').value, code: $('#bal-code').value, days: Number($('#bal-days').value), reason: $('#bal-reason').value };
  const problem = adjustProblem(f);
  if (problem) return fail(problem);
  await adjust([{ code: f.code, days: f.days, reason: f.reason.trim() }], `Saved: ${f.code} ${f.days > 0 ? '+' : ''}${f.days} for ${label(f.person)}. The person can see it.`);
}

// "A new joiner's month": the quick way. The reason is fixed so every joining month reads the same.
async function joiner() {
  const person = $('#bal-person').value;
  const problem = adjustProblem({ person, code: 'CL', days: 1, reason: 'Joining month' });
  if (problem) return fail(problem);
  await adjust(JOINER_MONTH.map((a) => ({ ...a, reason: 'Joining month' })), `Saved the joining month for ${label(person)}: ${JOINER_MONTH.map((a) => `${a.code} +${a.days}`).join(', ')}.`);
}

function exportCsv() {
  const out = rows.map((b) => ({
    person: b.full_name,
    year: b.year,
    cl_used: b.cl.used, cl_left: b.cl.balance,
    sl_used: b.sl.used, sl_left: b.sl.balance,
    el_used: b.el.eligible ? b.el.used : '', el_left: b.el.eligible ? b.el.balance : '',
    comp_off_used: b.co.used, comp_off_left: b.co.balance,
  }));
  download('leave-balances.csv', toCsv(out, ['person', 'year', 'cl_used', 'cl_left', 'sl_used', 'sl_left', 'el_used', 'el_left', 'comp_off_used', 'comp_off_left']));
}
