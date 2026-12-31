// In My attendance: on-duty (OD), overtime and permission requests, each form with my own requests in one list below.
// The server checks every rule again and decides who may approve (the Requests section); this only saves a round trip.
import { rpc, state } from './api.js';
import { $, el, fill, run, say, fail, errorText, emptyRow, today, addDays, fmtDate } from './dom.js';
import { askedOn, statusLabel } from './corrections.js';
import { odProblem, overtimeProblem, permissionProblem, permissionsInMonth, odText, overtimeText, permissionText, holidayWorkText, holidayWorkStatus } from './extra-rules.js';
import { fmtTime } from './hours.js';

const REFUSED = {
  od: 'The on-duty request was not accepted. Check the day (at most 7 days ago and 90 ahead) and write the place and reason in plain text.',
  ot: 'The overtime was not accepted. Check the day and times, and write the note in plain text.',
  pm: 'The permission was not accepted. The times must be inside that day\'s work hours, and the reason in plain text.',
};
let perms = []; // my permissions, from the last read

export function init() {
  $('#od-form').addEventListener('submit', sendOd);
  $('#ot-form').addEventListener('submit', sendOt);
  $('#pm-form').addEventListener('submit', sendPm);
  $('#pm-date').addEventListener('change', count);
}

const pill = (r, label) => [el('span', { class: 'pill', 'data-on': r.status === 'approved' ? '1' : '0' }, label ?? statusLabel(r.status)), r.decided_by_name && !label && r.status !== 'cancelled' ? ` by ${r.decided_by_name}` : ''];

// One list for the three kinds, newest first. Each row remembers how to cancel itself.
async function load() {
  const me = state.me.id;
  try {
    const [od, ot, pm, hw] = await Promise.all([rpc('get_od_requests', { p_status: 'all' }), rpc('get_overtime', { p_status: 'all' }), rpc('get_permissions', { p_status: 'all' }), rpc('get_holiday_work_requests', { p_status: 'all' }).catch(() => [])]);
    const mine = (list) => list.filter((r) => r.employee_id === me);
    perms = mine(pm);
    const rows = [
      ...mine(od).map((r) => ({ r, text: odText(r), why: r.reason, cancel: (id) => rpc('cancel_od', { p_id: id }), name: 'on-duty request' })),
      ...mine(ot).map((r) => ({ r, text: overtimeText(r), why: r.note, cancel: (id) => rpc('cancel_overtime', { p_id: id }), name: 'overtime' })),
      ...perms.map((r) => ({ r, text: permissionText(r), why: r.reason, cancel: (id) => rpc('cancel_permission', { p_id: id }), name: 'permission request' })),
      // holiday work is made by checking in, so it has no Cancel; its status says what happened
      ...mine(hw).map((r) => ({ r, text: holidayWorkText(r), why: '', label: holidayWorkStatus(r), name: 'holiday work' })),
    ].sort((a, b) => Date.parse(b.r.created_at) - Date.parse(a.r.created_at));
    // no Cancel on an overtime entry made by the switch (auto): it is not the person's to cancel
    $('#more-table tbody').replaceChildren(
      ...(rows.length ? [] : [emptyRow(6, 'You have not asked for on-duty, overtime or a permission, and no holiday work is waiting.')]),
      ...rows.map((x) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, fmtDate(x.r.att_date)),
          el('td', {}, x.text),
          el('td', {}, x.why),
          el('td', {}, ...pill(x.r, x.label)),
          el('td', {}, askedOn(x.r.created_at)),
          el('td', { class: 'acts' }, x.cancel && x.r.status === 'pending' && !x.r.auto ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Cancel ${x.name}, ${fmtDate(x.r.att_date)}`, onclick: () => cancel(x) }, 'Cancel') : ''),
        ),
      ),
    );
    count();
  } catch (e) {
    $('#ask-note').textContent = `Your requests could not be loaded. ${errorText(e)}`;
  }
}

// "Permissions this month: 1 of 2 free", and the warning once the free ones are used.
function count() {
  const c = permissionsInMonth(perms, $('#pm-date').value || today());
  $('#pm-count').textContent = c.text;
  $('#pm-warn').textContent = c.warning;
}

export async function show() {
  const t = today();
  for (const id of ['#od-date', '#pm-date']) {
    $(id).min = addDays(t, -7);
    $(id).max = addDays(t, 90);
    if (!$(id).value) $(id).value = t;
  }
  $('#ot-date').min = addDays(t, -31);
  $('#ot-date').max = t;
  if (!$('#ot-date').value) $('#ot-date').value = t;
  // A supervisor may also ask for someone in their team.
  const me = state.me;
  $('#ot-form').hidden = me.role !== 'hr'; // the switch makes overtime; only HR adds one it missed (the server answers forbidden to everyone else)
  if (me.role === 'hr') fill($('#ot-for'), [['', 'Pick a labourer'], ...state.profiles.filter((p) => p.active && p.worker_type === 'labour').map((p) => [p.id, p.full_name])], $('#ot-for').value);
  const team = me.role === 'supervisor' ? state.profiles.filter((p) => p.active && p.supervisor_id === me.id) : [];
  $('#od-for-wrap').hidden = !team.length;
  fill($('#od-for'), [['', 'Myself'], ...team.map((p) => [p.id, p.full_name])], $('#od-for').value);
  await load();
}

async function send(form, name, call, ok) {
  await run(async () => {
    try {
      await call();
    } catch (e) {
      if (e?.code === 'invalid_input') return fail(REFUSED[name]);
      throw e; // overlap, day_marked and the rest have their own texts in dom.js
    }
    await load();
    say(ok);
  }, $(form));
}

async function sendOd(ev) {
  ev.preventDefault();
  const f = { date: $('#od-date').value, from: $('#od-from').value, to: $('#od-to').value, place: $('#od-place').value, reason: $('#od-reason').value };
  const problem = odProblem({ ...f, today: today(), holidays: state.holidays });
  if (problem) return fail(problem);
  const who = $('#od-for').value;
  await send('#od-form', 'od', async () => {
    await rpc('request_od', { p: { ...(who && { employee_id: who }), att_date: f.date, from: f.from, to: f.to, place: f.place.trim(), reason: f.reason.trim() } });
    $('#od-place').value = '';
    $('#od-reason').value = '';
  }, 'On-duty request sent. When it is approved, the day is marked OD.');
}

async function sendOt(ev) {
  ev.preventDefault();
  const who = $('#ot-for').value;
  if (!who) return fail('Pick the labourer.');
  const f = { date: $('#ot-date').value, from: $('#ot-from').value, to: $('#ot-to').value, note: $('#ot-note').value };
  const problem = overtimeProblem({ ...f, today: today(), now: fmtTime(new Date().toISOString()) });
  if (problem) return fail(problem);
  await send('#ot-form', 'ot', async () => {
    await rpc('request_overtime', { p: { employee_id: who, att_date: f.date, from: f.from, to: f.to, note: f.note.trim() } });
    $('#ot-note').value = '';
  }, 'Overtime added. It waits for approval.');
}

async function sendPm(ev) {
  ev.preventDefault();
  const f = { date: $('#pm-date').value, from: $('#pm-from').value, to: $('#pm-to').value, reason: $('#pm-reason').value };
  const problem = permissionProblem({ ...f, today: today(), holidays: state.holidays });
  if (problem) return fail(problem);
  const warning = permissionsInMonth(perms, f.date).warning; // before this one is counted
  await send('#pm-form', 'pm', async () => {
    await rpc('request_permission', { p: { att_date: f.date, from: f.from, to: f.to, reason: f.reason.trim() } });
    $('#pm-reason').value = '';
  }, `Permission request sent. HR will decide. ${warning}`.trim());
}

async function cancel(x) {
  await run(async () => {
    await x.cancel(x.r.id);
    await load();
    say(`Cancelled: ${x.text}, ${fmtDate(x.r.att_date)}.`);
  }, $('#od-form'));
}
