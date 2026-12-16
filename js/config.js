// Supabase dashboard > Project Settings > API: "Project URL" and the publishable key (sb_publishable_...). Both are public by design.
// Never put the secret key (sb_secret_...) or the service_role key here: this file is public and runs in every browser.
// Plain exports only: Node scripts import this file too. While either value is still the exact placeholder 'YOUR_SUPABASE_URL' / 'YOUR_SUPABASE_ANON_KEY', the page shows "App not configured yet. See README."
// The export name SUPABASE_ANON_KEY is kept because scripts and tests import it; it holds the publishable key.
export const SUPABASE_URL = 'https://vthxvazuzshcetnjihxy.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_RZKi4nI91lmf9_labtDCZw_JOQOVEJR';
// Cloudflare Turnstile SITE key: public by design, like the two values above. The matching secret key lives only in the
// Pages environment variable TURNSTILE_SECRET and never in this repository.
// '' switches the check off. Keep it '' until go-live, then put the real site key here. '' is also the emergency off switch
// (and the right value on a host without functions/api/verify, such as GitHub Pages). For local runs only, Cloudflare's dummy
// always-pass key is 1x00000000000000000000AA: never commit it.
export const TURNSTILE_SITE_KEY = '0x4AAAAAAGwvE7JfQYJbrqDZ';
