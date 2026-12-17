// Dashboard card: an ON/OFF switch (ON = checked in) for check in and check out, and a lunch button, for myself. Times come from the server; this only shows them.
// Check-in sends the device position (if any) and the server decides whether it is inside a zone. While checked in, a ping every 2 minutes
// (page visible, not on lunch) lets the server check the person out when they leave the zone. Honest limit: a fake-location app can fool this.
import { rpc, state } from './api.js';
import { $, run, say, on, off, today, addDays, stamp, errorText } from './dom.js';
import { here, shouldPing, whereError } from './geo.js';
import { holidayCard } from './checkin-rules.js';
import { isOffDay } from './holidays-rules.js';
import { showTime, fmtHours, isLate, netMinutes, lunchMinutes, isMissed, dayNotes, dayRuleText, actionText, stage } from './hours.js';

const fresh = stamp();
let row = null; // today's checkins row, or null
let missed = false; // yesterday was left open
let zoneName = ''; // from the last check_in or ping_location answer
let outside = false; // the last answer said inside === false (a missing value counts as not outside)
let locNote = ''; // small location note (never a pop-up)
let lastPing = null;
let pinging = false;
let pingedOnLoad = false;
let acting = false; // one action at a time
let busyText = ''; // "Checking in…" while a switch action runs
let locked = false; // the controls stay off for a moment after an action: a second tap on the new button is nearly always a double tap
let onChange = () => {};
const LOCK_MS = 1500;
const OUTSIDE = 'You are outside the zone. Go back or you will be checked out.';
const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// the lunch button per stage: [RPC, label]; the switch is ON from check-in until check-out
const LUNCH = { working: ['start_lunch', 'Start lunch'], lunch: ['end_lunch', 'End lunch'] };
const ON = new Set(['working', 'lunch', 'out']);

// cb runs after every successful action, so the dashboard can re-read its numbers.
export function init(cb) {
  if (cb) onChange = cb;
  on($('#ci-sw'), () => {
    if (acting) return; // a tap while a request runs: don't ask again
    const out = $('#ci-sw').getAttribute('aria-checked') === 'true';
    if (out && !confirm("Check out now? You can't check in again today.")) return;
    act(out ? 'check_out' : 'check_in', $('#ci-sw'));
  });
  on($('#ci-lunch'), () => act($('#ci-lunch').dataset.rpc, $('#ci-lunch')));
  setInterval(() => ping(false), 15000);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    if (!acting) await quiet(); // a check-in made on another device shows up
    ping(true); // back on the page: one at once
  });
}

// Yesterday..tomorrow, so a missed check-out is seen; only today's row drives the buttons.
async function fetchToday() {
  const t = today();
  const res = await rpc('get_checkins', { p_from: addDays(t, -1), p_to: addDays(t, 1), p_employee: state.me.id });
  return { row: res.find((r) => r.att_date === t) ?? null, missed: res.some((r) => isMissed(r, t)) };
}

// Re-read without run(): run() clears the message line, and a refusal must stay on screen.
async function quiet() {
  const ok = fresh();
  try {
    const r = await fetchToday();
    if (!ok()) return;
    ({ row, missed } = r);
  } catch {
    // keep what is shown; the next action or refresh will say what is wrong
  }
  render();
}

export async function show() {
  const ok = fresh();
  const res = await run(fetchToday, $('#ci-card'));
  if (!res || !ok()) return;
  ({ row, missed } = res);
  render();
  if (!pingedOnLoad) {
    pingedOnLoad = true;
    ping(true); // after a reload, one ping at once so "Inside <zone>" shows again (only when checked in and the page is visible)
  }
}

// The position first (a few seconds), then check_in. No position (denied, off, timed out) still calls check_in with nulls: the server decides.
async function checkIn() {
  $('#ci-loc').textContent = 'Finding your location...';
  const pos = await here();
  render(); // puts the usual location note back
  try {
    return await rpc('check_in', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.accuracy ?? null }); // no position: nulls, the server decides
  } catch (e) {
    if (e.code === 'location_unclear') {
      locNote = pos.error ? whereError(pos.error) : 'Allow location for this site in your browser, and turn on precise location in your phone settings.';
      render();
    }
    throw e;
  }
}

async function act(name, btn) {
  if (acting) return;
  acting = true;
  locNote = '';
  busyText = { check_in: 'Checking in…', check_out: 'Checking out…' }[name] ?? '';
  if (busyText) render();
  try {
    const res = await run(() => (name === 'check_in' ? checkIn() : rpc(name)), btn); // the pressed button shows busy
    if (!res) return await quiet(); // refused (for example already checked in): catch up with the server, keep the message
    busyText = '';
    row = res;
    zoneName = res.zone_name ?? '';
    outside = res.inside === false;
    lastPing = Date.now();
    locked = true;
    setTimeout(() => {
      locked = false;
      render();
    }, LOCK_MS);
    render(); // clears the old lock state, then sets the new one
    if (btn.hidden) $('#ci-sw').focus(); // the pressed button went away: do not drop focus on the page
    onChange(); // first: the dashboard's re-read clears the message line when it starts, so the result is said after it
    say(actionText(name, res, isOffDay(today(), state.holidays)));
  } finally {
    acting = false;
    if (busyText) {
      busyText = ''; // refused: the switch stays as it was
      render();
    }
  }
}

// A location ping. Failures only change the small note under the card: no alert, nothing that interrupts the person.
async function ping(force) {
  if (pinging || !row || row.att_date !== today()) return;
  if (!shouldPing({ stage: stage(row), visible: document.visibilityState === 'visible', last: lastPing, now: Date.now(), force })) return;
  pinging = true;
  lastPing = Date.now();
  try {
    const pos = await here();
    if (pos.error) locNote = `${whereError(pos.error)} Your position was not checked.`;
    else {
      const res = await rpc('ping_location', { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: pos.accuracy });
      if (res?.att_date === today()) row = res;
      zoneName = res?.zone_name ?? '';
      outside = res?.inside === false;
      locNote = '';
    }
  } catch (e) {
    locNote = errorText(e);
  } finally {
    pinging = false;
    const held = document.activeElement; // an auto check-out hides the lunch button: do not drop focus on the page
    render();
    if (held?.hidden && held === $('#ci-lunch')) $('#ci-sw').focus();
  }
}

function render() {
  const s = stage(row);
  const offDay = isOffDay(today(), state.holidays); // no work hours apply on a Sunday or company holiday: nothing is late
  const late = () => !offDay && row && isLate(row.check_in) ? ' (late)' : '';
  const net = netMinutes(row);
  const text = {
    in: 'You have not checked in today.',
    working: `Checked in at ${row && showTime(row.check_in)}${late()}.${outside ? ` ${OUTSIDE}` : zoneName ? ` Inside ${zoneName}.` : ''}`,
    lunch: `On lunch since ${row?.lunch_start && showTime(row.lunch_start)}.`,
    out: `Back from lunch after ${fmtHours(lunchMinutes(row))}. Checked in at ${row && showTime(row.check_in)}${late()}.${outside ? ` ${OUTSIDE}` : ''}`,
    done: net === null ? 'Done for today.' : `Done for today. Checked out at ${showTime(row.check_out)}. Worked ${fmtHours(net)}.`,
  }[s];
  const notes = [];
  if (s === 'lunch') notes.push('End your lunch first.');
  if (s === 'done') {
    notes.push(...dayNotes(row, today()).map((n) => `${n}.`));
  }
  const day = holidayCard({ date: today(), holidays: state.holidays, worker: state.me.worker_type });
  if (s === 'in' && !day.closed && !offDay) notes.push(`${dayRuleText(today())} Check-in uses your location, so allow it when your browser asks.`);
  if (day.note) notes.push(day.note);
  if (missed) notes.push('You missed a check-out yesterday. It counts no hours until a fix request is approved.');
  $('#ci-text').textContent = busyText || text;
  $('#ci-note').textContent = notes.join(' ');
  $('#ci-loc').textContent = row?.auto_out && row.check_out ? `You left the zone at ${showTime(row.check_out)} and were checked out.` : locNote;
  const sw = $('#ci-sw');
  const checked = ON.has(s);
  sw.setAttribute('aria-checked', checked);
  $('#ci-sw-t').textContent = checked ? 'ON' : 'OFF';
  off(sw, locked || s === 'lunch' || s === 'done' || (s === 'in' && day.closed)); // lunch: end it first; done: no second check-in today; closed: staff on a Sunday
  const l = $('#ci-lunch');
  const next = LUNCH[s];
  l.hidden = !next;
  off(l, locked);
  if (next) {
    l.dataset.rpc = next[0];
    l.textContent = next[1];
  }
}
