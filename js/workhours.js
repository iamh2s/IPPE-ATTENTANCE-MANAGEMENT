// Work hours (HR): view the rules by date and add a change. A change takes effect on a date today or later; earlier days keep their rules.
// Rules in force come from api.js (get_work_rules). Spec: docs/specs/I-work-hours.md.
import { rpc, state, loadWorkRules, label } from './api.js';
import { $, el, emptyRow, run, say, fail, today, addDays, fmtDate, fmtTime } from './dom.js';
import { fmtHours, dayRuleText, clock12 } from './hours.js';

export function init() {
  $('#wh-from').value = addDays(today(), 1); // the earliest date a change can take effect
  $('#wh-from').min = today();
  $('#wh-form').addEventListener('submit', submit);
}

export const show = render;

async function submit(ev) {
  ev.preventDefault();
  const from = $('#wh-from').value;
  const start = $('#wh-start').value; // 'HH:MM' from the time input
  if (!/^\d{2}:\d{2}$/.test(start)) return fail({ code: 'invalid_input' });
  if (from < today()) return fail({ code: 'rules_past' });
  const [h, m] = start.split(':').map(Number);
  await run(async () => {
    await rpc('set_work_rules', {
      p: {
        effective_from: from,
        start_min: h * 60 + m,
        grace_min: Number($('#wh-grace').value),
        full_min: Number($('#wh-full').value),
        lunch_min: Number($('#wh-lunch').value),
      },
    });
    await loadWorkRules();
    render();
    say(`Saved. The new rule applies from ${fmtDate(from)}.`);
  }, $('#wh-form'));
}

function render() {
  $('#wh-now').textContent = `Rule in force today: ${dayRuleText(today())}`;
  $('#wh-table tbody').replaceChildren(
    ...(state.rules.length ? [] : [emptyRow(7, 'No rules saved yet. The built-in rules apply.')]),
    ...state.rules.map((r) =>
      el(
        'tr',
        {},
        el('th', { scope: 'row' }, fmtDate(r.effective_from)),
        el('td', {}, clock12(r.start_min)),
        el('td', { class: 'num' }, `${r.grace_min} min`),
        el('td', {}, fmtHours(r.full_min)),
        el('td', {}, fmtHours(r.lunch_min)),
        el('td', {}, r.updated_by ? label(r.updated_by) : ''),
        el('td', {}, r.updated_at ? fmtTime(r.updated_at) : ''),
      ),
    ),
  );
}
