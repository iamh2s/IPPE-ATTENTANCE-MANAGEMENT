// get_job_health: HR sees whether each pg_cron job ran, and ran well (devops: nobody learned when a job failed).
// PGlite has no pg_cron: each test adds a stand-in with the columns of pg_cron's cron.job and cron.job_run_details that matter.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP } from './harness.js';

const NOW = '2026-12-22T06:00:00Z';
const health = (w, who = w.hr) => w.db.withClock(NOW, () => w.db.rpc(who, 'get_job_health', {}));

async function fakeCron(db) {
  await db.exec(`create schema cron;
    create table cron.job (jobid bigint primary key, jobname text, schedule text, command text, username text default 'postgres', active boolean default true);
    create table cron.job_run_details (runid bigint primary key, jobid bigint, command text, status text, return_message text,
      start_time timestamptz, end_time timestamptz);
    insert into cron.job (jobid, jobname, schedule, command) values
      (1, 'auto-checkout', '0 13 * * *', 'select private.auto_checkout()'),
      (2, 'night-close', '35 18 * * *', 'select private.night_close()'),
      (3, 'auto-absent', '40 18 * * *', 'select private.auto_absent()');`);
}
const run = (db, runid, jobid, status, start) => db.sql(
  `insert into cron.job_run_details values ($1, $2, 'select 1', $3, 'secret detail', $4, $4::timestamptz + interval '1 second')`, [runid, jobid, status, start]);

describe('get_job_health', { skip: SKIP }, () => {
  test('HR gets one item per job; a failed last run is last_ok false; a run older than 26 h is late; never run is null, not late', async (t) => {
    const w = await world(t);
    await fakeCron(w.db);
    // runid rises with time, as pg_cron numbers its runs
    await run(w.db, 1, 2, 'failed', '2026-12-10T18:35:00Z');     // more than 7 days ago: not counted
    await run(w.db, 2, 1, 'succeeded', '2026-12-19T13:00:00Z');
    await run(w.db, 3, 2, 'succeeded', '2026-12-20T18:35:00Z');
    await run(w.db, 4, 1, 'succeeded', '2026-12-21T13:00:00Z');
    await run(w.db, 5, 2, 'failed', '2026-12-21T18:35:00Z');     // night-close failed last night
    const rows = (await health(w)).sort((a, b) => a.job.localeCompare(b.job));
    assert.deepEqual(rows.map((r) => ({ ...r, last_run: r.last_run && new Date(r.last_run).toISOString() })), [
      { job: 'auto-absent', last_run: null, last_ok: null, fails_7d: 0, late: false },
      { job: 'auto-checkout', last_run: '2026-12-21T13:00:00.000Z', last_ok: true, fails_7d: 0, late: false },
      { job: 'drive-backup', last_run: null, last_ok: null, fails_7d: 0, late: false },  // tests/db/drive_backup.test.js
      { job: 'night-close', last_run: '2026-12-21T18:35:00.000Z', last_ok: false, fails_7d: 1, late: false },
    ]);
    assert.ok(!JSON.stringify(rows).includes('secret detail') && !JSON.stringify(rows).includes('select'), 'no commands, no messages');

    await run(w.db, 6, 3, 'succeeded', '2026-12-21T03:59:00Z');  // 26 h and a minute before NOW
    const late = (await health(w)).find((r) => r.job === 'auto-absent');
    assert.deepEqual([late.last_ok, late.late], [true, true]);
  });

  test('an employee and a supervisor are refused, anon cannot call it', async (t) => {
    const w = await world(t);
    await fakeCron(w.db);
    await rejectsWith(health(w, w.e1), 'forbidden');
    await rejectsWith(health(w, w.sup), 'forbidden');
    await denied(w.db.rpc('anon', 'get_job_health', {}));
  });

  test('without pg_cron (a fresh project) HR gets the Drive backup alone', async (t) => {
    const w = await world(t);
    assert.deepEqual(await health(w), [{ job: 'drive-backup', last_run: null, last_ok: null, fails_7d: 0, late: false }]);
  });
});
