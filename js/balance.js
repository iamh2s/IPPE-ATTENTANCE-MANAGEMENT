// The leave balance card on the Dashboard: my own CL, SL, EL (or when it unlocks) and comp-off, each as used and left, and HR's adjustments.
import { rpc, state } from './api.js';
import { $, el, today } from './dom.js';
import { balanceLines, adjustText } from './balance-rules.js';

export async function show() {
  let b = null;
  try {
    b = (await rpc('get_leave_balance', { p_employee: state.me.id }))?.[0] ?? null;
  } catch {} // the dashboard works without it: the card just stays hidden
  $('#bal-card').hidden = !b;
  if (!b) return;
  $('#bal-year').textContent = String(b.year);
  $('#bal-list').replaceChildren(
    ...balanceLines(b, today()).flatMap((l) => [
      el('dt', {}, l.label),
      el('dd', { class: l.over ? 'over' : '' }, l.text),
    ]),
  );
  $('#bal-adj').replaceChildren(...b.adjustments.map((a) => el('li', {}, `HR adjustment: ${adjustText(a)}`)));
}
