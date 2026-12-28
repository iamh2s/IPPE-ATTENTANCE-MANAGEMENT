// Spec O5, O12-O15: deleting a zone takes two steps, both by the person: ask for a code by email, then type it. js/zones.js is the real file,
// js/api.js is a stand-in server. The map is switched off here (it has its own tests): the delete screen must not depend on it.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { errorText } from '../js/dom.js';

const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__zd.rpc(...a); export const state = globalThis.__zd.state;'), shortCircuit: true };
      if (c.parentURL.includes('/js/map.js') && s === './map-loader.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const loadLeaflet = () => Promise.reject(new Error("map_unavailable"));'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.checked = true; this.hidden = false; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  fire(t, ev = {}) { for (const f of this.fns[t] ?? []) f({ preventDefault() {}, ...ev }); }
  click() { this.fire('click'); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  reset() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

const Z1 = { id: 1, name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150, scope: 'everyone', active: true, created_by_name: 'Hari', can_edit: true };
const Z2 = { id: 2, name: 'Read only site', lat: 13.05, lng: 80.2, radius_m: 300, scope: 'everyone', active: true, created_by_name: 'Hari', can_edit: false };
let page, calls, list, reply;
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: PIN });
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  calls = [];
  list = [Z1, Z2];
  reply = {};
  globalThis.__zd = {
    state: { me: { role: 'hr' } },
    rpc: async (name, args) => {
      calls.push([name, args]);
      const r = reply[name];
      if (r instanceof Error) throw r;
      if (r) return structuredClone(typeof r === 'function' ? r(args) : r);
      return name === 'get_zones' ? structuredClone(list) : {};
    },
  };
  page['#zone-del'].hidden = true;
  page['#zone-del-more'].hidden = true;
});
afterEach(() => mock.timers.reset());

let n = 0;
async function zones() {
  const m = await import(`../js/zones.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
}
const coded = (code) => Object.assign(new Error(code), { code });
const CODE_CAP = "You've asked for too many codes. Each person can ask for 5 an hour and 10 a day. Try again later, or switch the zone off for now.";
const rowButtons = () => page['#zone-table tbody'].all().filter((b) => b.tag === 'button');
const button = (label) => rowButtons().find((b) => b.attrs['aria-label'] === label);
const rpcs = (name) => calls.filter((c) => c[0] === name).map((c) => c[1]);
const open = async (z = Z1) => { await zones(); button(`Delete ${z.name}`).click(); await flush(); };
const askCode = async (email = { email_hint: 'h•••@gmail.com', expires_at: '2026-12-16T05:10:00+00:00' }) => { reply.zone_delete_start = email; page['#zone-del-send'].click(); await flush(); };
const finish = async (code) => { page['#zone-del-code'].value = code; page['#zone-del'].fire('submit'); await flush(); };

test('ZD-01 Delete is on a row only where the server says can_edit, and names the zone', async () => {
  await zones();
  assert.ok(button('Delete Head office'));
  assert.equal(button('Delete Read only site'), undefined);
});

test('ZD-02 Delete asks first: names the zone, says it cannot be undone and that a code will be emailed; nothing is sent yet, focus goes to the question', async () => {
  await open();
  assert.equal(page['#zone-del'].hidden, false);
  assert.match(page['#zone-del-h'].textContent, /^Delete zone Head office\?$/);
  assert.match(page['#zone-del-ask'].textContent, /can't be undone/);
  assert.match(page['#zone-del-ask'].textContent, /email a code/i);
  assert.equal(page['#zone-del-more'].hidden, true, 'the code box is not there until a code has been sent');
  assert.deepEqual(calls.filter((c) => c[0].startsWith('zone_delete')), []);
  assert.equal(document.activeElement, page['#zone-del-h']);
});

test('ZD-03 "Email me a code" calls zone_delete_start for that zone, shows the hint the server returned, and moves focus to the code box', async () => {
  await open();
  await askCode();
  assert.deepEqual(rpcs('zone_delete_start'), [{ p_id: 1 }]);
  assert.equal(page['#zone-del-more'].hidden, false);
  assert.match(page['#zone-del-sent'].textContent, /h•••@gmail\.com/);
  assert.match(page['#zone-del-sent'].textContent, /10 minutes/);
  assert.equal(page['#zone-del-code'].value, '');
  assert.equal(document.activeElement, page['#zone-del-code']);
  assert.deepEqual(rpcs('zone_delete_finish'), [], 'nothing is deleted by asking');
});

test('ZD-04 the right code calls zone_delete_finish with the 6 digits, reloads the list without the zone, closes the panel, says so, and returns focus to the list', async () => {
  await open();
  await askCode();
  list = [Z2];
  reply.zone_delete_finish = { id: 1, deleted_at: '2026-12-16T05:02:00+00:00' };
  await finish(' 123456 ');
  assert.deepEqual(rpcs('zone_delete_finish'), [{ p_id: 1, p_code: '123456' }]);
  assert.equal(page['#zone-del'].hidden, true);
  assert.equal(button('Delete Head office'), undefined);
  assert.match(page['#status'].textContent, /Deleted zone Head office/);
  assert.equal(document.activeElement, page['#h-zones']);
});

test('ZD-05 something that is not 6 digits is refused in words, with no request (no try is used) and the box keeps focus', async () => {
  await open();
  await askCode();
  for (const bad of ['', '12345', '1234567', '12 456', 'abcdef']) {
    await finish(bad);
    assert.match(page['#alert'].textContent, /6 digits/, bad);
    assert.equal(document.activeElement, page['#zone-del-code']);
  }
  assert.deepEqual(rpcs('zone_delete_finish'), []);
});

test('ZD-06 a wrong code (returned, not raised) says so and how many tries are left, clears the box and keeps the panel open', async () => {
  await open();
  await askCode();
  reply.zone_delete_finish = { error: 'code_wrong', tries_left: 3 };
  await finish('111111');
  assert.match(page['#alert'].textContent, /That code isn't right/);
  assert.match(page['#alert'].textContent, /3 tries left/);
  reply.zone_delete_finish = { error: 'code_wrong', tries_left: 1 };
  await finish('222222');
  assert.match(page['#alert'].textContent, /1 try left/);
  assert.equal(page['#zone-del-code'].value, '');
  assert.equal(document.activeElement, page['#zone-del-code']);
  assert.equal(page['#zone-del'].hidden, false);
  assert.equal(button('Delete Head office').tag, 'button', 'the zone is still there');
});

test('ZD-07 the 5th wrong try (code_tries, returned) says to ask for a new code and goes back to the first step', async () => {
  await open();
  await askCode();
  reply.zone_delete_finish = { error: 'code_tries', tries_left: 0 };
  await finish('333333');
  assert.equal(page['#alert'].textContent, errorText({ code: 'code_tries' }));
  assert.match(page['#alert'].textContent, /new code/i);
  assert.equal(page['#zone-del-more'].hidden, true);
  assert.equal(page['#zone-del-send'].hidden, false);
  assert.equal(document.activeElement, page['#zone-del-send']);
});

test('ZD-08 each refusal has its own plain message; the code is never echoed; expired goes back to step one; a gone or forbidden zone closes the panel', async () => {
  const texts = new Set();
  for (const [step, code] of [['start', 'mail_cap'], ['start', 'rate_limited'], ['start', 'forbidden'], ['start', 'invalid_input'], ['finish', 'code_expired'], ['finish', 'rate_limited'], ['finish', 'forbidden'], ['finish', 'invalid_input']]) {
    await open();
    if (step === 'finish') await askCode();
    reply[`zone_delete_${step}`] = coded(code);
    if (step === 'start') page['#zone-del-send'].click();
    else await finish('123456');
    await flush();
    assert.equal(page['#alert'].textContent, step === 'start' && code === 'rate_limited' ? CODE_CAP : errorText({ code }), `${step} ${code}`);
    texts.add(`${code}: ${page['#alert'].textContent}`);
    assert.doesNotMatch(page['#alert'].textContent, /123456/);
    if (code === 'code_expired') assert.equal(page['#zone-del-send'].hidden, false, 'ask again is one click away');
    if (code === 'forbidden' || code === 'invalid_input') assert.equal(page['#zone-del'].hidden, true, `${code} closes the panel`);
    reply = {};
  }
  for (const code of ['code_wrong', 'code_tries', 'code_expired', 'mail_cap']) assert.notEqual(errorText({ code }), errorText({ code: 'nope' }), `${code} has its own text`);
  assert.equal(new Set([...texts].map((t) => t.split(': ')[1])).size, 6, 'six different messages: mail_cap, the code cap, forbidden, invalid_input, code_expired, and the minute limit on finish');
});

test('ZD-09 Cancel closes the panel, sends nothing and returns focus to that zone\'s Delete button; Escape does the same', async () => {
  await open();
  page['#zone-del-cancel'].click();
  assert.equal(page['#zone-del'].hidden, true);
  assert.deepEqual(calls.filter((c) => c[0].startsWith('zone_delete')), []);
  assert.equal(document.activeElement, page['tr[data-zone="1"] .del']);
  await open();
  page['#zone-del'].fire('keydown', { key: 'Escape' });
  assert.equal(page['#zone-del'].hidden, true);
});

test('ZD-10 asking again sends a new code request for the same zone', async () => {
  await open();
  await askCode();
  reply.zone_delete_start = { email_hint: 'h•••@gmail.com', expires_at: '2026-12-16T05:20:00+00:00' };
  page['#zone-del-again'].click();
  await flush();
  assert.deepEqual(rpcs('zone_delete_start'), [{ p_id: 1 }, { p_id: 1 }]);
});

test('ZD-11 deleting the zone that is open in the form empties the form', async () => {
  await zones();
  button('Edit Head office').click();
  assert.equal(page['#zone-name'].value, 'Head office');
  button('Delete Head office').click();
  await askCode();
  list = [Z2];
  reply.zone_delete_finish = { id: 1, deleted_at: 'x' };
  await finish('654321');
  assert.equal(page['#zone-form-h'].textContent, 'Add work zone');
});

test('ZD-12 the page has the delete panel: a labelled heading, a numeric one-time-code box of 6 digits, the "no email" help line, and it is left out of print', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<form id="zone-del" class="card no-print"[^>]*aria-labelledby="zone-del-h"[^>]* hidden>/);
  assert.match(html, /<h3 id="zone-del-h" tabindex="-1">/);
  const code = html.match(/<input id="zone-del-code"[^>]*>/)[0];
  for (const a of ['inputmode="numeric"', 'autocomplete="one-time-code"', 'maxlength="6"', 'pattern="[0-9]{6}"', 'required']) assert.ok(code.includes(a), a);
  assert.match(html, /No email after 2 minutes\? Ask again, or tell HR\./);
  assert.match(html, /<p id="zone-del-sent" class="note" role="status">/);
});

test('ZD-13 asking for a code too often (rate_limited from zone_delete_start) says the real caps, 5 an hour and 10 a day, and stays on step one; the contract carries the same words', async () => {
  await open();
  reply.zone_delete_start = coded('rate_limited');
  page['#zone-del-send'].click();
  await flush();
  assert.equal(page['#alert'].textContent, CODE_CAP);
  assert.equal(page['#zone-del-more'].hidden, true);
  assert.match(readFileSync(new URL('../docs/CONTRACT.md', import.meta.url), 'utf8'), new RegExp(CODE_CAP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
