// The job-health notice on the HR dashboard (js/job-health.js): one line when a nightly job did not run correctly.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/job-health.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__jh.rpc(...a); export const state = globalThis.__jh.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

const STATE = { me: {} };
let node, calls, answer, n = 0;
const job = (o) => ({ job: 'auto-checkout', last_run: '2026-12-21T13:00:00Z', last_ok: true, fails_7d: 0, late: false, ...o });
beforeEach(() => {
  node = { textContent: 'OLD' };
  globalThis.document = { querySelector: (s) => (s === '#job-health' ? node : null) };
  calls = [];
  answer = [job({}), job({ job: 'night-close' }), job({ job: 'auto-absent' })];
  STATE.me = { id: 'boss', role: 'hr' };
  globalThis.__jh = { state: STATE, rpc: async (name, args) => { calls.push([name, args]); if (answer instanceof Error) throw answer; return structuredClone(answer); } };
});
const open = async () => (await import(`../js/job-health.js?n=${n++}`));

test('JH-01 all jobs fine: no notice', async () => {
  await (await open()).show();
  assert.deepEqual(calls, [['get_job_health', undefined]]);
  assert.equal(node.textContent, '');
});

test('JH-02 a failed job, then a late one: one notice, friendly names, last run in India time', async () => {
  answer = [job({ last_ok: false }), job({ job: 'night-close', late: true, last_run: '2026-12-20T18:35:00Z' }), job({ job: 'auto-absent' })];
  await (await open()).show();
  assert.equal(
    node.textContent,
    '6:30 PM auto check-out did not run correctly (last run 21 Dec 2026, 6:30 PM). Tell the developer. Night close did not run correctly (last run 21 Dec 2026, 12:05 AM). Tell the developer.',
  );
  assert.doesNotMatch(node.textContent, /Automatic absent marks/);
});

test('JH-03 the last run is shown as India time (IST), a job that never ran says so, an unknown job keeps its own name', async () => {
  const { jobNotice } = await open();
  assert.match(jobNotice([job({ last_ok: false, last_run: '2026-12-21T13:00:00Z' })]), /\(last run 21 Dec 2026, 6:30 PM\)/);
  assert.match(jobNotice([job({ job: 'auto-absent', late: true, last_run: null })]), /^Automatic absent marks did not run correctly \(never run\)\./);
  assert.match(jobNotice([job({ job: 'weekly-x', last_ok: false })]), /^weekly-x did not run correctly/);
  assert.equal(jobNotice([]), '');
});

test('JH-04 only HR asks: nothing is called for anyone else, and the notice is cleared', async () => {
  for (const role of ['supervisor', 'employee']) {
    STATE.me = { id: 'x', role };
    node.textContent = 'OLD';
    await (await open()).show();
    assert.equal(node.textContent, '');
  }
  assert.deepEqual(calls, []);
});

test('JH-05 an error from the call never blocks the dashboard: show() resolves and the notice is cleared', async () => {
  answer = Object.assign(new Error('boom'), { code: 'forbidden' });
  await (await open()).show();
  assert.equal(node.textContent, '');
});

test('JH-06 the page has the notice element at the top of the dashboard', () => {
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<p id="job-health" class="note warn" role="status"><\/p>\s*<section id="ci-card"/);
});

test('JH-07 the daily Google Drive backup has its own name; one that never ran shows nothing', async () => {
  const { jobNotice } = await open();
  assert.match(jobNotice([job({ job: 'drive-backup', last_ok: false })]), /^Daily backup to Google Drive did not run correctly \(last run /);
  assert.equal(jobNotice([job({ job: 'drive-backup', last_ok: null, late: false, last_run: null })]), '');
});
