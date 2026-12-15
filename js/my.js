// My attendance: own month view, month totals, all-time comp-off balance. Every role.
import { rpc, state } from './api.js';
import { $, el, chip, run, say, fail, onExport, download, stamp, today, monthRange, monthName, isMonth, days, weekday, fmtDate } from './dom.js';
import { isSunday, summarizeMonth, compOffBalance, toCsv } from './report.js';

const fresh = stamp();
let records = [];
let ym = '';

export function init() {
  $('#my-month').value = today().slice(0, 7);
  $('#my-month').addEventListener('change', show);
  onExport($('#my-csv'), exportCsv);
  onExport($('#my-pdf'), () => window.print());
}

export async function show() {
  ym = $('#my-month').value;
  if (!isMonth(ym)) return fail('Enter a month as YYYY-MM.');
  const [p_from, p_to] = monthRange(ym);
  const me = state.me.id;
  const ok = fresh();
  const res = await run(
    () => Promise.all([rpc('get_attendance', { p_from, p_to, p_employee: me }), rpc('get_comp_off', { p_employee: me })]),
    $('#sec-my'),
  );
  if (!res || !ok()) return;
  records = res[0];
  render(res[1][0] ?? { balance: 0 });
}

function render(allTime) {
  const { codes, codeOf, me } = state;
  const sum = summarizeMonth(records, codes);
  const co = compOffBalance(records, codes);
  const byDate = new Map(records.map((r) => [r.att_date, r]));

  $('#my-sum').replaceChildren(
    ...[
      ['Present days', sum.present],
      ['Days marked', sum.marked],
      ['Comp-off earned this month', co.earned],
      ['Comp-off used this month', co.used],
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
            { class: [isSunday(d) && 'sun', d === today() && 'today'].filter(Boolean).join(' ') || null },
            el('span', { class: 'dn' }, String(Number(d.slice(8)))),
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
      return el(
        'tr',
        { class: isSunday(d) ? 'sun' : '' },
        el('th', { scope: 'row' }, fmtDate(d)),
        el('td', {}, weekday(d)),
        el('td', {}, r ? [chip(r.status, c), ` ${c?.label ?? ''}`] : el('span', { class: 'muted' }, 'Not marked')),
        el('td', {}, r?.note ?? ''),
      );
    }),
  );
}

function exportCsv() {
  if (!records.length) return say('Nothing to export for this month.', 'info');
  const { me, codeOf } = state;
  const rows = records.map((r) => ({
    emp_code: me.emp_code,
    full_name: me.full_name,
    date: r.att_date,
    day: weekday(r.att_date),
    status: r.status,
    label: codeOf.get(r.status)?.label,
    note: r.note,
  }));
  const name = `attendance-${ym}.csv`;
  download(name, toCsv(rows, ['emp_code', 'full_name', 'date', 'day', 'status', 'label', 'note']));
  say(`Downloaded ${name}.`);
}
