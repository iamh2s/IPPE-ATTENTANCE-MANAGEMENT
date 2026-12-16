// Requests: supervisors and HR decide "fix my times" requests. The server says who may decide (can_decide) and what each person sees.
import { rpc } from './api.js';
import { invalidate } from './dashboard.js';
import { $, el, emptyRow, run, say, fail, fmtDate, today, addDays } from './dom.js';
import { changeText, statusLabel, askedOn } from './corrections.js';

let rows = [];
let asked = ''; // the filter value the last load was for

export function init() {
  $('#req-filter').addEventListener('change', show);
}

const load = () => rpc('get_corrections', { p_status: (asked = $('#req-filter').value) });

export async function show() {
  const res = await run(load, $('#sec-requests'));
  if (!res) return;
  if ($('#req-filter').value !== asked) return show(); // changed while loading: run() ignored that change
  rows = res;
  render();
}

// Reload quietly (no run(): run clears the message line, and a failed decision's message must stay).
async function refresh() {
  try {
    rows = await load();
    render();
  } catch (e) {
    fail(e);
  }
}

async function decide(r, yes) {
  if ($('#sec-requests').getAttribute('aria-busy') === 'true') return; // a second click while the first runs
  const done = await run(async () => {
    try {
      await rpc('decide_correction', { p_id: r.id, p_approve: yes });
    } catch (e) {
      if (e?.code === 'invalid_input') return fail("This time does not fit the day's other times, so it was not approved. Reject it, or ask the person to send a new request.");
      if (e?.code === 'date_locked') return fail('This request is older than 7 days, so only HR can decide it. Nothing was changed.');
      throw e;
    }
    return true;
  }, $('#sec-requests'));
  if (done && yes && r.field === 'check_in') invalidate(); // a forgotten check-in may also mark the day: the dashboard's numbers are stale
  await refresh(); // also after a failure: someone else may have decided it (already_decided)
  if (done) say(`${yes ? 'Approved' : 'Rejected'}: ${r.full_name}, ${changeText(r)} on ${fmtDate(r.att_date)}.`);
  $('#req-filter').focus(); // the row is gone from the Waiting list, so keep focus somewhere real
}

function render() {
  const pending = $('#req-filter').value === 'pending';
  $('#req-table tbody').replaceChildren(
    ...(rows.length ? [] : [emptyRow(7, pending ? 'No requests are waiting.' : 'No requests here.')]),
    ...rows.map((r) =>
      el(
        'tr',
        {},
        el('th', { scope: 'row' }, r.full_name),
        el('td', {}, fmtDate(r.att_date)),
        el('td', {}, changeText(r)),
        el('td', {}, r.reason),
        el('td', {}, askedOn(r.created_at)),
        el('td', {}, el('span', { class: 'pill', 'data-on': r.status === 'approved' ? '1' : '0' }, statusLabel(r.status)), r.decided_by_name ? ` by ${r.decided_by_name}` : ''),
        el(
          'td',
          { class: 'acts' },
          r.can_decide && r.status === 'pending'
            ? [
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Approve ${r.full_name}, ${changeText(r)} on ${fmtDate(r.att_date)}`, onclick: () => decide(r, true) }, 'Approve'),
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Reject ${r.full_name}, ${changeText(r)} on ${fmtDate(r.att_date)}`, onclick: () => decide(r, false) }, 'Reject'),
              ]
            : el('span', { class: 'muted' }, r.status !== 'pending' ? '' : r.att_date < addDays(today(), -7) ? 'HR decides this one' : 'Not yours to decide'),
        ),
      ),
    ),
  );
}
