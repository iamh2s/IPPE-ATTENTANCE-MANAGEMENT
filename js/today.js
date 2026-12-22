// Today card (supervisors and HR): who has not checked in today. Two reads per refresh: get_attendance and get_checkins for today.
// Refreshes every 60 s while the page is visible; the timer stops when the page is hidden.
import { rpc, state } from './api.js';
import { $, el, run, stamp, today, fmtDate, weekday, initials } from './dom.js';
import { isOffDay } from './report.js';
import { groupToday, labelOf, rosterOf } from './today-rules.js';

const POLL_MS = 60000;
const fresh = stamp();
let card = null;
let active = false; // the signed-in person is a supervisor or HR
let timer = null;
let running = null; // the load in flight
let marks = new Map(); // employee id -> status code, today
let checks = new Map(); // employee id -> checkins row, today
let shown = { counts: '', groups: '' }; // what is on screen: the live region and the lists change only when this does
const opened = new Map(); // group -> its <details> is open (kept across refreshes)

// The dashboard's Refresh button calls refresh() (a failure goes to #alert). A check-in, the timer and the tab coming back call
// quiet(): it leaves the message line alone. An employee has no card: no reads.
export const refresh = () => active && load(true);
export const quiet = () => active && load(false);

export function init() {
  card = el(
    'section',
    { class: 'card', 'aria-labelledby': 'today-h' },
    el('h3', { id: 'today-h', tabindex: '-1' }, 'Today'),
    el('p', { id: 'today-sub', class: 'sub' }),
    el('ul', { id: 'today-counts', class: 'key-list', 'aria-live': 'polite' }),
    el('div', { id: 'today-groups' }),
    el('p', { id: 'today-note', class: 'note' }),
    el('p', { class: 'sub' }, 'Updates every minute while this page is open, and with Refresh above.'),
  );
  card.hidden = true;
  $('.dash').after(card); // below the check-in card, not above it
  document.addEventListener('visibilitychange', () => {
    if (!active) return;
    if (document.visibilityState === 'hidden') return stop();
    if (!$('#sec-dashboard').hidden) quiet();
    start();
  });
}

export function show() {
  active = state.me.role !== 'employee';
  card.hidden = !active;
  if (!active) return stop();
  quiet();
  if (document.visibilityState !== 'hidden') start();
}

const start = () => {
  stop();
  timer = setInterval(() => {
    if (!$('#sec-dashboard').hidden) quiet(); // the dashboard is not on screen: leave the reads alone
  }, POLL_MS);
};
const stop = () => {
  clearInterval(timer);
  timer = null;
};

// loud goes through run(), which clears and fills #alert. A background load calls rpc itself and keeps the last numbers.
// A background load that meets a running one is dropped (the running answer is kept). The Refresh button waits for it, then reads again.
async function load(loud) {
  while (card.getAttribute('aria-busy') === 'true') {
    if (!loud || !running) return;
    await running;
  }
  running = go(loud);
  return running;
}

async function go(loud) {
  const t = today();
  const ok = fresh();
  const get = () => Promise.all([rpc('get_attendance', { p_from: t, p_to: t }), rpc('get_checkins', { p_from: t, p_to: t })]);
  let res;
  if (loud) res = await run(get, card);
  else {
    card.setAttribute('aria-busy', 'true');
    try {
      res = await get();
    } catch {
      if (ok()) $('#today-note').textContent = 'Could not refresh just now. Showing the last numbers.';
    } finally {
      card.removeAttribute('aria-busy');
    }
  }
  if (!res || !ok()) return;
  $('#today-note').textContent = '';
  marks = new Map(res[0].map((r) => [r.employee_id, r.status]));
  checks = new Map(res[1].map((c) => [c.employee_id, c]));
  render(t);
}

function render(t) {
  const people = rosterOf(state);
  const groups = groupToday(people, marks, checks, isOffDay(t, state.holidays));
  const keys = Object.keys(groups);
  $('#today-sub').textContent = `${weekday(t)}, ${fmtDate(t)} · ${people.length} ${state.me.role === 'hr' ? 'people' : 'on your team'}`;
  const counts = keys.map((k) => `${groups[k].length} ${labelOf(k)}`).join(', ');
  if (counts !== shown.counts) {
    shown.counts = counts;
    $('#today-counts').replaceChildren(...keys.map((k) => el('li', {}, el('b', {}, String(groups[k].length)), ` ${labelOf(k)}`)));
  }
  const list = keys.map((k) => `${k}:${groups[k].map((p) => p.id)}`).join('|');
  if (list === shown.groups) return;
  shown.groups = list;
  $('#today-groups').replaceChildren(
    ...keys.map((k) => {
      const d = el(
        'details',
        { class: 'today-group', open: opened.get(k) ?? k === 'notIn' },
        el('summary', {}, `${labelOf(k)} (${groups[k].length})`),
        el('ul', { class: 'plain' }, ...groups[k].map((p) => el('li', {}, el('span', { class: 'av', 'aria-hidden': 'true' }, initials(p.full_name)), p.full_name))),
      );
      d.addEventListener('toggle', () => opened.set(k, d.open));
      return d;
    }),
  );
}
