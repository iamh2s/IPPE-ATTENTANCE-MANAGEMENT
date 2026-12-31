// Shell: Google sign-in, role gating, hash routing. Each section module exports init() (once) and show() (on every visit).
import { configured, sb, state, rpc, loadCodes, loadProfiles, loadWorkRules, loadHolidays, loadDepartments } from './api.js';
import { $, ROLES, clearMsg, fail, on, run, say, today, weekday, fmtDate, fmtTime } from './dom.js';
import * as session from './session.js';
import { watch as watchOnline } from './online.js';
import * as gate from './gate.js';
import { inApp, appSections, signInApp, finishSignIn, listenForReturn, stopTracking } from './app-mode.js';
import * as bar from './nav.js';
import * as dashboard from './dashboard.js';
import * as my from './my.js';
import * as mark from './mark.js';
import * as reports from './reports.js';
import * as people from './people.js';
import * as codes from './codes.js';
import * as departments from './departments.js';
import * as zones from './zones.js';
import * as requests from './requests.js';
import * as audit from './audit.js';
import * as workhours from './workhours.js';
import * as payroll from './payroll.js';
import * as late from './late.js';
import * as holidays from './holidays.js';
import * as balances from './balances.js';
import * as policies from './policies.js';
import * as appPage from './app-page.js';
import * as historyPage from './history.js'; // not `history`: that would hide the browser's history.replaceState below

const ALL = ['employee', 'supervisor', 'hr'];
const SECTIONS = {
  dashboard: { title: 'Dashboard', roles: ALL, mod: dashboard },
  my: { title: 'My attendance', roles: ALL, mod: my },
  mark: { title: 'Mark attendance', roles: ['supervisor', 'hr'], mod: mark },
  reports: { title: 'Reports', roles: ['hr'], mod: reports },
  payroll: { title: 'Payroll summary', roles: ['hr'], mod: payroll },
  late: { title: 'Late and absent', roles: ['supervisor', 'hr'], mod: late },
  people: { title: 'People', roles: ['hr'], mod: people },
  departments: { title: 'Departments', roles: ['hr'], mod: departments },
  codes: { title: 'Status codes', roles: ['hr'], mod: codes },
  workhours: { title: 'Work hours', roles: ['hr'], mod: workhours },
  requests: { title: 'Requests', roles: ['supervisor', 'hr'], mod: requests },
  zones: { title: 'Zones', roles: ['supervisor', 'hr'], mod: zones },
  history: { title: 'Attendance history', roles: ALL, mod: historyPage },
  holidays: { title: 'Holidays', roles: ALL, mod: holidays },
  balances: { title: 'Leave balances', roles: ['supervisor', 'hr'], mod: balances },
  policies: { title: 'Policies', roles: ALL, mod: policies },
  app: { title: 'Android app', roles: ALL, mod: appPage },
  audit: { title: 'Audit log', roles: ['hr'], mod: audit },
};
const IDS = Object.keys(SECTIONS);
const DEPT_FILTERS = ['people', 'mark', 'reports', 'history']; // screens with a department picker or filter
let allowed = [];
let jumpTo = '';
let visit = 0; // the newest screen visit; an older, slower one must not show

// One of: loading, login, app.
const screen = (name) => {
  $('#loading').hidden = name !== 'loading';
  $('#login').hidden = name !== 'login';
  $('#who').hidden = $('#nav').hidden = $('#swirl').hidden = name !== 'app';
  if (name === 'login') session.clear(); // the next sign-in starts a fresh 8 hours
  if (name !== 'app') for (const id of IDS) $(`#sec-${id}`).hidden = true;
};

// Theme: light unless the toggle says otherwise; the choice lasts for this tab only (sessionStorage).
const setTheme = (dark) => {
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  $('#btn-theme').setAttribute('aria-pressed', String(dark));
};
try {
  setTheme(sessionStorage.getItem('theme') === 'dark');
} catch {} // storage blocked: stay light
$('#btn-theme').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  setTheme(dark);
  try {
    sessionStorage.setItem('theme', dark ? 'dark' : 'light');
  } catch {}
});

// Phones: the sheet behind "More" holds the General group. It closes on Escape, on a click elsewhere and on every route change.
const nav = $('#nav');
const more = $('#nav-more');
const setMore = (open) => {
  if (open) nav.dataset.open = '';
  else delete nav.dataset.open;
  more.setAttribute('aria-expanded', String(open));
};
more.addEventListener('click', () => setMore(!('open' in nav.dataset)));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && 'open' in nav.dataset) {
    setMore(false);
    more.focus();
  }
});
addEventListener('click', (e) => !nav.contains(e.target) && setMore(false));

async function boot() {
  if (!configured) {
    screen('login');
    $('#login').hidden = true;
    return fail('App not configured yet. See README.');
  }
  sb.auth.onAuthStateChange((event) => {
    if (event !== 'SIGNED_OUT' || !state.me) return;
    // Supabase sends SIGNED_OUT to every tab of the site, so first check this tab's own session is gone. setTimeout: no auth calls inside the callback.
    setTimeout(() =>
      session.signedOut({
        hasSession: async () => (await sb.auth.getSession()).data.session,
        reload: () => location.reload(), // wipes all rendered data
      }),
    );
  });
  on($('#btn-login'), () =>
    run(async () => {
      await gate.verify(); // Turnstile token must pass /api/verify first
      if (inApp()) return signInApp(sb); // Google refuses a web view: the phone's browser, then back through listenForReturn
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        // select_account: lets someone who hit "not registered" pick another Google account instead of looping
        options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } },
      });
      if (error) throw error;
    }, $('#btn-login')),
  );
  $('#btn-logout').addEventListener('click', stopTracking); // nothing is read once signed out
  $('#btn-logout').addEventListener('click', () => sb.auth.signOut({ scope: 'local' }));
  if (inApp()) listenForReturn(async (url) => (await finishSignIn(sb, url)) && location.reload()); // the session is in storage now: boot reads it

  // Google denied or Supabase refused the sign-in: the error comes back in the URL.
  // Only the fact of an error is used. URL text is attacker-controlled, so it is never shown.
  const params = new URLSearchParams(location.search);
  const urlError = params.has('error') || params.has('error_description');
  if (urlError) history.replaceState(null, '', location.pathname);

  const { data } = await sb.auth.getSession();
  if (!data.session) {
    screen('login');
    gate.start();
    if (urlError) return fail('Sign-in failed or was cancelled. Please try again.');
    const why = session.takeWhy(); // a timeout or another tab ended the last session
    if (why) say(why, 'info');
    return;
  }
  try {
    state.me = await rpc('link_profile'); // every load: links the Google account to its profile on first login
  } catch (e) {
    if (['not_registered', 'inactive'].includes(e.code)) await sb.auth.signOut({ scope: 'local' });
    screen('login');
    gate.start();
    return fail(e);
  }
  start();
}

// A timeout, or another tab, ended the session: hide everything now, then sign out. The reload wipes every in-memory copy of the data.
async function endSession() {
  stopTracking();
  dashboard.invalidate();
  screen('login');
  try {
    await sb.auth.signOut({ scope: 'local' });
  } finally {
    location.reload();
  }
}

function start() {
  const { me } = state;
  $('#who-name').textContent = me.full_name;
  $('#who-init').textContent = [...me.full_name.trim()][0]?.toUpperCase() ?? '';
  $('#who-role').textContent = me.is_owner ? 'Owner' : ROLES[me.role]; // an owner is an HR account with a protected flag
  allowed = appSections(me.role, IDS.filter((id) => SECTIONS[id].roles.includes(me.role)), inApp()); // in the app HR's panel is on the website
  $('#nav-hr-note').hidden = !(inApp() && me.role === 'hr');
  for (const id of IDS) $(`#nav-${id}`).parentElement.hidden = !allowed.includes(id);
  bar.fit(); // which items stay in the phone bar, and whether More has anything behind it
  $('#swirl-date').textContent = `${weekday(today())}, ${fmtDate(today())}`;
  for (const id of allowed) SECTIONS[id].mod.init();
  screen('app');
  // The app stays signed in on a personal phone, and its location service must keep running while the phone sits idle: no idle or 8-hour sign-out there.
  if (!inApp()) session.start({ onEnd: endSession, onSignOut: () => $('#btn-logout').click(), id: me.id });
  addEventListener('hashchange', () => route(true));
  route(false);
}

async function route(focusHeading) {
  const want = location.hash.slice(1);
  const id = allowed.includes(want) ? want : 'dashboard';
  if (id !== want) history.replaceState(null, '', `#${id}`);
  for (const k of IDS) {
    $(`#sec-${k}`).hidden = k !== id;
    const a = $(`#nav-${k}`);
    if (k === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = `${SECTIONS[id].title} · IPPE Attendance`;
  bar.fit(); // More shows the active state when the current page is behind it
  setMore(false);
  $('#top-search').hidden = id !== 'dashboard' || state.me.role === 'hr'; // HR's dashboard has no team list to search
  clearMsg();
  const jump = jumpTo; // a quick button on the dashboard names the form heading to land on
  jumpTo = '';
  if (jump) $(`#${jump}`).focus();
  else if (focusHeading) $(`#h-${id}`).focus();
  // Roster and codes are re-read on every visit so a long-open tab never shows a stale team.
  // No busy host on run(): its re-entry guard would make a quick second visit skip its own show() and leave that screen empty.
  const mine = ++visit;
  $('#main').setAttribute('aria-busy', 'true');
  const fresh = await run(() => Promise.all([loadCodes(), loadProfiles(), loadWorkRules(), loadHolidays(), ...(DEPT_FILTERS.includes(id) && state.me.role !== 'employee' ? [loadDepartments()] : [])]).then(() => true));
  if (mine !== visit) return; // a newer visit took over
  $('#main').removeAttribute('aria-busy');
  if (fresh) await Promise.resolve(SECTIONS[id].mod.show()).catch(fail);
}

addEventListener('click', (e) => { jumpTo = e.target.closest?.('a[data-focus]')?.dataset.focus ?? ''; });

addEventListener('beforeprint', () => {
  $('#print-meta').textContent = `${state.me?.full_name ?? ''} · printed ${fmtTime(new Date())}`;
});

watchOnline();
boot().catch(fail);
