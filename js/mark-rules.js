// Which status codes the Mark screen offers. The server refuses the others again (a supervisor: forbidden), so leave rules cannot be bypassed by marking.
export const SUPERVISOR_CODES = ['P', 'A', 'OD']; // owner: a supervisor marks only these

/** codes: state.codes. hr: the viewer is HR. wfhEligible: the person on the row may work from home (HR only ever marks WFH). */
export const markableCodes = (codes, { hr, wfhEligible = false }) =>
  codes.filter((c) => c.active && (hr ? c.code !== 'WFH' || wfhEligible : SUPERVISOR_CODES.includes(c.code)));
