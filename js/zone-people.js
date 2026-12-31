// Who a zone is for (Spec R1). Pure: no DOM, no network. The server decides what is allowed; this only builds the choices and the words.

const byName = (a, b) => a.full_name.localeCompare(b.full_name);

/** The active people a zone can be chosen for: an HR zone any of them; a supervisor's (a 'team' kind) only that supervisor's team (owner = their id). */
export const eligible = (profiles = [], { kind, owner }) =>
  profiles.filter((p) => p.active && (kind === 'hr' || p.supervisor_id === owner)).sort(byName);

/** The search box: name, code or department, any case. */
export const matches = (p, q) => {
  const text = q.trim().toLowerCase();
  return !text || [p.full_name, p.emp_code, p.department].some((v) => (v ?? '').toLowerCase().includes(text));
};

/** The list's "Applies to" column: Everyone, Whole team, or "3 people: A, B, C" (the first three names, then "…"). */
export function whoText(z, byId) {
  if (z.scope === 'everyone') return 'Everyone';
  if (z.scope === 'team') return 'Whole team';
  if (!z.people?.length) return 'Chosen people'; // a zone you may not edit carries no list
  const names = z.people.map((id) => byId.get(id)?.full_name ?? 'someone no longer listed');
  return `${names.length} ${names.length === 1 ? 'person' : 'people'}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;
}
