// Slice P, the Policies page: plain-text rules (js/policy-rules.js) and the screen (js/policies.js) in Node.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { normalizePolicy, policyProblem, POLICY_TITLES, POLICY_MAX } from '../js/policy-rules.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/policies.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__po.rpc(...a); export const state = globalThis.__po.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

test('PO-01 line breaks become \\n; tabs, other control characters and hidden characters are refused; the limit is 20,000', () => {
  assert.equal(normalizePolicy('a\r\nb\rc\n'), 'a\nb\nc\n');
  assert.equal(policyProblem('Line one\nLine two\n\nதமிழ்'), '');
  assert.match(policyProblem('a\tb'), /tab/i);
  assert.match(policyProblem('a\u0007b'), /plain text/);
  assert.match(policyProblem('a\u200Bb'), /plain text/);
  assert.equal(policyProblem('x'.repeat(POLICY_MAX)), '');
  assert.match(policyProblem('x'.repeat(POLICY_MAX + 1)), /20,000/);
  assert.deepEqual(POLICY_TITLES, { leave: 'Leave policy', privacy: 'Privacy policy' });
});

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.dataset = {}; this.hidden = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  click() { (this.fns.click ?? []).forEach((f) => f()); }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(' '); }
}
const STATE = { me: { id: 'hr1', role: 'hr' } };
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
beforeEach(() => {
  page = Object.fromEntries(['#sec-policies', '#pol-list', '#alert', '#status'].map((s) => [s, new N()]));
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  STATE.me = { id: 'hr1', role: 'hr' };
  server = { calls: [], list: [{ key: 'leave', body: 'CL 12 days\nSL 9 days', updated_by_name: 'Hana HR', updated_at: '2026-12-16T05:00:00Z' }, { key: 'privacy', body: 'We keep your location only at check-in.', updated_by_name: null, updated_at: null }], fail: null };
  globalThis.__po = { state: STATE, rpc: async (name, args) => { server.calls.push([name, args]); if (name === 'get_policies') return structuredClone(server.list); if (server.fail) throw Object.assign(new Error(server.fail), { code: server.fail }); return { key: args.p_key, body: args.p_body, updated_by_name: 'Hana HR', updated_at: '2026-12-17T05:00:00Z' }; } };
});
const open = async () => { const m = await import(`../js/policies.js?n=${n++}`); m.init(); await m.show(); await flush(); };
const area = (key) => page['#pol-list'].all().find((x) => x.tag === 'textarea' && x.attrs['aria-label'] === `${POLICY_TITLES[key]} text`);
const saveBtn = (key) => page['#pol-list'].all().find((x) => x.tag === 'button' && x.attrs['aria-label'] === `Save ${POLICY_TITLES[key]}`);

test('PO-02 everyone reads both policies with who changed them last; the text keeps its line breaks; only HR gets an editor', async () => {
  STATE.me.role = 'employee';
  await open();
  assert.deepEqual(server.calls[0], ['get_policies', {}]);
  const t = page['#pol-list'].text();
  assert.match(t, /Leave policy/);
  assert.match(t, /CL 12 days\nSL 9 days/);
  assert.match(t, /Privacy policy/);
  assert.match(t, /Last changed by Hana HR/);
  assert.equal(area('leave'), undefined);
});

test('PO-03 HR edits a policy: Save sends p_key and the text with \\n line breaks, then shows the new text', async () => {
  await open();
  area('leave').value = 'CL 12 days\r\nSL 9 days\r\nEL 15 days';
  saveBtn('leave').click(); await flush(); await flush();
  assert.deepEqual(server.calls.find((c) => c[0] === 'save_policy'), ['save_policy', { p_key: 'leave', p_body: 'CL 12 days\nSL 9 days\nEL 15 days' }]);
  assert.match(page['#status'].textContent, /Leave policy saved/);
});

test('PO-04 a tab or a hidden character stops the save before the server; a server refusal shows its text', async () => {
  await open();
  area('privacy').value = 'a\tb';
  saveBtn('privacy').click(); await flush();
  assert.match(page['#alert'].textContent, /tab/i);
  assert.equal(server.calls.some((c) => c[0] === 'save_policy'), false);
  area('privacy').value = 'fine';
  server.fail = 'forbidden';
  saveBtn('privacy').click(); await flush(); await flush();
  assert.match(page['#alert'].textContent, /permission/);
});
