// Dashboard: today's numbers, this week, this month, the team, comp-off. Every role.
// Two reads per session (get_attendance for the week and month, get_comp_off for me), then cached; Refresh and a save on Mark re-read.
import { rpc, state } from './api.js';
import { $, el, family, initials, run, off, on, say, stamp, today, addDays, fmtDate, fmtTime, weekday } from './dom.js';
import * as checkin from './checkin.js';
import { tenureBadge } from './tenure.js';
import * as balance from './balance.js';
import * as holidayWork from './holiday-work.js';
import * as overtime from './overtime.js';
import * as jobHealth from './job-health.js';
import * as todayCard from './today.js';
import { rosterOf } from './today-rules.js';
import { audience, compTip, UNMARKED_TIP } from './dash-tips.js';

const fresh = stamp();
let cache = null; // { day, rows, co }
let seq = 0;
let running = null; // the load in flight

// Called after a save on Mark: the numbers are stale, and so is the bell.
export const invalidate = () => {
  cache = null;
  $('#bell').hidden = true;
};

// ---- who the numbers are about: HR everyone, a supervisor their team, an employee only themselves ----
const roster = () => rosterOf(state);

// ---- counting: every status code falls in one bucket, by its colour family ----
const BUCKET = { green: 'present', red: 'absent', amber: 'leave', violet: 'leave', blue: 'leave', gray: 'holiday' };
const bucket = (code) => (code === 'WFH' || code === 'OD' ? 'remote' : code === 'P' ? 'present' : BUCKET[family(code, state.codeOf.get(code))]);
const tally = (rows) => {
  const t = { present: 0, remote: 0, absent: 0, leave: 0, holiday: 0 };
  for (const r of rows) t[bucket(r.status)]++;
  return t;
};
// Holidays are not working days: they stay out of the percentages.
const counted = (t) => t.present + t.remote + t.absent + t.leave;
const share = (t) => (counted(t) ? Math.round(((t.present + t.remote) / counted(t)) * 100) : null);
const monday = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function init() {
  const tip = $('#tip');
  const bars = $('#week-bars');
  const hide = () => (tip.hidden = true);
  // The tip follows the bar, whether it is hovered or focused; Escape dismisses it (WCAG 1.4.13).
  const showTip = (ev) => {
    const li = ev.target.closest('li');
    if (!li) return;
    const card = bars.closest('.rel').getBoundingClientRect();
    const r = li.getBoundingClientRect();
    tip.textContent = li.getAttribute('aria-label');
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.setProperty('left', `${Math.max(half, Math.min(r.left - card.left + r.width / 2, card.width - half))}px`);
    tip.style.setProperty('top', `${r.top - card.top + 28}px`);
  };
  bars.addEventListener('pointerover', showTip);
  bars.addEventListener('focusin', showTip);
  bars.addEventListener('pointerleave', hide);
  bars.addEventListener('focusout', hide);
  bars.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
  $('#dash-q').addEventListener('input', filter);
  checkin.init(() => {
    cache = null; // a check-in changes today's numbers
    load(false);
    todayCard.quiet();
  });
  todayCard.init();
  on($('#dash-refresh'), async () => {
    const btn = $('#dash-refresh');
    off(btn, true); // 10 s pause: Refresh costs 5 reads (+2 a minute from the Today poll), so at most 6 x 5 + 2 = 32 of the 60 reads a minute
    setTimeout(() => off(btn, false), 10000);
    btn.textContent = 'Refreshing…';
    // Refresh re-reads the check-in card too
    await Promise.allSettled([checkin.show(), todayCard.refresh(), balance.show(), holidayWork.show(), overtime.show(), jobHealth.show(), load(true)]);
    btn.textContent = 'Refresh';
    if (!$('#alert').textContent) say(`Refreshed ${fmtTime(new Date())}.`, 'info'); // a failure keeps its own message
  });
}

// The quick buttons are links in index.html; show the ones for this person.
function quick() {
  const who = audience(state.me);
  for (const li of $('#quick').children) li.hidden = !li.dataset.for.split(' ').some((w) => who.includes(w));
}

export async function show() {
  quick();
  checkin.show();
  todayCard.show();
  balance.show();
  holidayWork.show();
  overtime.show();
  jobHealth.show();
  if (cache?.day === today()) render(false);
  else await load(false);
}

// A background load that meets a running one is dropped. Refresh (announce) waits for it, then reads again.
async function load(announce) {
  while ($('#sec-dashboard').getAttribute('aria-busy') === 'true') {
    if (!announce || !running) return;
    await running;
  }
  running = go(announce);
  return running;
}

async function go(announce) {
  const t = today();
  const mon = monday(t);
  const monthStart = `${t.slice(0, 8)}01`;
  const hr = state.me.role === 'hr'; // HR's dashboard is today only: no week chart, month gauge or comp-off card
  const p_from = hr ? t : monthStart < mon ? monthStart : mon; // the month and the week may start in different months
  const p_to = hr ? t : addDays(mon, 6);
  const p_employee = state.me.id;
  const ok = fresh();
  const res = await run(() => Promise.all([rpc('get_attendance', { p_from, p_to }), hr ? [] : rpc('get_comp_off', { p_employee })]), $('#sec-dashboard'));
  if (!res || !ok()) return;
  cache = { day: t, rows: res[0], co: res[1][0] ?? { earned: 0, used: 0, balance: 0 } };
  render(announce);
}

function render(announce) {
  const { me } = state;
  const t = today();
  const team = roster();
  const ids = new Set(team.map((p) => p.id));
  const byDate = new Map();
  for (const r of cache.rows) {
    if (!ids.has(r.employee_id)) continue;
    if (!byDate.has(r.att_date)) byDate.set(r.att_date, []);
    byDate.get(r.att_date).push(r);
  }
  const todays = byDate.get(t) ?? [];
  const tt = tally(todays);
  const solo = me.role === 'employee';
  const hr = me.role === 'hr';

  $('#dash-sub').textContent = `${weekday(t)}, ${fmtDate(t)} · ${solo ? 'Your attendance' : me.role === 'hr' ? `Everyone (${team.length})` : `Your team (${team.length})`}`;

  $('#dash-tenure').replaceChildren(...[tenureBadge(me.doj, me.date_of_leaving)].filter(Boolean)); // my own band, from my own date of joining

  // 1. Four stat cards
  const subs = {
    present: solo ? (todays.length ? 'Marked today' : 'Not marked yet') : `${todays.length} of ${team.length} marked`,
    absent: 'A, LOP',
    leave: 'CL, SL, HL, PERM, CO',
    remote: 'WFH, OD',
  };
  for (const k of ['present', 'absent', 'leave', 'remote']) {
    count($(`#dash-stats [data-k="${k}"]`), tt[k]);
    $(`#dash-stats [data-s="${k}"]`).textContent = subs[k];
  }

  const rowOf = new Map(todays.map((r) => [r.employee_id, r]));
  for (const id of ['card-week', 'card-gauge', 'team-card', 'co-card']) $(`#${id}`).hidden = hr;
  if (!hr) charts(byDate, todays, team, rowOf);

  const missing = solo ? [] : team.filter((p) => !rowOf.has(p.id));
  $('#unmarked-card').hidden = solo;
  $('#unmarked-tip').textContent = UNMARKED_TIP[me.role] ?? '';
  $('#stats-tip').hidden = !hr;
  $('#unmarked-list').replaceChildren(...missing.slice(0, 6).map((p) => el('li', {}, el('span', { class: 'av', 'aria-hidden': 'true' }, initials(p.full_name)), el('span', { class: 'nm' }, p.full_name))));
  $('#unmarked-more').hidden = missing.length > 0 && missing.length <= 6;
  $('#unmarked-more').textContent = missing.length ? `and ${missing.length - 6} more` : 'Everyone is marked for today.';
  $('#unmarked-go').hidden = !missing.length;
  $('#bell').hidden = solo || !missing.length;
  $('#bell-n').textContent = String(missing.length);
  $('#bell-t').textContent = `${missing.length} ${missing.length === 1 ? 'person is' : 'people are'} not marked today`;

  if (announce) $('#dash-live').textContent = `Dashboard updated. Present ${tt.present}, absent ${tt.absent}, on leave ${tt.leave}, working from home or on duty ${tt.remote}.`;
}

// The week chart, the month gauge, the team list and the comp-off card: everyone but HR.
function charts(byDate, todays, team, rowOf) {
  const { codeOf } = state;
  const t = today();
  const me = state.me;
  // 2. Weekly bars
  const mon = monday(t);
  $('#week-range').textContent = `${fmtDate(mon)} – ${fmtDate(addDays(mon, 6))}`;
  $('#week-bars').replaceChildren(
    ...Array.from({ length: 7 }, (_, i) => {
      const d = addDays(mon, i);
      const w = tally(byDate.get(d) ?? []);
      const pct = d > t ? null : share(w); // upcoming days and holidays have nothing to measure
      const why = d > t ? 'upcoming' : w.holiday && !counted(w) ? 'holiday' : 'nothing marked';
      const fill = el('span', { class: 'fill' });
      if (pct !== null) fill.style.setProperty('--h', `${pct}%`);
      return el(
        'li',
        {
          class: [pct === null && 'hatch', d === t && 'now'].filter(Boolean).join(' ') || null,
          tabindex: '0',
          'aria-label': `${weekday(d)} ${fmtDate(d)}: ${pct === null ? why : `${pct}% present, ${w.present + w.remote} of ${counted(w)} marked`}`,
        },
        el('span', { class: 'pct', 'aria-hidden': 'true' }, pct === null ? '–' : `${pct}%`),
        el('span', { class: 'track', 'aria-hidden': 'true' }, fill),
        el('span', { class: 'name', 'aria-hidden': 'true' }, weekday(d)),
      );
    }),
  );

  // 3. Month-to-date gauge
  const month = [...byDate].filter(([d]) => d.startsWith(t.slice(0, 7)) && d <= t).flatMap(([, rs]) => rs);
  const mt = tally(month);
  const n = counted(mt);
  const gp = mt.present + mt.remote;
  const pct = share(mt);
  const g = $('#gauge');
  for (const [prop, v] of [['--a', gp], ['--b', mt.leave], ['--c', mt.absent]]) g.style.setProperty(prop, `${n ? (v / n) * 180 : 0}deg`);
  $('#gauge-pct').textContent = pct === null ? '–' : `${pct}%`;
  $('#gauge-range').textContent = `1 – ${fmtDate(t)}`;
  $('#gauge-key').replaceChildren(
    ...[['present', 'Present', gp], ['leave', 'Leave', mt.leave], ['absent', 'Absent', mt.absent]].map(([k, label, v]) => el('li', {}, el('i', { class: `k-${k}`, 'aria-hidden': 'true' }), `${label} ${v}`)),
  );
  $('#gauge-text').textContent = n ? `This month so far: ${pct}% present. ${gp} present or working away, ${mt.leave} on leave, ${mt.absent} absent, out of ${n} marks.` : 'Nothing is marked this month yet.';

  // 4. Team list with today's status
  const items = team.map((p) => {
    const r = rowOf.get(p.id);
    const c = r && codeOf.get(r.status);
    const li = el(
      'li',
      {},
      el('span', { class: 'av', 'aria-hidden': 'true' }, initials(p.full_name)),
      el('div', {}, el('span', { class: 'nm' }, p.full_name), el('span', { class: 'sub' }, [p.emp_code, p.department].filter(Boolean).join(' · '))),
      r ? el('span', { class: 'st', 'data-fam': family(r.status, c) }, el('b', {}, r.status), c?.label ?? '') : el('span', { class: 'st none' }, 'Not marked'),
    );
    li.dataset.k = `${p.full_name} ${p.emp_code} ${p.department ?? ''}`.toLowerCase();
    return li;
  });
  $('#team-list').replaceChildren(...items);
  $('#team-list').hidden = !team.length;
  $('#team-empty').hidden = !!team.length;
  $('#team-empty').textContent = me.role === 'hr' ? 'No active employees yet. Add people under People.' : 'No active employees are assigned to you. Ask HR to assign your team.';
  filter();

  // 5. Comp-off
  const { balance, earned, used } = cache.co;
  $('#co-big').textContent = String(balance);
  $('#co-tip').textContent = compTip(me);
  $('#co-text').textContent = balance > 0 ? `comp-off day${balance === 1 ? '' : 's'} available. ${earned} earned, ${used} used.` : `No comp-off days available. ${earned} earned, ${used} used.`;
}

// The top-bar search filters the team list; the count says how many are showing.
function filter() {
  const q = $('#dash-q').value.trim().toLowerCase();
  const rows = [...$('#team-list').children];
  let shown = 0;
  for (const li of rows) {
    li.hidden = !!q && !li.dataset.k.includes(q);
    shown += !li.hidden;
  }
  $('#team-count').textContent = q ? `${shown} of ${rows.length}` : `${rows.length}`;
}

// Count-up: the digits animate (hidden from screen readers); the final number is always in the text for them.
function count(node, n) {
  const mine = String(++seq);
  node.dataset.run = mine;
  const shown = el('span', { 'aria-hidden': 'true' }, reduced() ? String(n) : '0');
  node.replaceChildren(shown, el('span', { class: 'sr-only' }, String(n)));
  if (reduced() || !n) return (shown.textContent = String(n));
  const t0 = performance.now();
  const step = (now) => {
    if (node.dataset.run !== mine) return;
    const k = Math.min((now - t0) / 600, 1);
    shown.textContent = String(Math.round(n * (1 - (1 - k) ** 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
