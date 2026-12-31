// My attendance: own month view, month totals, all-time comp-off balance. Every role.
import { rpc, state } from './api.js';
import { buildGrid, gridXlsx } from './grid.js';
import { $, el, chip, run, say, fail, errorText, emptyRow, onExport, download, downloadXlsx, stamp, today, monthRange, monthName, isMonth, days, weekday, fmtDate, addDays, positionBits } from './dom.js';
import { summarizeMonth, toCsv } from './report.js';
import { isOffDay, holidayName } from './holidays-rules.js';
import { FIELDS, WINDOW_DAYS, INVALID_REQUEST, canFix, fixProblem, fixArgs, changeText, statusLabel, askedOn } from './corrections.js';
import { holidayWorkStatus } from './extra-rules.js';
import { fmtTime, showTime, fmtHours, isLate, netMinutes, awayMinutes, dayNotes, lateCuts, cutText } from './hours.js';
import * as ask from './ask.js';
import * as askMore from './ask-more.js';

const fresh = stamp();
// One object, replaced whole only after a successful fetch: the month, its marks and the balance can never disagree.
let view = { ym: '', records: [], balance: 0, times: new Map(), checkins: [], work: new Map() };

export function init() {
  $('#my-month').value = today().slice(0, 7);
  $('#my-month').addEventListener('change', show);
  onExport($('#my-csv'), exportCsv);
  onExport($('#my-xlsx'), exportXlsx);
  onExport($('#my-pdf'), () => window.print());
  $('#fix-field').replaceChildren(...FIELDS.map(([k, label]) => el('option', { value: k }, label)));
  $('#fix-date').value = today();
  $('#fix-form').addEventListener('submit', sendFix);
  ask.init();
  askMore.init();
}

// "Fix my times": ask for a corrected time. Nothing changes until HR approves.
async function sendFix(ev) {
  ev.preventDefault();
  const f = { date: $('#fix-date').value, field: $('#fix-field').value, time: $('#fix-time').value, reason: $('#fix-reason').value };
  const problem = fixProblem({ ...f, today: today(), nowHm: fmtTime(new Date().toISOString()) });
  if (problem) return fail(problem);
  await run(async () => {
    const { p } = fixArgs(f);
    try {
      await rpc('request_correction', { p });
    } catch (e) {
      if (e?.code === 'duplicate') return fail('You already asked to fix this time on this day. Wait for the decision.'); // the shared text is about emails
      if (e?.code === 'invalid_input') return fail(INVALID_REQUEST); // the shared text says only "Invalid input."
      throw e;
    }
    $('#fix-time').value = '';
    $('#fix-reason').value = '';
    await loadMine();
    say('Request sent. HR will decide.');
  }, $('#fix-form'));
}

// A "Fix" button on a day fills the form for that day and moves focus into it.
function startFix(d) {
  $('#fix-date').value = d;
  $('#fix-form').scrollIntoView({ block: 'center' });
  $('#fix-field').focus();
}

// My own requests, all three states. A failure here only shows a note: the month view must still work.
async function loadMine() {
  try {
    const all = await rpc('get_corrections', { p_status: 'all', p_mine: true }); // newest first, only my own (HR would otherwise get the whole company, up to 1000 rows)
    const mine = all.filter((r) => r.employee_id === state.me.id); // belt and braces
    $('#fix-note').textContent = '';
    $('#fix-table tbody').replaceChildren(
      ...(mine.length ? [] : [emptyRow(5, 'You have not asked for any changes.')]),
      ...mine.map((r) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, fmtDate(r.att_date)),
          el('td', {}, changeText(r)),
          el('td', {}, r.reason),
          el('td', {}, el('span', { class: 'pill', 'data-on': r.status === 'approved' ? '1' : '0' }, statusLabel(r.status)), r.decided_by_name ? ` by ${r.decided_by_name}` : ''),
          el('td', {}, askedOn(r.created_at)),
        ),
      ),
    );
  } catch (e) {
    $('#fix-note').textContent = `Your requests could not be loaded. ${errorText(e)}`;
  }
}

export async function show() {
  const ym = $('#my-month').value;
  if (!isMonth(ym)) return fail('Enter a month as YYYY-MM.');
  $('#fix-date').max = today(); // every time: a page left open past midnight must not offer yesterday's limits
  $('#fix-date').min = addDays(today(), -WINDOW_DAYS);
  const [p_from, p_to] = monthRange(ym);
  const me = state.me.id;
  const ok = fresh();
  const res = await run(
    () => Promise.all([rpc('get_attendance', { p_from, p_to, p_employee: me }), rpc('get_comp_off', { p_employee: me }), rpc('get_checkins', { p_from, p_to, p_employee: me }), rpc('get_holiday_work_requests', { p_status: 'all' }).catch(() => [])]),
    $('#sec-my'),
  );
  if (!res || !ok()) return;
  view = { ym, records: res[0], balance: res[1][0]?.balance ?? 0, times: new Map(res[2].map((c) => [c.att_date, c])), checkins: res[2], work: new Map(res[3].filter((h) => h.employee_id === me).map((h) => [h.att_date, h])) }; // HR is sent everyone's: keep mine
  render(res[1][0] ?? { earned: 0, used: 0, balance: 0 });
  loadMine();
  ask.show();
  askMore.show();
}

function render(allTime) {
  const { ym, records } = view;
  const { codes, codeOf, me } = state;
  const sum = summarizeMonth(records, codes);
  const byDate = new Map(records.map((r) => [r.att_date, r]));
  const cuts = lateCuts(view.checkins, { marks: records, holidays: state.holidays }).byDate; // the payroll rule: not on a PERM or HL day

  $('#my-sum').replaceChildren(
    ...[
      ['Present days', sum.present],
      ['Days marked', sum.marked],
      ['Comp-off earned, all time', allTime.earned],
      ['Comp-off used, all time', allTime.used],
      ['Comp-off balance, all time', allTime.balance],
    ].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, String(v)))),
  );

  // Known codes in their sort order, then any code the table no longer lists.
  const order = [...codes.map((c) => c.code), ...Object.keys(sum.counts).filter((k) => !codeOf.has(k))].filter((k) => sum.counts[k]);
  $('#my-counts').replaceChildren(
    ...order.map((k) => el('li', {}, chip(k, codeOf.get(k)), ` ${codeOf.get(k)?.label ?? k}: ${sum.counts[k]}`)),
  );

  // Month grid, Monday first: leading blanks, then every day, then blanks to finish the last week.
  const cells = [...Array((new Date(`${ym}-01T00:00:00Z`).getUTCDay() + 6) % 7).fill(null), ...days(ym)];
  while (cells.length % 7) cells.push(null);
  $('#my-cal tbody').replaceChildren(
    ...Array.from({ length: cells.length / 7 }, (_, w) =>
      el(
        'tr',
        {},
        ...cells.slice(w * 7, w * 7 + 7).map((d) => {
          if (!d) return el('td', { class: 'pad' });
          const r = byDate.get(d);
          return el(
            'td',
            { class: [isOffDay(d, state.holidays) && 'sun', d === today() && 'today'].filter(Boolean).join(' ') || null },
            el('span', { class: 'dn' }, String(Number(d.slice(8)))),
            holidayName(d, state.holidayNames) && el('span', { class: 'hol' }, holidayName(d, state.holidayNames)),
            r && chip(r.status, codeOf.get(r.status)),
          );
        }),
      ),
    ),
  );

  $('#my-table caption').textContent = `Attendance for ${monthName(ym)}: ${me.full_name} (${me.emp_code})`;
  $('#my-table tbody').replaceChildren(
    ...days(ym).map((d) => {
      const r = byDate.get(d);
      const c = r && codeOf.get(r.status);
      const t = view.times.get(d);
      const at = (iso) => (iso ? showTime(iso) : '');
      const net = netMinutes(t);
      return el(
        'tr',
        { class: isOffDay(d, state.holidays) ? 'sun' : '' },
        el('th', { scope: 'row' }, fmtDate(d)),
        el('td', {}, weekday(d), holidayName(d, state.holidayNames) && el('span', { class: 'muted block' }, `Holiday: ${holidayName(d, state.holidayNames)}`)),
        el('td', {}, r ? [chip(r.status, c), ` ${c?.label ?? ''}`] : el('span', { class: 'muted' }, 'Not marked')),
        el('td', {}, at(t?.check_in), t && !isOffDay(d, state.holidays) && isLate(t.check_in) ? ' (late)' : '', el('span', { class: 'block' }, ...positionBits(t?.in_lat, t?.in_lng, t?.in_accuracy_m, fmtDate(d)))),
        el('td', {}, at(t?.check_out), t?.auto_out ? el('span', { class: 'muted' }, ' Auto') : ''),
        el('td', {}, awayMinutes(t) ? fmtHours(awayMinutes(t)) : ''),
        el('td', {}, net !== null ? fmtHours(net) : '', cuts.has(d) ? el('span', { class: 'muted block' }, cutText(cuts.get(d))) : '', dayNotes(t, today()).map((n) => el('span', { class: 'muted block' }, n))),
        el('td', {}, r?.note ?? '', view.work.has(d) && el('span', { class: 'muted block' }, `Holiday work: ${holidayWorkStatus(view.work.get(d))}`)),
        el('td', { class: 'no-print' }, canFix(d, today()) ? el('button', { type: 'button', class: 'btn small', 'aria-label': `Fix times for ${fmtDate(d)}`, onclick: () => startFix(d) }, 'Fix') : ''),
      );
    }),
  );
}

// Book1 layout with one row: me, a column per day, then totals.
const sheet = () => {
  const used = new Set(view.records.map((r) => r.status));
  const codes = state.codes.filter((c) => c.active || used.has(c.code));
  return buildGrid({ ym: view.ym, codes, notes: true, holidays: state.holidays, people: [{ ...state.me, balance: view.balance, records: view.records, checkins: view.checkins }] });
};

function exportCsv() {
  if (!view.records.length) return say('Nothing to export for this month.', 'info');
  const g = sheet();
  const name = `attendance-${view.ym}.csv`;
  download(name, toCsv(g.csv, g.columns));
  say(`Downloaded ${name}.`);
}

function exportXlsx() {
  if (!view.records.length) return say('Nothing to export for this month.', 'info');
  const name = `attendance-${view.ym}.xlsx`;
  downloadXlsx(name, gridXlsx(`ATTENDANCE - ${monthName(view.ym).toUpperCase()}`, sheet()));
  say(`Downloaded ${name}.`);
}
