// The backup button (js/backup.js): one year of records per file. The year reaches export_all, and the file says what it leaves out.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { today } from '../js/dom.js';
import { backupSheets } from '../js/backup-rules.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/backup.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__bk.rpc(...a);'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.fns[t] = f; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  click() {}
  remove() {}
}
const THIS_YEAR = Number(today().slice(0, 4));
let page, calls, n = 0;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t), body: new N('body') };
  calls = [];
  globalThis.__bk = { rpc: async (name, args) => { calls.push([name, args]); return { profiles: [{ id: 'a' }] }; } };
});
const open = async () => { const m = await import(`../js/backup.js?n=${n++}`); m.init(); };

test('BY-01 the year choice runs from this year back to 2026, this year first and chosen', async () => {
  await open();
  const years = page['#bk-year'].kids.map((o) => o.kids[0]);
  assert.equal(years[0], String(THIS_YEAR));
  assert.equal(years.at(-1), '2026');
  assert.equal(page['#bk-year'].value, String(THIS_YEAR));
});

test('BY-02 the chosen year reaches export_all, and the message and file name say which year', async () => {
  await open();
  page['#bk-year'].value = '2026';
  page['#bk-btn'].fns.click();
  await flush();
  assert.deepEqual(calls, [['export_all', { p_year: 2026 }]]);
  assert.equal(page['#alert'].textContent, '');
  assert.match(page['#status'].textContent, /^Backup of 2026 downloaded/);
});

test('BY-03 the info sheet names the year and says check-ins and the audit log are in the nightly Drive backup', () => {
  const [info] = backupSheets({ profiles: [] }, '2026-12-22', 2026);
  const text = info.rows.map((r) => r.map((c) => c.v).join('|')).join('\n');
  assert.match(text, /Records of year\|2026/);
  assert.match(text, /Check-ins and the audit log are not in this file\. They are in the nightly Google Drive backup\./);
});

test('BY-04 the page labels the choice so HR knows the file holds one year', () => {
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<label class="field"><span>Year of records in the file<\/span><select id="bk-year"><\/select><\/label>/);
});
