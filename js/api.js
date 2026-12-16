// The only file that talks to Supabase. Data goes through the selects and RPCs of docs/CONTRACT.md sections 5 and 6, never direct writes.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// createClient throws on a placeholder URL, so only build it once real values are pasted in.
export const configured = SUPABASE_URL !== 'YOUR_SUPABASE_URL' && SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY';
// sessionStorage: closing the browser signs the person out (shared site PCs). The PKCE verifier lives in the same storage and
// survives the same-tab Google redirect. Cost: a new tab means signing in again.
export const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { flowType: 'pkce', storage: window.sessionStorage } })
  : null;

// Shared, read-mostly data: the signed-in profile, every status code (inactive ones too, old rows still use them) and visible profiles.
export const state = { me: null, codes: [], codeOf: new Map(), profiles: [], byId: new Map() };

// supabase-js reports failures as { error }. The RPC's exception text ('forbidden', ...) becomes .code for errorText().
const unwrap = ({ data, error }) => {
  if (error) throw Object.assign(new Error(error.message), { code: String(error.message ?? '').trim() });
  return data;
};

export const rpc = async (name, args) => unwrap(await sb.rpc(name, args));

export async function loadCodes() {
  state.codes = unwrap(await sb.from('status_codes').select('code,label,present_value,is_comp_off,active,sort').order('sort'));
  state.codeOf = new Map(state.codes.map((c) => [c.code, c]));
}

export async function loadProfiles() {
  state.profiles = unwrap(
    await sb.from('profiles').select('id,email,full_name,emp_code,department,doj,phone,role,supervisor_id,wfh_eligible,active').order('full_name'),
  );
  state.byId = new Map(state.profiles.map((p) => [p.id, p]));
}

// "Name (code)" for a profile id; falls back to the raw id.
export const label = (id) => {
  const p = state.byId.get(id);
  return p ? `${p.full_name} (${p.emp_code})` : (id ?? '');
};
