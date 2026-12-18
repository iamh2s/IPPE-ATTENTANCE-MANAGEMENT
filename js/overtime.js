// Dashboard Overtime cards (spec M). HR and supervisors: the overtime waiting for them (HR may also change the hours).
// A labourer: "My overtime this month". The switch makes the entries; the server decides who may do what (can_decide) and checks every number.
import { rpc, state } from './api.js';
import { $, el, emptyRow, run, say, fail, fmtDate, today } from './dom.js';
import { fmtHours } from './hours.js';
import { hoursText, timesText, parseHours, reasonProblem, monthTotals } from './overtime-rules.js';

let rows = [];

export async function show() {
  const me = state.me;
  const approver = me.role === 'hr' || me.role === 'supervisor';
  $('#ot-card').hidden = true;
  $('#ot-mine').hidden = true;
  try {
    if (approver) {
      rows = (await rpc('get_overtime', { p_status: 'pending' })).filter((r) => r.can_decide || me.role === 'hr');
      render();
    } else if (me.worker_type === 'labour') {
      const mine = monthTotals(await rpc('get_overtime', { p_status: 'all' }), today().slice(0, 7));
      $('#ot-mine-text').textContent = `Approved: ${fmtHours(mine.approved)}.${mine.waiting ? ` Waiting for approval: ${fmtHours(mine.waiting)}.` : ''}`;
      $('#ot-mine').hidden = false;
    }
  } catch {
    // the dashboard works without these cards
  }
}

function render() {
  const hr = state.me.role === 'hr';
  $('#ot-tip').textContent = hr
    ? 'Made from each labourer\'s switch after 6:30 PM. Change hours if the switch was wrong, then approve. 8 approved hours = 1 comp-off day.'
    : 'Your team\'s overtime, made from the switch after 6:30 PM. HR can change the hours. Approve or reject.';
  $('#ot-table tbody').replaceChildren(
    ...(rows.length ? [] : [emptyRow(5, 'No overtime is waiting.')]),
    ...rows.map((r) => {
      const who = `${r.full_name}, ${fmtDate(r.att_date)}`;
      return el(
        'tr',
        {},
        el('th', { scope: 'row' }, r.full_name),
        el('td', {}, fmtDate(r.att_date)),
        el('td', {}, hoursText(r)),
        el('td', {}, timesText(r)),
        el(
          'td',
          { class: 'acts' },
          hr ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Change hours, ${who}`, onclick: () => change(r) }, 'Change hours') : '',
          r.can_decide ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Approve ${who}`, onclick: () => decide(r, true) }, 'Approve') : '',
          r.can_decide ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Reject ${who}`, onclick: () => decide(r, false) }, 'Reject') : '',
        ),
      );
    }),
  );
  $('#ot-card').hidden = false;
}

// Reload quietly (no run(): run clears the message line, and a refusal must stay on screen).
async function refresh() {
  try {
    rows = (await rpc('get_overtime', { p_status: 'pending' })).filter((r) => r.can_decide || state.me.role === 'hr');
    render();
  } catch (e) {
    fail(e);
  }
}

async function act(r, call, said) {
  if ($('#ot-card').getAttribute('aria-busy') === 'true') return; // a second click while the first runs
  const done = await run(async () => {
    try {
      await call();
    } catch (e) {
      if (e?.code === 'invalid_input') return fail('This overtime could not be saved. Reload the page and try again.');
      if (e?.code === 'date_locked') return fail('This overtime is older than 7 days, so only HR can decide it. Nothing was changed.');
      throw e; // already_decided, forbidden and the rest have their own texts in dom.js
    }
    return true;
  }, $('#ot-card'));
  await refresh(); // also after a refusal: someone else may have decided it
  if (done) say(said);
  $('#h-ot').focus(); // the row may be gone, so keep focus on the card
}

const decide = (r, yes) =>
  act(r, () => rpc('decide_overtime', { p_id: r.id, p_approve: yes }), `${yes ? 'Approved' : 'Rejected'}: ${r.full_name}, overtime ${fmtHours(r.minutes)} on ${fmtDate(r.att_date)}.`);

function change(r) {
  const input = prompt(`Overtime hours for ${r.full_name} on ${fmtDate(r.att_date)}. Now ${fmtHours(r.minutes)}. Type 2, 2.5 or 2:30 (0 to 8).`);
  if (input === null) return; // cancelled
  const got = parseHours(input);
  if (got.problem) return fail(got.problem);
  const reason = prompt('Why are the hours changed? This is written to the audit log.');
  if (reason === null) return; // cancelled
  const bad = reasonProblem(reason);
  if (bad) return fail(bad);
  return act(r, () => rpc('set_overtime_minutes', { p_id: r.id, p_minutes: got.minutes, p_reason: reason.trim() }), `Hours changed: ${r.full_name}, ${fmtDate(r.att_date)}, now ${fmtHours(got.minutes)}.`);
}
