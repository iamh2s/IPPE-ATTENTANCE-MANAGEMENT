// In My attendance: "Ask for leave" (a comp-off day is leave with code CO), with my own requests below it.
// The server decides who may approve (the Requests section) and checks every rule again; this only saves a round trip.
import { rpc, state } from './api.js';
import { $, el, fill, run, say, fail, errorText, emptyRow, today, addDays } from './dom.js';
import { askedOn, statusLabel } from './corrections.js';
import { LEAVE_CODES, BACK_DAYS, AHEAD_DAYS, leaveDays, leaveProblem, leaveRange, leaveText, refusalYear, YEAR_TEXT } from './leave-rules.js';
import { leaveBalanceProblem } from './balance-rules.js';

const LEAVE_REFUSED = `The leave request was not accepted. Check the days: the first day at most ${BACK_DAYS} days ago, the last at most ${AHEAD_DAYS} days ahead, and at least one working day. Write the reason in plain text.`;
let bal = null; // my leave balance, from the last read (null when it could not be read)

export function init() {
  $('#leave-form').addEventListener('submit', sendLeave);
  $('#leave-from').addEventListener('change', () => {
    if ($('#leave-to').value < $('#leave-from').value) $('#leave-to').value = $('#leave-from').value;
  });
}

const pill = (r) => [el('span', { class: 'pill', 'data-on': r.status === 'approved' ? '1' : '0' }, statusLabel(r.status)), r.decided_by_name && r.status !== 'cancelled' ? ` by ${r.decided_by_name}` : ''];

// Read my leave requests and my balance; a failure only shows a note, the month view must still work.
async function load() {
  const me = state.me.id;
  try {
    const [leave, balance] = await Promise.all([
      rpc('get_leave_requests', { p_status: 'all' }), // newest first; a supervisor also gets their team's, so keep only mine
      rpc('get_leave_balance', { p_employee: me }).catch(() => null), // the form still works without it: the server checks the balance
    ]);
    bal = Array.isArray(balance) ? (balance[0] ?? null) : null;
    const mineLeave = leave.filter((r) => r.employee_id === me);
    $('#ask-note').textContent = '';
    $('#leave-table tbody').replaceChildren(
      ...(mineLeave.length ? [] : [emptyRow(6, 'You have not asked for any leave.')]),
      ...mineLeave.map((r) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, leaveRange(r.from_date, r.to_date)),
          el('td', {}, leaveText(r, state.codeOf)),
          el('td', {}, r.reason),
          el('td', {}, ...pill(r)),
          el('td', {}, askedOn(r.created_at)),
          el(
            'td',
            { class: 'acts' },
            r.status === 'pending' ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Cancel leave request, ${leaveRange(r.from_date, r.to_date)}`, onclick: () => cancel(r) }, 'Cancel') : '',
          ),
        ),
      ),
    );
  } catch (e) {
    $('#ask-note').textContent = `Your requests could not be loaded. ${errorText(e)}`;
  }
}

export async function show() {
  const t = today();
  for (const id of ['#leave-from', '#leave-to']) {
    $(id).min = addDays(t, -BACK_DAYS);
    $(id).max = addDays(t, AHEAD_DAYS);
    if (!$(id).value) $(id).value = t;
  }
  await load();
  const keep = $('#leave-code').value;
  // Labour has no EL, and staff get it after the first year: the form offers EL only to people the server would accept (it refuses the rest too).
  fill(
    $('#leave-code'),
    LEAVE_CODES.filter((c) => state.codeOf.get(c)?.active !== false && state.codeOf.has(c) && (c !== 'EL' || bal?.el.eligible)).map((c) => [c, `${state.codeOf.get(c).label} (${c})`]),
    keep,
  );
}

async function sendLeave(ev) {
  ev.preventDefault();
  const f = { code: $('#leave-code').value, from: $('#leave-from').value, to: $('#leave-to').value, reason: $('#leave-reason').value };
  const problem = leaveProblem({ ...f, today: today(), holidays: state.holidays });
  if (problem) return fail(problem);
  const balanceProblem = leaveBalanceProblem({ code: f.code, from: f.from, days: leaveDays(f.from, f.to, f.code, state.holidays), bal });
  if (balanceProblem) return fail(balanceProblem);
  await run(async () => {
    let r;
    try {
      r = await rpc('request_leave', { p: { code: f.code, from_date: f.from, to_date: f.to, reason: f.reason.trim() } });
    } catch (e) {
      if (e?.code === 'invalid_input') return fail(refusalYear(f.from, f.to) ? YEAR_TEXT : LEAVE_REFUSED); // the shared text says only "Invalid input."
      throw e; // overlap and no_comp_off have their own texts in dom.js
    }
    $('#leave-reason').value = '';
    await load();
    say(`Leave request sent: ${leaveText(r, state.codeOf)}. HR will decide. Nothing is marked until it is approved.`);
  }, $('#leave-form'));
}

async function cancel(r) {
  await run(async () => {
    await rpc('cancel_leave', { p_id: r.id });
    await load();
    say(`Leave request cancelled: ${leaveRange(r.from_date, r.to_date)}.`);
  }, $('#leave-form'));
}
