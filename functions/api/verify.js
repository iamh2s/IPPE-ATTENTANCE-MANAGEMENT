// Cloudflare Pages Function: POST /api/verify with {"token": "<Turnstile token>"}. The browser calls it before it starts Google sign-in.
// Needs the Pages secret env.TURNSTILE_SECRET (never logged, never returned). Answers: 200 {ok:true} | 400 bad body | 403 token refused
// | 405 not POST | 413 body over 4 KB | 500 secret missing | 502 Cloudflare unreachable or any problem that is not the visitor's token
// (wrong secret, internal-error, unknown error code, or one of those mixed with a token code). 403 only for a bad or already spent token.
// Honest limit: this deters casual bots only. Supabase's authorize URL is public, so a script can skip the page and this check.
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_BODY = 4096;
const MAX_TOKEN = 2048; // Cloudflare's documented maximum token length

const reply = (status, body, extra) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
  });

// At most MAX_BODY bytes, whatever Content-Length claims. null means too big. getReader() is the stream API every Workers runtime has.
async function readBody(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const dec = new TextDecoder();
  let size = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + dec.decode();
    size += value.byteLength;
    if (size > MAX_BODY) {
      reader.cancel().catch(() => {});
      return null;
    }
    out += dec.decode(value, { stream: true });
  }
}

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return reply(405, { ok: false }, { Allow: 'POST' });
  // Same origin only: a browser always sends Origin on a POST, and a missing one is refused too.
  if (request.headers.get('Origin') !== new URL(request.url).origin) return reply(403, { ok: false });
  const raw = await readBody(request);
  if (raw === null) return reply(413, { ok: false });
  let token;
  try {
    token = JSON.parse(raw)?.token;
  } catch {} // not JSON: token stays undefined
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN) return reply(400, { ok: false });
  if (!env.TURNSTILE_SECRET) return reply(500, { ok: false, error: 'server_error' });
  let result;
  try {
    const res = await fetch(SITEVERIFY, {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    result = await res.json();
  } catch {
    return reply(502, { ok: false });
  }
  if (result?.success === true) return reply(200, { ok: true });
  // Only the visitor's token is refused. Anything else (wrong or rotated secret, internal-error, bad-request, unknown code) is ours or Cloudflare's: 502, and the page lets sign-in go ahead.
  const codes = result?.['error-codes'];
  const has = (...names) => Array.isArray(codes) && codes.some((c) => names.includes(c));
  if (has('missing-input-secret', 'invalid-input-secret', 'internal-error')) return reply(502, { ok: false }); // ours or Cloudflare's, even next to a token code
  return has('invalid-input-response', 'timeout-or-duplicate') ? reply(403, { ok: false }) : reply(502, { ok: false });
}
