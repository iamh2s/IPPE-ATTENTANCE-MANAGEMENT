// Dashboard tips. The quick buttons and most tips are plain text in index.html (data-for says who sees a button); the two below depend on the person.
export const UNMARKED_TIP = { hr: 'No check-in or mark today. From 18 Dec, these become Absent (A) at 12:10 AM unless marked.', supervisor: 'Your team members with no mark today.' };

export const compTip = (me) => (me.worker_type === 'labour' ? 'Earned by working a company holiday or a Sunday, or for every 8 approved overtime hours.' : 'Earned by working a company holiday.');

/** Which quick buttons (data-for) this person sees. A supervisor and a labourer also have the employee buttons; HR has its own. */
export const audience = (me) => (me.role === 'hr' ? ['hr'] : [...(me.role === 'supervisor' ? ['sup'] : []), 'own', ...(me.worker_type === 'labour' ? ['labour'] : [])]);
