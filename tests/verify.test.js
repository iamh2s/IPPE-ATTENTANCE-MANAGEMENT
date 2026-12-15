// functions/api/verify.js with a fake Cloudflare: no network, no wrangler. Run by `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/verify.js';

const ORIGIN = 'https://attendance.example';
const SECRET = 'fake-turnstile-secret-for-tests';
const env = { TURNSTILE_SECRET: SECRET };

// Run one call with `fetch` replaced by a fake siteverify. Returns the response, its text and what was sent to Cloudflare.
async function call({ body = JSON.stringify({ token: 'tok' }), method = 'POST', origin = ORIGIN, e = env, cf = { success: true }, cfFails = false, stream } = {}) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, form: Object.fromEntries(init.body) });
    if (cfFails) throw new TypeError('network down');
    return new Response(JSON.stringify(cf));
  };
  try {
    const init = { method, headers: origin ? { Origin: origin } : {} };
    if (method === 'POST') Object.assign(init, stream ? { body: stream, duplex: 'half' } : { body });
    const res = await onRequest({ request: new Request(`${ORIGIN}/api/verify`, init), env: e });
    return { res, text: await res.text(), sent };
  } finally {
    globalThis.fetch = real;
  }
}

test('V-01 a good token goes to siteverify with the secret and answers 200 {ok:true}', async () => {
  const { res, text, sent } = await call();
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(text), { ok: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.deepEqual(sent[0].form, { secret: SECRET, response: 'tok' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('V-02 a token Cloudflare refuses answers 403 and never echoes the secret or Cloudflare error codes', async () => {
  const { res, text } = await call({ cf: { success: false, 'error-codes': ['invalid-input-response'] } });
  assert.equal(res.status, 403);
  assert.deepEqual(JSON.parse(text), { ok: false });
  assert.ok(!text.includes(SECRET));
});

test('V-03 only POST: every other method is 405 and never reaches Cloudflare', async () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH']) {
    const { res, sent } = await call({ method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'POST');
    assert.equal(sent.length, 0);
  }
});

test('V-04 same origin only: a missing or foreign Origin is 403 before any Cloudflare call', async () => {
  for (const origin of [null, 'https://evil.example', 'http://attendance.example', `${ORIGIN}.evil.example`, 'null']) {
    const { res, sent } = await call({ origin });
    assert.equal(res.status, 403, String(origin));
    assert.equal(sent.length, 0);
  }
});

test('V-05 bodies over 4 KB are 413, including a stream with no Content-Length', async () => {
  assert.equal((await call({ body: JSON.stringify({ token: 'x'.repeat(5000) }) })).res.status, 413);
  const chunks = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"token":"')); c.enqueue(new TextEncoder().encode('x'.repeat(5000))); c.close(); } });
  const r = await call({ stream: chunks });
  assert.equal(r.res.status, 413);
  assert.equal(r.sent.length, 0);
});

test('V-06 missing, empty, non-string, over-long or non-JSON tokens are 400', async () => {
  for (const body of ['', 'not json', '{}', '{"token":""}', '{"token":42}', '{"token":["a"]}', 'null', JSON.stringify({ token: 'x'.repeat(2049) })]) {
    const { res, sent } = await call({ body });
    assert.equal(res.status, 400, body.slice(0, 30));
    assert.equal(sent.length, 0);
  }
  assert.equal((await call({ body: JSON.stringify({ token: 'x'.repeat(2048) }) })).res.status, 200);
});

test('V-07 a missing secret is 500 with a generic message', async () => {
  for (const e of [{}, { TURNSTILE_SECRET: '' }]) {
    const { res, text, sent } = await call({ e });
    assert.equal(res.status, 500);
    assert.deepEqual(JSON.parse(text), { ok: false, error: 'server_error' });
    assert.equal(sent.length, 0);
  }
});

test('V-08 Cloudflare unreachable or answering garbage is 502, not a pass', async () => {
  assert.equal((await call({ cfFails: true })).res.status, 502);
  assert.equal((await call({ cf: 'oops' })).res.status, 502); // valid JSON with no success and no error code is not the visitor's fault
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html>', { status: 200 });
  try {
    const res = await onRequest({ request: new Request(`${ORIGIN}/api/verify`, { method: 'POST', headers: { Origin: ORIGIN }, body: '{"token":"t"}' }), env });
    assert.equal(res.status, 502);
  } finally {
    globalThis.fetch = real;
  }
});

test('V-09 only a bad or spent token is 403: invalid-input-response and timeout-or-duplicate', async () => {
  for (const code of ['invalid-input-response', 'timeout-or-duplicate']) {
    for (const codes of [[code], ['other-code', code]]) {
      const { res, text } = await call({ cf: { success: false, 'error-codes': codes } });
      assert.equal(res.status, 403, codes.join());
      assert.deepEqual(JSON.parse(text), { ok: false });
    }
  }
});

test('V-10 our own or Cloudflare problems are 502, never a refusal: secret errors, internal-error, bad-request, unknown codes, empty list', async () => {
  const cases = [
    ['invalid-input-secret'], ['missing-input-secret'], ['internal-error'], ['bad-request'], ['missing-input-response'], ['some-new-code'], [],
  ];
  for (const codes of cases) {
    const { res, text } = await call({ cf: { success: false, 'error-codes': codes } });
    assert.equal(res.status, 502, codes.join() || '(empty)');
    assert.deepEqual(JSON.parse(text), { ok: false });
    assert.ok(!text.includes(SECRET));
  }
  for (const cf of [{ success: false }, { success: false, 'error-codes': 'invalid-input-response' }, {}, [], null]) {
    assert.equal((await call({ cf })).res.status, 502, JSON.stringify(cf));
  }
});

test('V-11 success:true is the only 200: truthy look-alikes are not', async () => {
  for (const success of ['true', 1, {}]) assert.equal((await call({ cf: { success } })).res.status, 502, String(success));
});

test('V-12 the body is read with getReader() (works in Workers) and a body under the cap in many chunks is accepted', async () => {
  const enc = new TextEncoder();
  const parts = ['{"tok', 'en":"', 'a'.repeat(1000), '"}'];
  const stream = new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } });
  const r = await call({ stream });
  assert.equal(r.res.status, 200);
  assert.equal(r.sent[0].form.response, 'a'.repeat(1000));
});

test('V-13 a server-side code beats a token code: a list with a secret error or internal-error is 502 even when invalid-input-response is also there', async () => {
  for (const ours of ['invalid-input-secret', 'missing-input-secret', 'internal-error']) {
    for (const token of ['invalid-input-response', 'timeout-or-duplicate']) {
      for (const codes of [[ours, token], [token, ours]]) {
        const { res, text } = await call({ cf: { success: false, 'error-codes': codes } });
        assert.equal(res.status, 502, codes.join());
        assert.deepEqual(JSON.parse(text), { ok: false });
      }
    }
  }
});
