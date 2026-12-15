// Session limits: sign out after IDLE_MS without activity, and after MAX_MS from sign-in however active the user is.
// A warning panel opens WARN_MS (idle) or MAX_WARN_MS (cap) before. Times are compared with Date.now(), not counted down, so a laptop
// that slept signs out on wake. This is a UI rule: the Supabase JWT lifetime is set separately in the Supabase dashboard.
import { $ } from './dom.js';

export const IDLE_MS = 15 * 60 * 1000;
export const WARN_MS = 60 * 1000;
export const MAX_MS = 8 * 60 * 60 * 1000;
export const MAX_WARN_MS = 5 * 60 * 1000;

// The timer logic, with no DOM: `now` is a clock function so tests can move time by hand.
export function createEngine(now, startedAt = now()) {
  let last = now(); // last activity
  let ackedMax = false; // "Stay signed in" was pressed on the cap warning: stop showing it (the cap itself does not move)
  const view = () => {
    const t = now();
    const maxLeft = startedAt + MAX_MS - t;
    const idleLeft = last + IDLE_MS - t;
    if (maxLeft <= 0) return { phase: 'out', reason: 'max', left: 0 };
    if (idleLeft <= 0) return { phase: 'out', reason: 'idle', left: 0 };
    const maxWarn = maxLeft <= MAX_WARN_MS && !ackedMax;
    const idleWarn = idleLeft <= WARN_MS;
    if (maxWarn && (!idleWarn || maxLeft <= idleLeft)) return { phase: 'warn', reason: 'max', left: maxLeft };
    if (idleWarn) return { phase: 'warn', reason: 'idle', left: idleLeft };
    return { phase: 'ok' };
  };
  return {
    view,
    // A pointer, key, touch or scroll event. Counted at most once a second, never while a warning or sign-out is due.
    // The check comes first so the very event that wakes a sleeping laptop cannot rescue the session.
    activity() {
      const v = view();
      if (v.phase !== 'ok' || now() - last < 1000) return { ...v, recorded: false };
      last = now();
      return { ...v, recorded: true };
    },
    // "Stay signed in": restarts the idle clock. On the cap warning it only closes the panel; the 8 h cap stays.
    stay() {
      const v = view();
      if (v.phase === 'warn') {
        last = now();
        if (v.reason === 'max') ackedMax = true;
      }
      return view();
    },
    // Activity seen in another tab of this browser: restarts idle, can never undo a sign-out.
    remote() {
      if (view().phase !== 'out') last = Math.max(last, now());
    },
  };
}

// ---- browser side ----
const KEY_IN = 'ippe.signedInAt';
const KEY_WHY = 'ippe.signedOutWhy';
const WHY = {
  idle: 'You were signed out because you were inactive.',
  max: 'Your session ended after 8 hours. Please sign in again.',
  other: 'You were signed out in another tab.',
};
const store = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch {} },
  del: (k) => { try { sessionStorage.removeItem(k); } catch {} },
};

// True while a timeout or another tab is ending the session: the unsaved-edits prompt on Mark must not block it.
export let ending = false;
let stop = () => {};

// The sign-in screen shows this once after a forced sign-out, then forgets it.
export const takeWhy = () => {
  const text = WHY[store.get(KEY_WHY)] ?? '';
  store.del(KEY_WHY);
  return text;
};
// The sign-in screen is showing: the next sign-in starts a fresh 8 hours.
export const clear = () => store.del(KEY_IN);
// A deliberate sign-out in this tab: stop the timers and tell the other tabs.
export const leave = () => stop?.('manual');

// What a message from another tab means for this tab. Every tab is its own sign-in, so only messages carrying this person's id count.
// Activity resets idle; a manual or idle sign-out ends this person's other tabs; "max" never does (each tab has its own 8 hours).
export function inbound(data, myId) {
  if (!myId || data?.id !== myId) return 'ignore';
  if (data.type === 'active') return 'remote';
  if (data.type === 'out' && data.reason === 'manual') return 'end-other';
  if (data.type === 'out' && data.reason === 'idle') return 'end-idle';
  return 'ignore';
}

// Supabase broadcasts SIGNED_OUT to every tab of the origin, whoever's session ended. Act only when this tab's own session is gone:
// then stop the timers (telling this person's other tabs) and reload. Otherwise another person's, or another tab's, sign-out changes nothing here.
export async function signedOut({ hasSession, reload }) {
  if (await hasSession().catch(() => null)) return false; // a failed check counts as signed out (fail closed: worst case one extra reload)
  leave();
  reload();
  return true;
}

const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

// Call once the profile is linked. id is the signed-in person's profile id (tags every message to other tabs). onEnd(reason) must sign out
// and return to the sign-in screen; onSignOut() is "Sign out now".
export function start({ onEnd, onSignOut, id }) {
  const saved = Number(store.get(KEY_IN));
  const startedAt = saved > 0 && saved <= Date.now() ? saved : Date.now(); // a reload keeps the original sign-in time
  store.set(KEY_IN, String(startedAt));
  const engine = createEngine(Date.now, startedAt);
  const ac = new AbortController();
  const opts = { passive: true, capture: true, signal: ac.signal };
  let channel;
  try { channel = new BroadcastChannel('ippe-session'); } catch {} // no channel: tabs just time out on their own
  const dlg = $('#session-dialog');
  let shown = ''; // reason of the open panel
  let opener; // focus returns here
  let spoken = '';

  const closePanel = () => {
    if (!shown) return;
    shown = '';
    dlg.close();
    if (opener?.isConnected) opener.focus();
  };
  const finish = (reason, tell) => {
    if (!stop) return;
    stop = null;
    ac.abort();
    clearInterval(timer);
    closePanel();
    if (tell) channel?.postMessage({ type: 'out', reason, id });
    channel?.close();
    if (reason !== 'manual') {
      ending = true;
      store.set(KEY_WHY, WHY[reason] ? reason : 'other');
      onEnd(reason);
    }
    store.del(KEY_IN);
  };
  stop = (reason) => finish(reason, true);

  const render = (v) => {
    if (v.phase !== 'warn') return closePanel();
    const idle = v.reason === 'idle';
    if (shown !== v.reason || !dlg.open) { // !dlg.open: the browser closed it and its close event has not arrived yet
      closePanel();
      shown = v.reason;
      spoken = '';
      $('#sd-title').textContent = idle ? 'You will be signed out soon' : 'Your session is about to end';
      $('#sd-lead').textContent = idle ? 'You will be signed out in' : 'Your 8-hour session ends in';
      $('#sd-note').textContent = idle
        ? 'You have been inactive. Unsaved marks will be lost when you are signed out. Choose Stay signed in to keep working.'
        : 'Staying signed in does not extend the 8 hours. Choose Stay signed in, then save your marks. You will need to sign in again after it ends.';
      opener = document.activeElement;
      dlg.showModal();
    }
    $('#sd-count').textContent = idle ? `${Math.ceil(v.left / 1000)} s` : mmss(v.left);
    // The screen reader hears the time when the panel opens and then only at 30 s and 10 s (idle) or each minute (cap), not every second.
    const secs = Math.ceil(v.left / 1000);
    const tier = idle ? (secs <= 10 ? 10 : secs <= 30 ? 30 : 60) : Math.ceil(secs / 60);
    if (spoken !== String(tier)) {
      spoken = String(tier);
      $('#sd-live').textContent = idle ? `You will be signed out in ${Math.min(secs, tier)} seconds.` : `Your session ends in ${tier} ${tier === 1 ? 'minute' : 'minutes'}.`;
    }
  };

  const tick = () => {
    const v = engine.view();
    if (v.phase === 'out') finish(v.reason, true);
    else render(v);
  };
  const stay = () => {
    engine.stay();
    channel?.postMessage({ type: 'active', id });
    tick();
  };

  const onActivity = () => {
    const v = engine.activity();
    if (v.phase === 'out') finish(v.reason, true);
    else if (v.recorded) channel?.postMessage({ type: 'active', id });
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) addEventListener(type, onActivity, opts);
  addEventListener('visibilitychange', () => !document.hidden && tick(), { signal: ac.signal });
  if (channel) {
    channel.onmessage = ({ data }) => {
      const what = inbound(data, id);
      if (what === 'remote') {
        engine.remote();
        tick();
      } else if (what === 'end-other') finish('other', false);
      else if (what === 'end-idle') finish('idle', false);
    };
  }
  $('#sd-stay').addEventListener('click', stay, { signal: ac.signal });
  $('#sd-out').addEventListener('click', () => onSignOut(), { signal: ac.signal });
  // Escape means "stay signed in" (on the 8 h warning that only closes the panel; the cap stays). It arrives as keydown when focus is in the panel
  // and as the browser's cancel request when focus is on the page behind it (after a click on the backdrop), so both do the same.
  // If the browser closes the panel anyway (a second Escape), 'close' clears `shown` so the next tick opens it again while the warning is due.
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    stay();
  }, { signal: ac.signal });
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    stay();
  }, { signal: ac.signal });
  dlg.addEventListener('close', () => { if (!dlg.open) shown = ''; }, { signal: ac.signal }); // a late event from our own close() must not hide a newly opened panel

  const timer = setInterval(tick, 1000);
  tick();
}
