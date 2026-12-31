// Dashboard card: an ON/OFF switch (ON = checked in), for myself. OFF is not final: switch ON again the same day. After 6:30 PM only labourers may (their time is overtime). Times come from the server; this only shows them.
// Check-in sends the device position (if any) and the server decides whether it is inside a zone. While checked in, a ping every 2 minutes
// (page visible) lets the server check the person out when they leave the zone. Honest limit: a fake-location app can fool this.
import { rpc, state } from './api.js';
import { $, run, say, on, off, today, addDays, stamp, errorText } from './dom.js';
import { here, shouldPing, whereError } from './geo.js';
import { init as initZones } from './my-zones.js';
import { holidayCard } from './checkin-rules.js';
import { odWindowText } from './extra-rules.js';
import { inApp, startTracking, stopTracking } from './app-mode.js';
import { isOffDay } from './holidays-rules.js';
import { showTime, fmtHours, isLate, lateCuts, cutText, netMinutes, awayMinutes, isMissed, dayNotes, dayRuleText, actionText, stage, nowMin, EVENING_MIN } from './hours.js';

const fresh = stamp();
let row = null; // today's checkins row, or null
let missed = false; // yesterday was left open
let od = null; // an approved OD today: { from, to } (Spec R2), else null
let month = []; // this month's checkins rows, to count the 3rd late
let marks = null; // my marks this month ([{ att_date, status }]); null when they could not be read: no deduction is said then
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
const CLOSED = errorText({ code: 'checkin_closed' }); // "Check-in is not allowed for you."
const evening = (worker) => worker !== 'labour' && nowMin() >= EVENING_MIN; // the server decides (checkin_closed); this only greys the switch out

const ON = new Set(['working']); // the switch is ON from check-in until check-out

// cb runs after every successful action, so the dashboard can re-read its numbers.
export function init(cb) {
  if (cb) onChange = cb;
  initZones(); // "Show my zones": it loads nothing until the button is pressed
  on($('#ci-sw'), () => {
    if (acting) return; // a tap while a request runs: don't ask again
    const out = $('#ci-sw').getAttribute('aria-checked') === 'true';
    if (out && !confirm('Check out now?')) return;
    act(out ? 'check_out' : 'check_in', $('#ci-sw'));
  });
  setInterval(() => {
    ping(false);
    if (!acting && row) render(); // 6:30 PM passes: the Overtime label shows, or the switch closes
  }, 15000);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    if (!acting) await quiet(); // a check-in made on another device shows up
    ping(true); // back on the page: one at once
  });
}

// The 1st of the month (or yesterday) to tomorrow: a missed check-out is seen, and the 3rd late of the month is counted; only today's row drives the buttons.
async function fetchToday() {
  const t = today();
  const first = `${t.slice(0, 8)}01`;
  const [res, zones, mine] = await Promise.all([
    rpc('get_checkins', { p_from: first < addDays(t, -1) ? first : addDays(t, -1), p_to: addDays(t, 1), p_employee: state.me.id }),
    rpc('my_zones').catch(() => null), // only for the OD sentence: if it fails the card still works
    rpc('get_attendance', { p_from: first, p_to: addDays(t, 1), p_employee: state.me.id }).catch(() => null), // HL and PERM days are not counted late, as in payroll
  ]);
  return { row: res.find((r) => r.att_date === t) ?? null, missed: res.some((r) => isMissed(r, t)), month: res, marks: Array.isArray(mine) ? mine : null, od: zones?.od?.from !== undefined ? zones.od : null };
}

// Re-read without run(): run() clears the message line, and a refusal must stay on screen.
async function quiet() {
  const ok = fresh();
  try {
    const r = await fetchToday();
    if (!ok()) return;
    ({ row, missed, month, od, marks } = r);
  } catch {
    // keep what is shown; the next action or refresh will say what is wrong
  }
  render();
}

export async function show() {
  const ok = fresh();
  const res = await run(fetchToday, $('#ci-card'));
  if (!res || !ok()) return;
  ({ row, missed, month, od, marks } = res);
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
    return await rpc('check_in', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.accuracy ?? null, ...(inApp() && { p_app: true }) }); // no position: nulls, the server decides. The app says so: the website's check-in is refused (use_app) unless HR allowed it
  } catch (e) {
    if (e.code === 'location_unclear') {
      locNote = pos.error ? whereError(pos.error) : 'Allow location for this site in your browser, and turn on precise location in your phone settings.';
      render();
    }
    throw e;
  }
}

// The position goes with the OFF when there is one, but never delays it: after 2 s the OFF is sent without.
async function checkOut() {
  const pos = await Promise.race([here(), new Promise((r) => setTimeout(() => r({}), 2000))]);
  return rpc('check_out', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.accuracy ?? null });
}

async function act(name, btn) {
  if (acting) return;
  acting = true;
  locNote = '';
  busyText = { check_in: 'Checking in…', check_out: 'Checking out…' }[name] ?? '';
  if (busyText) render();
  try {
    const res = await run(() => (name === 'check_in' ? checkIn() : checkOut()), btn); // the pressed button shows busy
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
    const first = (res.on_at ?? res.check_in) === res.check_in; // ON again later in the day is not late
    say(actionText(name, res, isOffDay(today(), state.holidays)) + (name === 'check_in' && first && !isOffDay(today(), state.holidays) ? cutNote() : ''));
  } finally {
    acting = false;
    if (busyText) {
      busyText = ''; // refused: the switch stays as it was
      render();
    }
  }
}

// A location ping from the page (the website). Failures only change the small note under the card: no alert, nothing that interrupts the person.
// In the app the location service sends the readings instead (fromService), also with the phone locked.
async function ping(force) {
  if (inApp() || pinging || !row || row.att_date !== today()) return;
  if (!shouldPing({ stage: stage(row), visible: document.visibilityState === 'visible', last: lastPing, now: Date.now(), force })) return;
  pinging = true;
  lastPing = Date.now();
  try {
    const pos = await here();
    if (pos.error) locNote = `${whereError(pos.error)} Your position was not checked.`;
    else await sendPing(pos);
  } catch (e) {
    locNote = errorText(e);
  } finally {
    pinging = false;
    render();
  }
}

async function sendPing(pos) {
  const res = await rpc('ping_location', { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: pos.accuracy });
  if (res?.att_date === today()) row = res;
  zoneName = res?.zone_name ?? '';
  outside = res?.inside === false;
  locNote = '';
}

// A reading from the app's location service. An answer with a check_out (left the zone) puts the card to OFF, and render() stops the service.
async function fromService(pos) {
  if (pinging || !row || row.att_date !== today()) return;
  pinging = true;
  lastPing = Date.now();
  try {
    await sendPing(pos);
  } catch (e) {
    locNote = errorText(e);
  } finally {
    pinging = false;
    render();
  }
}

// The day costs half a day: one hour late, or the 3rd late of the month. ' 0.5 day deducted (…).' or ''; '' when the marks are not known.
function cutNote() {
  if (!row || !marks) return '';
  const kind = lateCuts([...month.filter((r) => r.att_date !== today()), row], { marks, holidays: state.holidays ?? new Set() }).byDate.get(today());
  return kind ? ` ${cutText(kind)}.` : '';
}

function render() {
  const s = stage(row);
  const offDay = isOffDay(today(), state.holidays); // no work hours apply on a Sunday or company holiday: nothing is late
  const late = () => !offDay && row && isLate(row.check_in) ? ' (late)' : '';
  const cut = () => (offDay ? '' : cutNote());
  const net = netMinutes(row);
  const text = {
    in: 'You have not checked in today.',
    working: `Checked in at ${row && showTime(row.check_in)}${late()}.${cut()}${outside ? ` ${OUTSIDE}` : zoneName ? ` Inside ${zoneName}.` : ''}`,
    done: net === null ? 'Switched OFF.' : `Switched OFF at ${showTime(row.check_out)}. Worked ${fmtHours(net)} so far today.`,
  }[s];
  const notes = [];
  const closed = evening(state.me.worker_type) && s !== 'working'; // after 6:30 PM, not a labourer: no ON, first or again
  if (s === 'done') {
    notes.push(...dayNotes(row, today()).map((n) => `${n}.`));
    if (cut()) notes.push(cut().trim());
    if (!closed) notes.push('Still working? Switch ON again.');
  }
  if (closed) notes.push(`${CLOSED}`);
  const day = holidayCard({ date: today(), holidays: state.holidays, worker: state.me.worker_type });
  if (s === 'in' && !day.closed && !offDay && !closed) notes.push(`${dayRuleText(today())} Check-in uses your location, so allow it when your browser asks.`);
  if (day.note) notes.push(day.note);
  if (od) notes.push(odWindowText(od));
  if (missed) notes.push('You missed a check-out yesterday. It counts no hours until a fix request is approved.');
  $('#ci-text').textContent = busyText || text;
  $('#ci-note').textContent = notes.join(' ');
  $('#ci-loc').textContent = row?.auto_out && row.check_out ? `You left the zone at ${showTime(row.check_out)} and were checked out.` : locNote;
  const sw = $('#ci-sw');
  const checked = ON.has(s);
  sw.setAttribute('aria-checked', checked);
  $('#ci-sw-t').textContent = checked ? 'ON' : 'OFF';
  $('#ci-ot').hidden = !(s === 'working' && state.me.worker_type === 'labour' && nowMin() >= EVENING_MIN && !offDay); // labourer ON after 6:30 PM: this time is overtime
  if (inApp()) (s === 'working' ? startTracking(fromService) : stopTracking()); // the service runs exactly while checked in
  off(sw, locked || closed || (s === 'in' && day.closed)); // closed: after 6:30 PM for everyone but labourers; day.closed: admin staff on a Sunday
}
