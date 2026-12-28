// Spec N browser check (tester, 2026-12-28): two gaps found on 39fb341. { todo: 'bug' } keeps the suite green until they are fixed; remove the mark with the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = async () => [{ id: 1, name: "Head office", lat: 12.9716, lng: 77.5946, radius_m: 150, scope: "everyone", active: true, created_by_name: "Hari", can_edit: true }]; export const state = { me: { role: "hr" } };'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.checked = true; this.hidden = false; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  fire(t) { for (const f of this.fns[t] ?? []) f({ preventDefault() {} }); }
  focus() {}
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  reset() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}

test('LH-07 (Low) Edit on a zone clears the paste box, so text left there cannot be filled into the zone being edited', { todo: 'bug' }, async () => {
  const page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  const m = await import('../js/zones.js');
  m.init();
  await m.show();
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  page['#zone-paste'].value = 'text left behind from the last zone';
  page['#zone-table tbody'].all().find((x) => x.tag === 'button' && x.kids.includes('Edit')).fire('click');
  assert.equal(page['#zone-name'].value, 'Head office', 'the zone is in the form');
  assert.equal(page['#zone-paste'].value, '', 'the paste box is empty');
});

test('LH-08 (Low) HR\'s Requests rows that show a check-in time (holiday work, a day\'s times on an overtime request) also carry the saved position link (Spec N7: wherever HR sees check-in times)', { todo: 'bug' }, () => {
  const src = readFileSync(new URL('../js/requests.js', import.meta.url), 'utf8');
  assert.match(src, /positionBits|mapsLink/);
});
