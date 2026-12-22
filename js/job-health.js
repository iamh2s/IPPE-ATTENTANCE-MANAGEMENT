// HR dashboard: one notice at the top when a scheduled job did not run correctly (get_job_health, HR only).
// Nobody else asks, and a failed call only clears the notice: the dashboard never waits on this.
import { rpc, state } from './api.js';
import { $, fmtTime } from './dom.js';

const NAMES = { 'auto-checkout': '6:30 PM auto check-out', 'night-close': 'Night close', 'auto-absent': 'Automatic absent marks', 'drive-backup': 'Daily backup to Google Drive' };

// '' when every job is fine. fmtTime shows India time.
export const jobNotice = (jobs) =>
  jobs
    .filter((j) => j.last_ok === false || j.late === true)
    .map((j) => `${NAMES[j.job] ?? j.job} did not run correctly (${j.last_run ? `last run ${fmtTime(j.last_run)}` : 'never run'}). Tell the developer.`)
    .join(' ');

export async function show() {
  let text = '';
  if (state.me.role === 'hr') {
    try {
      text = jobNotice(await rpc('get_job_health'));
    } catch {
      // the dashboard works without it
    }
  }
  $('#job-health').textContent = text;
}
