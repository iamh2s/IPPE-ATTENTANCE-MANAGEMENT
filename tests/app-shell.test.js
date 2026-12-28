// The shell (js/app.js): what a signed-in person sees when the page opens with no hash, which is where Google sign-in sends everyone back to.
// Every section module and api.js is a stub; dom.js and app.js are the real files.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';

const SECTIONS = ['dashboard', 'my', 'mark', 'reports', 'people', 'departments', 'codes', 'zones', 'requests', 'audit', 'workhours', 'payroll', 'late', 'holidays', 'balances', 'policies', 'history'];
register(
  'data:text/javascript,' +
    encodeURIComponent(`const SECTIONS = ${JSON.stringify(SECTIONS)};
    const mod = (src) => ({ url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true });
    export async function resolve(s, c, next) {
      if (c.parentURL?.includes('/js/app.js')) {
        if (s === './api.js') return mod('export const configured = true, sb = { get auth() { return globalThis.__app.sb.auth; } }, state = globalThis.__appState, rpc = (...a) => globalThis.__app.rpc(...a), loadCodes = async () => { const s = globalThis.__app.slow; globalThis.__app.slow = null; return s; }, loadProfiles = async () => {}, loadWorkRules = async () => {}, loadHolidays = async () => {}, loadDepartments = async () => {};');
        if (s === './session.js') return mod('export const clear = () => {}, start = () => {}, signedOut = async () => {}, takeWhy = () => ""; ');
        if (s === './gate.js') return mod('export const start = () => {}, verify = async () => {};');
        if (s === './nav.js') return mod('export const fit = () => {};');
        const name = s.replace('./', '').replace('.js', '');
        if (SECTIONS.includes(name)) return mod('export const init = () => {}, show = () => globalThis.__app.shown.push(' + JSON.stringify(name) + '), invalidate = () => {};');
      }
      return next(s, c);
    }`),
);

globalThis.__appState = { me: null }; // one object for every fresh app.js: the api stub is loaded once
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
let n = 0;
let nodes, A;

const node = () => ({ hidden: false, textContent: '', dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, getAttribute(k) { return this.attrs[k] ?? null; }, addEventListener() {}, contains: () => false, focus() {}, get parentElement() { return node(); }, value: '' });

beforeEach(() => {
  nodes = new Map();
  globalThis.__appState.me = null;
  A = globalThis.__app = {
    shown: [],
    replaced: [],
    rpc: async () => ({ id: 'u1', full_name: 'Asha One', role: 'employee', worker_type: 'staff' }),
    sb: { auth: { onAuthStateChange() {}, getSession: async () => ({ data: { session: { user: {} } } }), signInWithOAuth: async () => ({}), signOut: async () => ({}) } },
  };
  globalThis.document = { querySelector: (s) => (nodes.has(s) ? nodes.get(s) : nodes.set(s, node()).get(s)), documentElement: { dataset: {} }, title: '', createElement: () => node(), body: node() };
  globalThis.sessionStorage = { getItem: () => null, setItem() {} };
  globalThis.addEventListener = () => {};
  globalThis.history = { replaceState: (...a) => A.replaced.push(a) };
  globalThis.location = { hash: '', search: '', pathname: '/', origin: 'https://example.test', reload() {} };
});

const boot = async () => { await import(`../js/app.js?n=${n++}`); await flush(); };

test('AS-01 the page opens with no hash after sign-in: the address becomes #dashboard (the browser\'s history.replaceState) and the Dashboard shows', async () => {
  await boot();
  assert.deepEqual(A.replaced, [[null, '', '#dashboard']]);
  assert.equal(nodes.get('#sec-dashboard').hidden, false);
  assert.equal(nodes.get('#sec-my').hidden, true);
  assert.deepEqual(A.shown, ['dashboard']);
});

test('AS-02 a hash the person may not open falls back to the Dashboard the same way', async () => {
  location.hash = '#audit';
  await boot();
  assert.deepEqual(A.replaced, [[null, '', '#dashboard']]);
  assert.deepEqual(A.shown, ['dashboard']);
});

test('AS-03 a sign-in error in the address is cleaned from it with history.replaceState, and the login screen shows', async () => {
  location.search = '?error=access_denied&error_description=x';
  A.sb.auth.getSession = async () => ({ data: { session: null } });
  await boot();
  assert.deepEqual(A.replaced, [[null, '', '/']]);
  assert.equal(nodes.get('#login').hidden, false);
  assert.match(nodes.get('#alert').textContent, /Sign-in failed/);
});

test('AS-04 no js file imports or declares a top-level history, location, document or navigator: that hides the browser\'s own', () => {
  const NAMES = '(history|location|document|navigator)';
  const bad = [];
  for (const f of readdirSync(new URL('../js/', import.meta.url)).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
    const rules = [
      new RegExp(`^import\\s+\\*\\s+as\\s+${NAMES}\\b`, 'm'), // import * as history
      new RegExp(`^import\\s+${NAMES}\\s*[,\\s]\\s*from`, 'm'), // import history from
      new RegExp(`^import\\s*\\{[^}]*\\b(as\\s+)?${NAMES}\\b[^}]*\\}`, 'm'), // import { history } / { x as history }
      new RegExp(`^(export\\s+)?(async\\s+)?(const|let|var|function\\*?|class)\\s+${NAMES}\\b`, 'm'), // const history = ...
    ];
    if (rules.some((r) => r.test(src))) bad.push(f);
  }
  assert.deepEqual(bad, [], 'rename the import or declaration (for example historyPage)');
});

test('AS-05 a second visit while the first screen is still loading still loads its own screen (and the late first one does not show)', async () => {
  const hashchange = [];
  globalThis.addEventListener = (type, fn) => type === 'hashchange' && hashchange.push(fn);
  let release;
  A.slow = new Promise((r) => (release = r)); // only the first load is slow
  await boot();
  location.hash = '#my';
  hashchange.forEach((fn) => fn());
  await flush();
  release();
  await flush();
  assert.deepEqual(A.shown, ['my']);
  assert.equal(nodes.get('#main').attrs['aria-busy'] ?? null, null, 'busy ends when the newest load ends');
});
