// Cloudflare Turnstile in front of "Sign in with Google": the button stays locked until the widget hands over a token,
// and the token must pass /api/verify (functions/api/verify.js) before Google sign-in starts.
// It fails open (see gate-verdict.js): if the script, the widget (any error except codes 3xxxxx and 6xxxxx) or /api/verify is down, sign-in goes ahead without the check.
// Honest limit: this deters casual bots only. Supabase's authorize URL is public, so a script can skip this page entirely.
import { TURNSTILE_SITE_KEY } from './config.js';
import { $, off } from './dom.js';
import { verdict, widgetVerdict } from './gate-verdict.js';

const API = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const err = (code) => Object.assign(new Error(code), { code });
let widget; // widget id once rendered
let token = '';
let skipped = false; // the check could not load: sign-in goes ahead without it

const lock = (msg) => {
  token = '';
  off($('#btn-login'), true);
  $('#gate-msg').textContent = msg;
};

// api.js finishes setting up after its load event, so wait for the global it calls (the onload= parameter), not for the script's own event.
const loadApi = () =>
  new Promise((resolve, reject) => {
    if (window.turnstile?.render) return resolve();
    window.onTurnstileReady = resolve;
    const s = document.createElement('script');
    s.src = `${API}&onload=onTurnstileReady`;
    s.onerror = () => reject(new Error('turnstile blocked'));
    setTimeout(() => reject(new Error('turnstile not ready')), 10000); // no-op once resolved
    document.head.append(s);
  });

const skip = () => {
  skipped = true;
  $('#turnstile').hidden = true;
  $('#gate-msg').textContent = '';
  off($('#btn-login'), false);
};

// Call once, when the sign-in screen is first shown (the page reloads after every sign-in attempt, so this runs once per page).
export async function start() {
  if (!TURNSTILE_SITE_KEY || skipped) return skip();
  lock('Checking that you are a person…');
  try {
    await loadApi();
  } catch {
    return skip();
  }
  try {
    widget = window.turnstile.render('#turnstile', {
      sitekey: TURNSTILE_SITE_KEY,
      theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
      callback: (t) => {
        token = t;
        off($('#btn-login'), false);
        $('#gate-msg').textContent = 'Check passed. You can sign in.';
      },
      'expired-callback': () => lock('The check expired. Please complete it again.'),
      'error-callback': (code) => (widgetVerdict(code) === 'refused' ? lock('The security check failed to run. Reload this page and try again.') : skip()),
    });
  } catch {
    skip();
  }
}

// Spend the token. Throws only when /api/verify answers 403. Any other outcome (5xx, 429, 405, a bad body, no answer within 8 s) lets
// sign-in go ahead. A token works once, so the widget restarts either way and the button locks until a fresh one arrives.
export async function verify() {
  if (!TURNSTILE_SITE_KEY || skipped) return;
  const t = token;
  if (!t) throw err('captcha_failed');
  lock('Checking that you are a person…');
  let status;
  try {
    ({ status } = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: t }),
      signal: AbortSignal.timeout(8000),
    }));
  } catch {} // no answer: status stays undefined and the verdict is proceed
  window.turnstile.reset(widget);
  if (verdict(status) === 'refused') throw err('captcha_failed');
}
