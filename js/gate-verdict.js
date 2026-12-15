// Fail open: our check or Cloudflare being down must never lock staff out, and the gate is UI-only anyway (Supabase's sign-in URL is public).
// Only an explicit 403 refuses. A status of undefined means the call never got an answer (network error, timeout).
export const verdict = (status) => (status === 403 ? 'refused' : 'proceed');

// Turnstile widget error codes: 3xxxxx is a client execution error (possibly a bot) and 6xxxxx is a failed challenge, so those stay locked.
// Every other code (unsupported browser 110500, a blocked iframe 200500, bad config, network) or no code at all is not the visitor's fault: proceed.
export const widgetVerdict = (code) => (/^[36]/.test(String(code ?? '')) ? 'refused' : 'proceed');
