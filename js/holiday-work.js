// HR's Dashboard line: how many holiday-work requests wait, linking to Requests. Hidden for everyone else and when it cannot be read.
// The line keeps what it showed while the new number loads, so it does not flicker on every visit.
import { rpc, state } from './api.js';
import { $ } from './dom.js';
import { holidayWaitingText } from './extra-rules.js';

export async function show() {
  const card = $('#hw-card');
  if (state.me.role !== 'hr') return void (card.hidden = true);
  try {
    const waiting = (await rpc('get_holiday_work_requests', { p_status: 'pending' })).length;
    $('#hw-link').textContent = holidayWaitingText(waiting);
    card.hidden = !waiting;
  } catch {
    card.hidden = true; // the dashboard works without it
  }
}
