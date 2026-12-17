// Test mode for scripts/serve.mjs: the local app talks to a separate TEST Supabase project. Pure: no files, no network.
// The files on disk never change; only the bytes served are rewritten. Refusals never print the value that was refused.

const URL_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const KEY_RE = /^sb_publishable_[A-Za-z0-9_-]+$/;

/** Checks the two --test values. Returns { url, key } or { error } with a message for the terminal. */
export function checkTestArgs(url, key, liveUrl) {
  if (typeof url !== 'string' || !URL_RE.test(url)) {
    return { error: 'TEST MODE refused: the URL must look like https://<project ref>.supabase.co (no path). The value is not shown.' };
  }
  if (url === liveUrl) return { error: '--test is for the test project only. The live project in js/config.js is refused.' };
  if (typeof key !== 'string') return { error: 'TEST MODE refused: the publishable key (sb_publishable_...) must follow the URL.' };
  if (key.startsWith('sb_secret_') || key.startsWith('eyJ')) {
    return { error: 'TEST MODE refused: that is a secret or service key. Never use that here; use the publishable key (sb_publishable_...). The value is not shown.' };
  }
  if (!KEY_RE.test(key)) return { error: 'TEST MODE refused: the key must start with sb_publishable_. The value is not shown.' };
  return { url, key };
}

/** The served text of js/config.js ('config') or index.html ('index') in test mode. Throws if an expected line is missing (fail closed). */
export function testText(name, text, { url, key }, liveUrl) {
  if (name === 'config') {
    const out = text
      .replace(/^export const SUPABASE_URL = .*$/m, `export const SUPABASE_URL = '${url}';`)
      .replace(/^export const SUPABASE_ANON_KEY = .*$/m, `export const SUPABASE_ANON_KEY = '${key}';`)
      .replace(/^export const TURNSTILE_SITE_KEY = .*$/m, "export const TURNSTILE_SITE_KEY = '';");
    if (!out.includes(`SUPABASE_URL = '${url}'`) || !out.includes(`SUPABASE_ANON_KEY = '${key}'`) || !out.includes("TURNSTILE_SITE_KEY = ''")) {
      throw new Error('test mode could not rewrite config.js');
    }
    return out;
  }
  // index.html: the CSP host and the title. The live host (no scheme) is the same string wherever it appears.
  const liveHost = liveUrl.replace('https://', '');
  const testHost = url.replace('https://', '');
  if (!text.includes(liveHost) || !text.includes('<title>')) throw new Error('test mode could not rewrite index.html');
  return text.split(liveHost).join(testHost).replace('<title>', '<title>TEST · ');
}
