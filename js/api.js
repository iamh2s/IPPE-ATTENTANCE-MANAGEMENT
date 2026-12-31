// The only file that talks to Supabase. Data goes through the selects and RPCs of docs/CONTRACT.md sections 5 and 6, never direct writes.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { setWorkRules, indiaDate } from './hours.js';
import { inApp } from './app-mode.js';

// createClient throws on a placeholder URL, so only build it once real values are pasted in.
export const configured = SUPABASE_URL !== 'YOUR_SUPABASE_URL' && SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY';
// sessionStorage: closing the browser signs the person out (shared site PCs). The PKCE verifier lives in the same storage and
// survives the same-tab Google redirect. Cost: a new tab means signing in again.
// The Android app is a personal phone: its session stays in localStorage so it survives a restart (Spec S2).
export const sb = !configured
  ? null
  : inApp()
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { flowType: 'pkce', storage: window.localStorage } })
    : createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { flowType: 'pkce', storage: window.sessionStorage } });

// Shared, read-mostly data: the signed-in profile, every status code (inactive ones too, old rows still use them) and visible profiles.
// holidays: a Set of 'YYYY-MM-DD' (a year back to a year ahead); holidayNames: the same dates with their names.
export const state = { me: null, codes: [], codeOf: new Map(), profiles: [], byId: new Map(), rules: [], holidays: new Set(), holidayNames: new Map(), departments: null };

// supabase-js reports failures as { error }. The RPC's exception text ('forbidden', ...) becomes .code for errorText().
const unwrap = ({ data, error }) => {
  if (error) throw Object.assign(new Error(error.message), { code: String(error.message ?? '').trim(), detail: String(error.details ?? '').trim() });
  return data;
};

export const rpc = async (name, args) => unwrap(await sb.rpc(name, args));

export async function loadCodes() {
  state.codes = unwrap(await sb.from('status_codes').select('code,label,present_value,is_comp_off,active,sort').order('sort'));
  state.codeOf = new Map(state.codes.map((c) => [c.code, c]));
}

export async function loadProfiles() {
  state.profiles = unwrap(
    await sb.from('profiles').select('id,email,full_name,emp_code,department,doj,date_of_leaving,phone,role,worker_type,supervisor_id,wfh_eligible,active,is_owner').order('full_name'),
  );
  state.byId = new Map(state.profiles.map((p) => [p.id, p]));
}

// The department list ({ id, name, active }), read when a screen needs it; skipped when read in the last minute, unless force.
let departmentsAt = 0;
export async function loadDepartments(force = false) {
  if (!force && state.departments && Date.now() - departmentsAt < 60_000) return;
  state.departments = await rpc('get_departments');
  departmentsAt = Date.now();
}

// Holidays from a year back to a year ahead (get_holidays reads at most 366 days at a time). Skipped when read in the last minute, unless force.
let holidaysAt = 0;
export async function loadHolidays(force = false) {
  if (!force && Date.now() - holidaysAt < 60_000) return;
  const t = Date.parse(`${indiaDate()}T00:00:00Z`);
  const day = (n) => new Date(t + n * 864e5).toISOString().slice(0, 10);
  const [past, ahead] = await Promise.all([
    rpc('get_holidays', { p_from: day(-366), p_to: day(0) }),
    rpc('get_holidays', { p_from: day(1), p_to: day(366) }),
  ]);
  const rows = [...past, ...ahead];
  state.holidays = new Set(rows.map((h) => h.holiday_date));
  state.holidayNames = new Map(rows.map((h) => [h.holiday_date, h.name]));
  holidaysAt = Date.now();
}

// Work-hour rules (get_work_rules): kept for the settings screen, and handed to hours.js so every day is judged by its own rule.
export async function loadWorkRules() {
  state.rules = await rpc('get_work_rules');
  setWorkRules(state.rules);
}

// "Name (code)" for a profile id; falls back to the raw id.
export const label = (id) => {
  const p = state.byId.get(id);
  return p ? `${p.full_name} (${p.emp_code})` : (id ?? '');
};
