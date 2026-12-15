// The sign-in gate fails open: only an explicit 403 from /api/verify refuses. Everything else lets Google sign-in start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdict, widgetVerdict } from '../js/gate-verdict.js';

test('G-01 a 403 is the only refusal', () => {
  assert.equal(verdict(403), 'refused');
});

test('G-02 a 200 proceeds', () => {
  assert.equal(verdict(200), 'proceed');
});

test('G-03 every other status proceeds: 4xx, 5xx, rate limits, wrong method, redirects', () => {
  for (const status of [204, 301, 400, 401, 404, 405, 413, 429, 500, 502, 503, 522]) assert.equal(verdict(status), 'proceed', String(status));
});

test('G-04 no status at all (network error, timeout, abort) proceeds', () => {
  for (const status of [undefined, null, NaN, 0, '403']) assert.equal(verdict(status), 'proceed', String(status));
});

// Widget error codes (Cloudflare Turnstile client errors): 3xxxxx = client execution error (possibly a bot), 6xxxxx = challenge failed.
test('G-05 widget codes starting with 3 or 6 are refused (keeps the lock)', () => {
  for (const code of ['300030', '300010', '600010', '600000', 300030, 600010]) assert.equal(widgetVerdict(code), 'refused', String(code));
});

test('G-06 every other widget code proceeds: unsupported browser, blocked iframe, bad config, network', () => {
  for (const code of ['110500', '200500', '110600', '400020', '102', '106010', '110100', '110200', '100000']) assert.equal(widgetVerdict(code), 'proceed', code);
});

test('G-07 no widget code at all proceeds', () => {
  for (const code of [undefined, null, '', 0, NaN]) assert.equal(widgetVerdict(code), 'proceed', String(code));
});
