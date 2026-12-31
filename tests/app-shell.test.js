// The shell (js/app.js): what a signed-in person sees when the page opens with no hash, which is where Google sign-in sends everyone back to.
// Every section module and api.js is a stub; dom.js and app.js are the real files.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';

const SECTIONS = ['dashboard', 'my', 'mark', 'reports', 'people', 'departments', 'codes', 'zones', 'requests', 'audit', 'workhours', 'payroll', 'late', 'holidays', 'balances', 'policies', 'history', 'app'];
register(
  'data:text/javascript,' +
    encodeURIComponent(`const SECTIONS = ${JSON.stringify(SECTIONS)};
    const mod = (src) => ({ url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true });
    export async function resolve(s, c, next) {
      if (c.parentURL?.includes('/js/app.js')) {
        if (s === './api.js') return mod('export const configured = true, sb = { get auth() { return globalThis.__app.sb.auth; } }, state = globalThis.__appState, rpc = (...a) => globalThis.__app.rpc(...a), loadCodes = async () => { const s = globalThis.__app.slow; globalThis.__app.slow = null; return s; }, loadProfiles = async () => {}, loadWorkRules = async () => {}, loadHolidays = async () => {}, loadDepartments = async () => {};');
        if (s === './session.js') return mod('export const clear = () => {}, start = () => globalThis.__app.sessions.push(1), signedOut = async () => {}, takeWhy = () => ""; ');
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
    sessions: [],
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

// ---- Spec S: inside the Android app ----
const asApp = (t, plugins = {}) => {
  const log = [];
  globalThis.Capacitor = {
    isNativePlatform: () => true,
    registerPlugin: (name) => plugins[name] ?? { addListener: async (e, f) => log.push(['listen', e, f]), open: async (a) => log.push(['open', a]), removeWatcher: async () => log.push(['removeWatcher']) },
  };
  t.after(() => delete globalThis.Capacitor);
  return log;
};
const as = (role) => { A.rpc = async () => ({ id: 'u1', full_name: 'Asha One', role, worker_type: 'staff' }); };
const clickable = (id) => {
  const fns = [];
  nodes.set(id, { ...node(), addEventListener: (type, f) => type === 'click' && fns.push(f) });
  return () => fns.forEach((f) => f());
};

test('AS-S1 in the app, HR gets only their own screens and the note "HR panel: use the website"; on the website HR gets all', async (t) => {
  asApp(t);
  as('hr');
  location.hash = '#zones';
  await boot();
  assert.deepEqual(A.shown, ['dashboard'], 'the HR panel is not reachable in the app, not even by address');
  assert.equal(nodes.get('#nav-hr-note').hidden, false);
});

test('AS-S1b the website: HR reaches Zones, and no note shows', async () => {
  as('hr');
  location.hash = '#zones';
  await boot();
  assert.deepEqual(A.shown, ['zones']);
  assert.equal(nodes.get('#nav-hr-note').hidden, true);
});

test('AS-S1c a supervisor and an employee keep every screen they have, in the app too', async (t) => {
  asApp(t);
  as('supervisor');
  location.hash = '#late';
  await boot();
  assert.deepEqual(A.shown, ['late']);
  assert.equal(nodes.get('#nav-hr-note').hidden, true);
});

test('AS-S2 in the app the session timers are not started (the service must keep running with the phone idle); on the website they are', async (t) => {
  asApp(t);
  await boot();
  assert.deepEqual(A.sessions, []);
  delete globalThis.Capacitor;
  await boot();
  assert.deepEqual(A.sessions, [1]);
});

test('AS-S3 in the app Sign in opens Google in the phone\'s browser (PKCE, no redirect inside the page)', async (t) => {
  const log = asApp(t);
  A.sb.auth.getSession = async () => ({ data: { session: null } });
  const seen = [];
  A.sb.auth.signInWithOAuth = async (a) => (seen.push(a), { data: { url: 'https://accounts.google.com/o/oauth2/auth?x=1' }, error: null });
  const click = clickable('#btn-login');
  await boot();
  click();
  await flush();
  assert.equal(seen[0].options.skipBrowserRedirect, true);
  assert.equal(seen[0].options.redirectTo, 'com.ippe.attendance://login-callback');
  assert.deepEqual(log.find(([c]) => c === 'open'), ['open', { url: 'https://accounts.google.com/o/oauth2/auth?x=1' }]);
});

test('AS-S4 the app coming back with the sign-in code signs in and reloads; a foreign address does nothing', async (t) => {
  const log = asApp(t);
  A.sb.auth.getSession = async () => ({ data: { session: null } });
  const ex = [];
  A.sb.auth.exchangeCodeForSession = async (c) => (ex.push(c), { error: null });
  let reloads = 0;
  location.reload = () => reloads++;
  await boot();
  const [, , onUrl] = log.find(([c]) => c === 'listen');
  await onUrl({ url: 'com.evil://login-callback?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10' });
  assert.deepEqual([ex.length, reloads], [0, 0]);
  await onUrl({ url: 'com.ippe.attendance://login-callback?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10' });
  assert.deepEqual([ex, reloads], [['0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10'], 1]);
});

test('AS-S5 signing out in the app stops the location service', async (t) => {
  const log = asApp(t, { BackgroundGeolocation: { addWatcher: async () => 'w', removeWatcher: async () => log.push(['removeWatcher']) } });
  const { startTracking } = await import('../js/app-mode.js');
  await startTracking(() => {});
  const click = clickable('#btn-logout');
  await boot();
  click();
  await flush();
  assert.ok(log.some(([c]) => c === 'removeWatcher'));
});
