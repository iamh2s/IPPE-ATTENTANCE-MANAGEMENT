// Zones: read-only rows and section gating for Zones and Requests (the RG-02 rule, extended). Driven in Node with a fake page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__zn.state; export const rpc = (...a) => globalThis.__zn.rpc(...a);'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {}
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}

test('G-01 a zone with can_edit false has no Edit, Deactivate or Delete; one with can_edit true has all three', async () => {
  const page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t) };
  const zone = (o) => ({ id: 1, name: 'Site A', lat: 1, lng: 2, radius_m: 150, scope: 'everyone', active: true, created_by_name: 'Hari', can_edit: false, ...o });
  globalThis.__zn = { state: { me: { role: 'supervisor' } }, rpc: async () => [zone(), zone({ id: 2, name: 'Mine', can_edit: true })] };
  const m = await import('../js/zones.js');
  m.init();
  await m.show();
  const labels = page['#zone-table tbody'].all().filter((b) => b.tag === 'button').map((b) => b.attrs['aria-label']);
  assert.deepEqual(labels, ['Edit Mine', 'Deactivate Mine', 'Delete Mine']);
});

test('G-02 Zones and Requests open for supervisor and HR only, like Mark; an employee cannot reach them', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const roles = (id) => app.match(new RegExp(`\\b${id}: \\{[^}]*roles: (ALL|\\[[^\\]]*\\])`))?.[1];
  for (const id of ['mark', 'zones', 'requests']) assert.equal(roles(id), "['supervisor', 'hr']", id);
  assert.match(app, /for \(const id of allowed\) SECTIONS\[id\]\.mod\.init\(\)/, 'only allowed sections initialise');
  assert.match(app, /allowed\.includes\(want\) \? want :/, 'a typed #hash cannot open a section the role lacks');
});
