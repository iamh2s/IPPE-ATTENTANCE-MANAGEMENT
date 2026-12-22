// Keep-alive: calls the ping RPC so the free Supabase project is not paused.
// Reads the public URL and anon key from js/config.js, so it needs no secrets.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CONFIG = new URL('../js/config.js', import.meta.url);

// Exit 1, not 0: a skip means the keep-alive did not run, so the scheduled run must show red.
const skip = (why) => {
  console.error(`Keep-alive did not run: ${why}. See README.`);
  process.exit(1);
};

if (!existsSync(fileURLToPath(CONFIG))) skip('js/config.js does not exist yet');
const { SUPABASE_URL = '', SUPABASE_ANON_KEY = '' } = await import(CONFIG.href);
if (SUPABASE_URL === 'YOUR_SUPABASE_URL' || SUPABASE_ANON_KEY === 'YOUR_SUPABASE_ANON_KEY') {
  skip('js/config.js still has placeholders');
}
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(SUPABASE_URL) || !SUPABASE_ANON_KEY) {
  skip('js/config.js needs a https://<project>.supabase.co URL and an anon key');
}

const res = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/ping`, {
  method: 'POST',
  headers: {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    'Content-Type': 'application/json',
  },
  body: '{}',
});
const text = (await res.text()).slice(0, 200);
console.log(`ping: HTTP ${res.status} ${text}`);
if (res.status !== 200) {
  console.error(`Keep-alive failed: expected HTTP 200, got ${res.status}`);
  process.exit(1);
}
