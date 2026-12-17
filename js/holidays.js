// Holidays: everyone sees the year's list; HR adds, renames and deletes. A holiday works like a Sunday everywhere else (js/holidays-rules.js).
import { rpc, state, loadHolidays } from './api.js';
import { $, el, emptyRow, run, say, fail, fill, today, fmtDate, weekday } from './dom.js';
import { holidayProblem, deleteWarning } from './holidays-rules.js';

let list = [];
let confirming = null; // the date whose Delete is waiting for a second click

const isHr = () => state.me.role === 'hr';
const year = () => $('#hol-year').value;

export function init() {
  $('#hol-year').addEventListener('change', show);
  $('#hol-form').addEventListener('submit', submit);
  $('#hol-clear').addEventListener('click', reset);
}

export async function show() {
  const y = Number(today().slice(0, 4));
  const picked = $('#hol-year').value || String(y);
  fill($('#hol-year'), [y - 1, y, y + 1, y + 2].map((n) => [String(n), String(n)]), picked);
  $('#hol-form').hidden = !isHr();
  const rows = await run(() => rpc('get_holidays', { p_from: `${year()}-01-01`, p_to: `${year()}-12-31` }), $('#sec-holidays'));
  if (!rows) return;
  list = rows;
  confirming = null;
  render();
}

function reset() {
  $('#hol-form').reset();
  $('#hol-form-h').textContent = 'Add a holiday';
}

function edit(h) {
  $('#hol-form-h').textContent = `Edit ${h.name}`;
  $('#hol-date').value = h.holiday_date;
  $('#hol-name').value = h.name;
  $('#hol-name').focus();
}

async function submit(ev) {
  ev.preventDefault();
  const f = { date: $('#hol-date').value, name: $('#hol-name').value, today: today() };
  const problem = holidayProblem(f);
  if (problem) return fail(problem);
  await run(async () => {
    try {
      await rpc('upsert_holiday', { p: { holiday_date: f.date, name: f.name.trim() } });
    } catch (e) {
      throw e.code === 'invalid_input' ? 'The holiday was not accepted. Check the date and write the name in plain text.' : e;
    }
    await loadHolidays(true);
    reset();
    $('#hol-year').value = f.date.slice(0, 4);
    await refresh();
    say(`Saved ${f.name.trim()} on ${fmtDate(f.date)}.`);
  }, $('#hol-form'));
}

async function remove(h) {
  await run(async () => {
    try {
      await rpc('delete_holiday', { p_date: h.holiday_date });
    } catch (e) {
      if (e.code !== 'invalid_input') throw e;
    } // invalid_input: someone else already removed it, so the list is simply refreshed
    await loadHolidays(true);
    await refresh();
    say(`Deleted ${h.name}, ${fmtDate(h.holiday_date)}.`);
    $('#hol-year').focus(); // the row is gone, so keep focus somewhere real
  }, $('#sec-holidays'));
}

async function refresh() {
  list = await rpc('get_holidays', { p_from: `${year()}-01-01`, p_to: `${year()}-12-31` });
  confirming = null;
  render();
}

function actions(h) {
  if (!isHr()) return '';
  if (confirming !== h.holiday_date) {
    return [
      el('button', { type: 'button', class: 'btn small', 'aria-label': `Edit ${h.name}`, onclick: () => edit(h) }, 'Edit'),
      el('button', { type: 'button', class: 'btn small', 'aria-label': `Delete ${h.name}`, onclick: () => ask(h) }, 'Delete'),
    ];
  }
  return [
    el('button', { type: 'button', class: 'btn small danger', 'aria-label': `Confirm delete ${h.name}`, onclick: () => remove(h) }, 'Confirm delete'),
    el('button', { type: 'button', class: 'btn small', 'aria-label': `Keep ${h.name}`, onclick: () => { confirming = null; render(); } }, 'Keep'),
  ];
}

function ask(h) {
  confirming = h.holiday_date;
  render();
  $(`tr[data-date="${h.holiday_date}"] .danger`)?.focus();
  const warning = deleteWarning(h.holiday_date, today());
  if (warning) say(warning, 'info');
}

function render() {
  $('#hol-cap').textContent = `Holidays in ${year()}`;
  $('#hol-table tbody').replaceChildren(
    ...(list.length ? [] : [emptyRow(4, isHr() ? `No holidays listed for ${year()}. Add the first one above.` : `No holidays listed for ${year()}.`)]),
    ...list.map((h) =>
      el(
        'tr',
        { 'data-date': h.holiday_date },
        el('th', { scope: 'row' }, fmtDate(h.holiday_date)),
        el('td', {}, weekday(h.holiday_date)),
        el('td', {}, h.name),
        el('td', { class: 'acts' }, actions(h)),
      ),
    ),
  );
}
