// The tenure badge shown on the person's Dashboard and in HR's People list. The bands and taglines are in tenure-rules.js.
import { el, today } from './dom.js';
import { tenureBand, tenureText } from './tenure-rules.js';

/** A coloured badge with the tagline as text, then the time in words; null without a usable date of joining. leaving: date of leaving, if any. */
export function tenureBadge(doj, leaving) {
  const band = tenureBand(doj, today(), leaving);
  if (!band) return null;
  return el('span', { class: 'chip tenure', 'data-fam': band.fam }, band.tagline, el('span', { class: 'muted' }, ` · ${tenureText(doj, today(), leaving)}`));
}
