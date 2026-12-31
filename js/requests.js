// Requests: "fix my times", leave, on-duty (OD), overtime, permission and holiday-work requests in one list.
// HR decides everything; a supervisor decides only overtime, for their own team, and never sees holiday work. An OD is HR's alone (Spec R2): a supervisor can ask for one but not decide it.
// The server says who may decide (can_decide) and what each person sees.
import { rpc, state } from './api.js';
import { invalidate } from './dashboard.js';
import { $, el, emptyRow, run, say, fail, fmtDate, today, addDays, positionBits } from './dom.js';
import { changeText, statusLabel, askedOn } from './corrections.js';
import { leaveRange, leaveText, leaveResultText } from './leave-rules.js';
import { odText, overtimeText, overtimeDayText, permissionText, holidayWorkText, holidayRejectProblem } from './extra-rules.js';
import { approveBeyondText } from './balance-rules.js';

// One entry per kind. said: how a request reads in a sentence; aria: its name on the buttons; refused: what invalid_input means when approving.
const KINDS = {
  correction: {
    load: (s) => rpc('get_corrections', { p_status: s }),
    decide: (r, yes) => rpc('decide_correction', { p_id: r.id, p_approve: yes }),
    day: (r) => fmtDate(r.att_date),
    change: (r) => changeText(r),
    said: (r) => `${changeText(r)} on ${fmtDate(r.att_date)}`,
    aria: (r) => `${changeText(r)} on ${fmtDate(r.att_date)}`,
    refused: "This time does not fit the day's other times, so it was not approved. Reject it, or ask the person to send a new request.",
  },
  leave: {
    load: (s) => rpc('get_leave_requests', { p_status: s }),
    decide: (r, yes) => rpc('decide_leave', { p_id: r.id, p_approve: yes }),
    day: (r) => leaveRange(r.from_date, r.to_date),
    change: (r) => leaveText(r, state.codeOf),
    said: (r) => leaveText(r, state.codeOf),
    aria: (r) => `${leaveText(r, state.codeOf)}, ${leaveRange(r.from_date, r.to_date)}`,
    refused: 'This leave could not be approved. The person may no longer be active. Reject it, or ask for a new request.',
  },
  od: {
    load: (s) => rpc('get_od_requests', { p_status: s }),
    decide: (r, yes) => rpc('decide_od', { p_id: r.id, p_approve: yes }),
    day: (r) => fmtDate(r.att_date),
    change: (r) => odText(r) + (r.requested_by_name && r.requested_by_name !== r.full_name ? `, asked by ${r.requested_by_name}` : ''),
    said: (r) => `${odText(r)} on ${fmtDate(r.att_date)}`,
    aria: (r) => `${odText(r)} on ${fmtDate(r.att_date)}`,
    refused: 'This on-duty request could not be approved. The person may no longer be active. Reject it, or ask for a new request.',
  },
  overtime: {
    load: (s) => rpc('get_overtime', { p_status: s }),
    decide: (r, yes) => rpc('decide_overtime', { p_id: r.id, p_approve: yes }),
    day: (r) => fmtDate(r.att_date),
    change: (r) => `${overtimeText(r)}. ${overtimeDayText(r)}`,
    position: true, // the row shows the day's check-in time, so HR also gets the saved position
    why: (r) => r.note,
    said: (r) => `${overtimeText(r)} on ${fmtDate(r.att_date)}`,
    aria: (r) => `${overtimeText(r)} on ${fmtDate(r.att_date)}`,
    refused: 'This overtime could not be approved. The person may no longer be active. Reject it, or ask for a new entry.',
  },
  permission: {
    load: (s) => rpc('get_permissions', { p_status: s }),
    decide: (r, yes) => rpc('decide_permission', { p_id: r.id, p_approve: yes }),
    day: (r) => fmtDate(r.att_date),
    change: (r) => permissionText(r),
    said: (r) => `${permissionText(r)} on ${fmtDate(r.att_date)}`,
    aria: (r) => `${permissionText(r)} on ${fmtDate(r.att_date)}`,
    refused: 'This permission could not be approved. The person may no longer be active. Reject it, or ask for a new request.',
  },
  // Work on a Sunday or company holiday, waiting for HR. HR only; not approving needs a reason the person can read.
  holiday: {
    hr: true,
    load: (s) => rpc('get_holiday_work_requests', { p_status: s }),
    decide: (r, yes, reason) => rpc('decide_holiday_work', { p_id: r.id, p_approve: yes, p_reason: yes ? null : reason }),
    day: (r) => fmtDate(r.att_date),
    change: (r) => holidayWorkText(r),
    position: true,
    why: (r) => r.reason ?? '',
    said: (r) => `holiday work on ${fmtDate(r.att_date)}`,
    aria: (r) => `holiday work on ${fmtDate(r.att_date)}`,
    refused: 'This holiday work could not be saved. The person may no longer be active, or the reason is not plain text. Check it and try again.',
  },
};

let rows = []; // [{ kind, r }], newest request first
let asked = ''; // the filter value the last load was for

export function init() {
  $('#req-filter').addEventListener('change', show);
}

// The ids are only unique inside one kind, so every row keeps its kind.
async function load() {
  const status = (asked = $('#req-filter').value);
  const kinds = Object.keys(KINDS).filter((k) => !KINDS[k].hr || state.me.role === 'hr');
  const lists = await Promise.all(kinds.map((k) => KINDS[k].load(status)));
  return lists.flatMap((list, i) => list.map((r) => ({ kind: kinds[i], r }))).sort((a, b) => Date.parse(b.r.created_at) - Date.parse(a.r.created_at));
}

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

// Who is waiting on whom: a supervisor decides only overtime, so on every other kind the answer is HR.
function waitingText(r) {
  if (r.status !== 'pending') return '';
  const me = state.me;
  if (me.role === 'supervisor') return r.employee_id === me.id ? 'Waiting for HR' : 'HR decides this one';
  return (r.att_date ?? r.from_date) < addDays(today(), -7) ? 'HR decides this one' : 'Not yours to decide';
}

async function decide({ kind, r }, yes) {
  if ($('#sec-requests').getAttribute('aria-busy') === 'true') return; // a second click while the first runs
  const k = KINDS[kind];
  let reason = null;
  if (kind === 'holiday' && !yes) {
    reason = prompt('Why is this not approved? The person can read your reason.');
    if (reason === null) return; // cancelled
    const problem = holidayRejectProblem(reason ?? ''); // an empty answer is a message, never a silent return
    if (problem) return fail(problem);
    reason = reason.trim();
  }
  let result;
  const done = await run(async () => {
    if (kind === 'leave' && yes) {
      // HR may approve beyond the balance; ask first, with the numbers. A balance that cannot be read is no reason to block.
      const bal = await rpc('get_leave_balance', { p_employee: r.employee_id }).then((x) => x?.[0] ?? null, () => null);
      const warn = approveBeyondText(r, bal);
      if (warn && !confirm(warn)) return false;
    }
    try {
      result = await k.decide(r, yes, reason);
    } catch (e) {
      if (e?.code === 'invalid_input') return fail(k.refused);
      if (e?.code === 'date_locked') return fail('This request is older than 7 days, so only HR can decide it. Nothing was changed.');
      throw e;
    }
    return true;
  }, $('#sec-requests'));
  // A forgotten check-in may also mark the day, and approved leave marks days: the dashboard's numbers are stale.
  if (done && yes && ((kind === 'correction' && r.field === 'check_in') || ['leave', 'od', 'permission', 'holiday'].includes(kind))) invalidate();
  await refresh(); // also after a failure: someone else may have decided it (already_decided)
  if (done) say(`${yes ? 'Approved' : 'Rejected'}: ${r.full_name}, ${k.said(r)}.${yes && kind === 'leave' ? ` ${leaveResultText(result)}` : ''}`);
  $('#req-filter').focus(); // the row is gone from the Waiting list, so keep focus somewhere real
}

function render() {
  const pending = $('#req-filter').value === 'pending';
  $('#req-table tbody').replaceChildren(
    ...(rows.length ? [] : [emptyRow(7, pending ? 'No requests are waiting.' : 'No requests here.')]),
    ...rows.map((row) => {
      const { kind, r } = row;
      const k = KINDS[kind];
      return el(
        'tr',
        {},
        el('th', { scope: 'row' }, r.full_name),
        el('td', {}, k.day(r)),
        el('td', {}, k.change(r), k.position ? el('span', { class: 'block' }, ...positionBits(r.in_lat, r.in_lng, r.in_accuracy_m, `${r.full_name}, ${fmtDate(r.att_date)}`)) : ''),
        el('td', {}, (k.why ?? ((x) => x.reason))(r)),
        el('td', {}, askedOn(r.created_at)),
        el('td', {}, el('span', { class: 'pill', 'data-on': r.status === 'approved' ? '1' : '0' }, statusLabel(r.status)), r.decided_by_name ? ` by ${r.decided_by_name}` : ''),
        el(
          'td',
          { class: 'acts' },
          r.can_decide && r.status === 'pending' && !(kind === 'od' && state.me.role === 'supervisor') // an OD is HR's alone; the server says the same
            ? [
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Approve ${r.full_name}, ${k.aria(r)}`, onclick: () => decide(row, true) }, 'Approve'),
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Reject ${r.full_name}, ${k.aria(r)}`, onclick: () => decide(row, false) }, 'Reject'),
              ]
            : el('span', { class: 'muted' }, waitingText(r)),
        ),
      );
    }),
  );
}
