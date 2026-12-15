// Session timers (js/session.js createEngine) driven by a fake clock: no real waiting, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDLE_MS, WARN_MS, MAX_MS, MAX_WARN_MS, createEngine } from '../js/session.js';

const MIN = 60_000;
// A fake clock the test moves by hand. Every engine call reads it, like Date.now() on a real machine.
const setup = (startedAt) => {
  const c = { t: 1_000_000 };
  const e = createEngine(() => c.t, startedAt);
  return { c, e, at: (ms) => (c.t = 1_000_000 + ms) };
};

// A user who is busy: one activity a minute up to and including `untilMs`.
const busy = ({ e, at }, untilMs) => {
  for (let t = MIN; t <= untilMs; t += MIN) {
    at(t);
    e.activity();
  }
};

test('S-01 the owner rules: 15 min idle, 60 s idle warning, 8 h cap, 5 min cap warning', () => {
  assert.equal(IDLE_MS, 15 * MIN);
  assert.equal(WARN_MS, 60_000);
  assert.equal(MAX_MS, 8 * 60 * MIN);
  assert.equal(MAX_WARN_MS, 5 * MIN);
});

test('S-02 a fresh session is ok', () => {
  const { e } = setup();
  assert.deepEqual(e.view(), { phase: 'ok' });
});

test('S-03 the idle warning starts exactly WARN_MS before the idle limit, with the time left', () => {
  const { e, at } = setup();
  at(IDLE_MS - WARN_MS - 1);
  assert.equal(e.view().phase, 'ok');
  at(IDLE_MS - WARN_MS);
  assert.deepEqual(e.view(), { phase: 'warn', reason: 'idle', left: WARN_MS });
  at(IDLE_MS - 10_000);
  assert.deepEqual(e.view(), { phase: 'warn', reason: 'idle', left: 10_000 });
});

test('S-04 no activity for IDLE_MS signs out as idle', () => {
  const { e, at } = setup();
  at(IDLE_MS - 1);
  assert.equal(e.view().phase, 'warn');
  at(IDLE_MS);
  assert.deepEqual(e.view(), { phase: 'out', reason: 'idle', left: 0 });
});

test('S-05 activity resets the idle clock', () => {
  const { e, at } = setup();
  at(10 * MIN);
  assert.equal(e.activity().recorded, true);
  at(10 * MIN + IDLE_MS - WARN_MS - 1);
  assert.equal(e.view().phase, 'ok');
  at(10 * MIN + IDLE_MS);
  assert.equal(e.view().reason, 'idle');
  assert.equal(e.view().phase, 'out');
});

test('S-06 activity is recorded at most once per second', () => {
  const { e, at } = setup();
  at(5000);
  assert.equal(e.activity().recorded, true);
  at(5400);
  assert.equal(e.activity().recorded, false);
  at(5999);
  assert.equal(e.activity().recorded, false);
  at(6000);
  assert.equal(e.activity().recorded, true);
});

test('S-07 while the idle warning shows, plain activity does not dismiss it; only stay() does', () => {
  const { e, at } = setup();
  at(IDLE_MS - 30_000);
  const v = e.activity();
  assert.equal(v.phase, 'warn');
  assert.equal(v.recorded, false);
  assert.equal(e.view().phase, 'warn');
  assert.equal(e.stay().phase, 'ok');
  at(IDLE_MS - 30_000 + IDLE_MS - WARN_MS - 1);
  assert.equal(e.view().phase, 'ok');
});

test('S-08 constant activity never extends the 8 h cap: warning 5 min before, sign-out at 8 h', () => {
  const { e, at } = setup();
  for (let t = MIN; t < MAX_MS - MAX_WARN_MS; t += MIN) {
    at(t);
    assert.equal(e.activity().phase, 'ok', `minute ${t / MIN}`);
  }
  at(MAX_MS - MAX_WARN_MS);
  assert.deepEqual(e.view(), { phase: 'warn', reason: 'max', left: MAX_WARN_MS });
  at(MAX_MS - 1);
  assert.equal(e.view().phase, 'warn');
  at(MAX_MS);
  assert.deepEqual(e.view(), { phase: 'out', reason: 'max', left: 0 });
});

test('S-09 "Stay signed in" on the cap warning closes it but the cap stays: still out at 8 h', () => {
  const s = setup();
  const { e, at } = s;
  busy(s, MAX_MS - MAX_WARN_MS - MIN);
  at(MAX_MS - MAX_WARN_MS + 1000);
  assert.equal(e.view().reason, 'max');
  assert.equal(e.stay().phase, 'ok');
  at(MAX_MS - 1000);
  e.activity();
  assert.equal(e.view().phase, 'ok');
  at(MAX_MS);
  assert.equal(e.view().reason, 'max');
  assert.equal(e.view().phase, 'out');
});

test('S-10 a laptop that slept past the limit is signed out on wake, and the waking activity does not rescue it', () => {
  const idle = setup();
  idle.at(40 * MIN); // slept 40 minutes, no timer ever ran
  const v = idle.e.activity();
  assert.equal(v.phase, 'out');
  assert.equal(v.reason, 'idle');
  assert.equal(v.recorded, false);
  assert.equal(idle.e.view().phase, 'out');
  const long = setup();
  long.at(9 * 60 * MIN);
  assert.equal(long.e.view().reason, 'max'); // past the cap beats idle
});

test('S-11 when both warnings are due, the one that ends sooner is shown; staying out of idle then shows the cap warning', () => {
  const s = setup();
  const { e, at } = s;
  busy(s, MAX_MS - 19 * MIN); // last activity 19 min before the cap
  at(MAX_MS - MAX_WARN_MS); // idle has 60 s left, the cap 300 s
  assert.deepEqual(e.view(), { phase: 'warn', reason: 'idle', left: WARN_MS });
  assert.deepEqual(e.stay(), { phase: 'warn', reason: 'max', left: MAX_WARN_MS });
});

test('S-12 a sign-in time older than the cap (page reloaded late) is out at once', () => {
  const { c, e } = setup(1_000_000 - MAX_MS - 5);
  assert.deepEqual(e.view(), { phase: 'out', reason: 'max', left: 0 });
  assert.equal(c.t, 1_000_000);
});

test('S-13 activity in another tab resets idle here but never the cap, and cannot undo a sign-out', () => {
  const a = setup();
  a.at(10 * MIN);
  a.e.remote();
  a.at(10 * MIN + IDLE_MS - WARN_MS - 1);
  assert.equal(a.e.view().phase, 'ok');
  const b = setup();
  busy(b, MAX_MS - 2 * MIN);
  b.at(MAX_MS - 1000);
  b.e.remote();
  assert.equal(b.e.view().reason, 'max');
  b.at(MAX_MS);
  b.e.remote();
  assert.equal(b.e.view().phase, 'out');
  const c = setup();
  c.at(IDLE_MS + 5000);
  c.e.remote();
  assert.equal(c.e.view().phase, 'out');
});

// ---- cross-tab message filter (pure) ----
import * as S from '../js/session.js';

test('S-14 messages from another person are ignored, whatever they say', () => {
  for (const type of ['active', 'out']) for (const reason of ['manual', 'idle', 'max', undefined]) {
    assert.equal(S.inbound({ type, reason, id: 'u2' }, 'u1'), 'ignore', `${type}/${reason}`);
  }
});

test('S-15 messages with no id, or when this tab has no id, are ignored', () => {
  assert.equal(S.inbound({ type: 'active' }, 'u1'), 'ignore');
  assert.equal(S.inbound({ type: 'out', reason: 'manual' }, 'u1'), 'ignore');
  assert.equal(S.inbound({ type: 'active', id: undefined }, undefined), 'ignore');
  assert.equal(S.inbound(null, 'u1'), 'ignore');
  assert.equal(S.inbound('out', 'u1'), 'ignore');
});

test('S-16 same person: activity resets idle, a manual or idle sign-out ends this tab too, "max" never does', () => {
  assert.equal(S.inbound({ type: 'active', id: 'u1' }, 'u1'), 'remote');
  assert.equal(S.inbound({ type: 'out', reason: 'manual', id: 'u1' }, 'u1'), 'end-other');
  assert.equal(S.inbound({ type: 'out', reason: 'idle', id: 'u1' }, 'u1'), 'end-idle');
  assert.equal(S.inbound({ type: 'out', reason: 'max', id: 'u1' }, 'u1'), 'ignore'); // each tab has its own 8 hours
  assert.equal(S.inbound({ type: 'out', reason: 'whatever', id: 'u1' }, 'u1'), 'ignore');
  assert.equal(S.inbound({ type: 'hello', id: 'u1' }, 'u1'), 'ignore');
});

// ---- the browser side, with a fake page ----
function fakePage() {
  const els = {};
  const mk = (id) => (els[id] ??= {
    id, textContent: '', open: false, isConnected: true, handlers: {}, shows: 0,
    addEventListener(t, f) { (this.handlers[t] ??= []).push(f); },
    showModal() { this.open = true; this.shows++; },
    close() { this.open = false; },
    focus() {},
    fire(t, ev = {}) { const e = { preventDefault() { e.prevented = true; }, ...ev }; for (const f of this.handlers[t] ?? []) f(e); return e; },
  });
  const clock = { t: 100_000_000 }; // later than MAX_MS so a pre-dated sign-in time stays positive
  const store = new Map();
  const channels = [];
  const intervals = [];
  const saved = {};
  const put = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  put('document', { querySelector: (sel) => mk(sel.slice(1)), activeElement: null, hidden: false });
  put('addEventListener', () => {});
  put('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
  put('BroadcastChannel', class { constructor() { this.posted = []; channels.push(this); } postMessage(m) { this.posted.push(m); } close() {} });
  put('setInterval', (f) => { intervals.push(f); return intervals.length; });
  put('clearInterval', () => {});
  const realNow = Date.now;
  Date.now = () => clock.t;
  return {
    dlg: mk('session-dialog'), clock, store, channels,
    tick: () => intervals.at(-1)(),
    restore() {
      Date.now = realNow;
      for (const [k, d] of Object.entries(saved)) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
    },
  };
}

// Run one scenario on a fake page. `signedAgo` pre-dates the sign-in (for the 8 h cap tests).
function scenario(fn, { signedAgo = 0 } = {}) {
  const p = fakePage();
  const ends = [];
  try {
    if (signedAgo) p.store.set('ippe.signedInAt', String(p.clock.t - signedAgo));
    S.start({ id: 'u1', onEnd: (r) => ends.push(r), onSignOut: () => {} });
    fn({ ...p, ends, ch: () => p.channels[0] });
  } finally {
    p.restore();
  }
}

test('S-17 if the browser closes the panel itself, the next tick opens it again while the warning is still due', () => {
  scenario(({ dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    assert.equal(dlg.open, true);
    assert.equal(dlg.shows, 1);
    dlg.open = false; // second Escape, or anything else the browser does
    dlg.fire('close');
    clock.t += 1000;
    tick();
    assert.equal(dlg.open, true, 'panel is back');
    assert.equal(dlg.shows, 2);
  });
});

test('S-18 a late "close" event from our own close() must not hide that the next panel is open', () => {
  scenario(({ dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    dlg.fire('close'); // dlg.open is still true: this is not a real close
    clock.t += 1000;
    tick();
    assert.equal(dlg.shows, 1, 'no second showModal on an open panel');
  });
});

test('S-19 the browser\'s cancel (Escape from anywhere on the page) means "stay signed in" on the idle warning', () => {
  scenario(({ dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    const e = dlg.fire('cancel');
    assert.equal(e.prevented, true);
    assert.equal(dlg.open, false);
    clock.t += 2 * MIN;
    tick();
    assert.equal(dlg.open, false, 'idle clock restarted: no new warning for a while');
  });
});

test('S-20 Escape on the 8 h warning also only closes the panel; the cap still ends the session', () => {
  scenario(({ dlg, clock, tick, ends }) => {
    tick();
    assert.equal(dlg.open, true);
    assert.equal(dlg.fire('keydown', { key: 'Escape' }).prevented, true);
    assert.equal(dlg.open, false);
    dlg.fire('cancel');
    assert.equal(ends.length, 0);
    clock.t += 3 * MIN;
    tick();
    assert.deepEqual(ends, [], 'still before the cap');
    assert.equal(dlg.open, false, 'the closed panel stays closed');
    clock.t += 2 * MIN;
    tick();
    assert.deepEqual(ends, ['max']);
  }, { signedAgo: MAX_MS - 4 * MIN });
});

test('S-21 other tabs: another person\'s messages and another tab\'s "max" change nothing; the same person\'s manual sign-out ends this tab', () => {
  scenario(({ ch, ends, dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    ch().onmessage({ data: { type: 'active', id: 'u2' } });
    assert.equal(dlg.open, true, "another person's activity does not reset idle");
    ch().onmessage({ data: { type: 'out', reason: 'manual', id: 'u2' } });
    ch().onmessage({ data: { type: 'out', reason: 'max', id: 'u1' } });
    assert.deepEqual(ends, []);
    ch().onmessage({ data: { type: 'active', id: 'u1' } });
    assert.equal(dlg.open, false, "the same person's activity does");
    ch().onmessage({ data: { type: 'out', reason: 'manual', id: 'u1' } });
    assert.deepEqual(ends, ['other']);
  });
});

test('S-22 every message this tab sends carries the person\'s id', () => {
  scenario(({ ch, dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    dlg.fire('cancel'); // stay
    clock.t += IDLE_MS + 1;
    tick(); // out
    assert.ok(ch().posted.length >= 2);
    for (const m of ch().posted) assert.equal(m.id, 'u1', JSON.stringify(m));
    assert.ok(ch().posted.some((m) => m.type === 'out' && m.reason === 'idle'));
  });
});

test('S-23 the browser delivers "close" late (it is queued): a tick that sees the panel shut reopens it without waiting for the event', () => {
  scenario(({ dlg, clock, tick }) => {
    clock.t += IDLE_MS - WARN_MS + 1000;
    tick();
    dlg.open = false; // closed by the browser, no 'close' event yet
    clock.t += 1000;
    tick();
    assert.equal(dlg.open, true);
    assert.equal(dlg.shows, 2);
    dlg.fire('close'); // the late event arrives while the panel is open again
    clock.t += 1000;
    tick();
    assert.equal(dlg.shows, 2);
  });
});

// ---- SIGNED_OUT arrives in every tab of the origin (Supabase broadcasts it); act only when this tab's own session is gone ----
test('S-24 SIGNED_OUT while this tab still has its own session changes nothing: no reload, timers and sign-in time stay', async () => {
  const p = fakePage();
  try {
    const ends = [];
    S.start({ id: 'u1', onEnd: (r) => ends.push(r), onSignOut: () => {} });
    let reloads = 0;
    const acted = await S.signedOut({ hasSession: async () => ({ user: 'u1' }), reload: () => reloads++ });
    assert.equal(acted, false);
    assert.equal(reloads, 0);
    assert.equal(p.channels[0].posted.length, 0, 'nothing is broadcast to the other tabs');
    assert.notEqual(p.store.get('ippe.signedInAt'), undefined, 'the 8 h clock is kept');
    p.clock.t += IDLE_MS - WARN_MS + 1000;
    p.tick();
    assert.equal(p.dlg.open, true, 'the idle timer still runs');
    p.clock.t += WARN_MS;
    p.tick();
    assert.deepEqual(ends, ['idle'], 'and still signs this tab out when it is due');
  } finally {
    p.restore();
  }
});

test('S-25 SIGNED_OUT with no session left in this tab leaves (tells this person\'s other tabs) and reloads', async () => {
  const p = fakePage();
  try {
    const ends = [];
    S.start({ id: 'u1', onEnd: (r) => ends.push(r), onSignOut: () => {} });
    let reloads = 0;
    const acted = await S.signedOut({ hasSession: async () => null, reload: () => reloads++ });
    assert.equal(acted, true);
    assert.equal(reloads, 1);
    assert.deepEqual(p.channels[0].posted, [{ type: 'out', reason: 'manual', id: 'u1' }]);
    assert.equal(p.store.get('ippe.signedInAt'), undefined);
    assert.deepEqual(ends, [], 'a manual sign-out is not a timeout');
  } finally {
    p.restore();
  }
});

test('S-26 after a timeout already ended this tab, SIGNED_OUT with no session just reloads', async () => {
  const p = fakePage();
  try {
    S.start({ id: 'u1', onEnd: () => {}, onSignOut: () => {} });
    p.clock.t += IDLE_MS + 1;
    p.tick(); // idle out
    const sent = p.channels[0].posted.length;
    let reloads = 0;
    await S.signedOut({ hasSession: async () => null, reload: () => reloads++ });
    assert.equal(reloads, 1);
    assert.equal(p.channels[0].posted.length, sent, 'no second broadcast');
  } finally {
    p.restore();
  }
});

test('S-27 if the session check itself fails (getSession rejects), SIGNED_OUT counts as signed out: leave and reload both run', async () => {
  const p = fakePage();
  try {
    S.start({ id: 'u1', onEnd: () => {}, onSignOut: () => {} });
    let reloads = 0;
    const acted = await S.signedOut({ hasSession: async () => { throw new Error('storage unavailable'); }, reload: () => reloads++ });
    assert.equal(acted, true);
    assert.equal(reloads, 1);
    assert.deepEqual(p.channels[0].posted, [{ type: 'out', reason: 'manual', id: 'u1' }]);
  } finally {
    p.restore();
  }
});
