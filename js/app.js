// Shell: Google sign-in, role gating, hash routing. Each section module exports init() (once) and show() (on every visit).
import { configured, sb, state, rpc, loadCodes, loadProfiles } from './api.js';
import { $, ROLES, clearMsg, fail, run } from './dom.js';
import * as my from './my.js';
import * as mark from './mark.js';
import * as reports from './reports.js';
import * as people from './people.js';
import * as codes from './codes.js';
import * as audit from './audit.js';

const ALL = ['employee', 'supervisor', 'hr'];
const SECTIONS = {
  my: { title: 'My attendance', roles: ALL, mod: my },
  mark: { title: 'Mark attendance', roles: ['supervisor', 'hr'], mod: mark },
  reports: { title: 'Reports', roles: ['hr'], mod: reports },
  people: { title: 'People', roles: ['hr'], mod: people },
  codes: { title: 'Status codes', roles: ['hr'], mod: codes },
  audit: { title: 'Audit log', roles: ['hr'], mod: audit },
};
const IDS = Object.keys(SECTIONS);
let allowed = [];

// One of: loading, login, app.
const screen = (name) => {
  $('#loading').hidden = name !== 'loading';
  $('#login').hidden = name !== 'login';
  $('#who').hidden = $('#nav').hidden = name !== 'app';
  if (name !== 'app') for (const id of IDS) $(`#sec-${id}`).hidden = true;
};

async function boot() {
  if (!configured) {
    screen('login');
    $('#login').hidden = true;
    return fail('App not configured yet. See README.');
  }
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && state.me) location.reload(); // also covers sign-out in another tab; wipes all rendered data
  });
  $('#btn-login').addEventListener('click', () =>
    run(async () => {
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        // select_account: lets someone who hit "not registered" pick another Google account instead of looping
        options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } },
      });
      if (error) throw error;
    }, $('#btn-login')),
  );
  $('#btn-logout').addEventListener('click', () => sb.auth.signOut({ scope: 'local' }));

  // Google denied or Supabase refused the sign-in: the error comes back in the URL.
  // Only the fact of an error is used. URL text is attacker-controlled, so it is never shown.
  const params = new URLSearchParams(location.search);
  const urlError = params.has('error') || params.has('error_description');
  if (urlError) history.replaceState(null, '', location.pathname);

  const { data } = await sb.auth.getSession();
  if (!data.session) {
    screen('login');
    return urlError ? fail('Sign-in failed or was cancelled. Please try again.') : undefined;
  }
  try {
    state.me = await rpc('link_profile'); // every load: links the Google account to its profile on first login
  } catch (e) {
    if (['not_registered', 'inactive'].includes(e.code)) await sb.auth.signOut({ scope: 'local' });
    screen('login');
    return fail(e);
  }
  start();
}

function start() {
  const { me } = state;
  $('#who-name').textContent = me.full_name;
  $('#who-role').textContent = ROLES[me.role];
  allowed = IDS.filter((id) => SECTIONS[id].roles.includes(me.role));
  for (const id of IDS) $(`#nav-${id}`).parentElement.hidden = !allowed.includes(id);
  for (const id of allowed) SECTIONS[id].mod.init();
  screen('app');
  addEventListener('hashchange', () => route(true));
  route(false);
}

async function route(focusHeading) {
  const want = location.hash.slice(1);
  const id = allowed.includes(want) ? want : state.me.role === 'employee' ? 'my' : 'mark';
  if (id !== want) history.replaceState(null, '', `#${id}`);
  for (const k of IDS) {
    $(`#sec-${k}`).hidden = k !== id;
    const a = $(`#nav-${k}`);
    if (k === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = `${SECTIONS[id].title} · Attendance`;
  clearMsg();
  if (focusHeading) $(`#h-${id}`).focus();
  // Roster and codes are re-read on every visit so a long-open tab never shows a stale team.
  const fresh = await run(() => Promise.all([loadCodes(), loadProfiles()]).then(() => true), $('#main'));
  if (fresh) await Promise.resolve(SECTIONS[id].mod.show()).catch(fail);
}

addEventListener('beforeprint', () => {
  $('#print-meta').textContent = `${state.me?.full_name ?? ''} · printed ${new Date().toLocaleString('en-GB')}`;
});

boot().catch(fail);
