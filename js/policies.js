// Policies (slice P): the leave policy and the privacy policy, for everyone to read. HR edits them as plain text.
import { rpc, state } from './api.js';
import { $, el, run, say, fail } from './dom.js';
import { askedOn } from './corrections.js';
import { POLICY_TITLES, normalizePolicy, policyProblem } from './policy-rules.js';

export function init() {} // nothing to wire once: the page is rebuilt on every visit

export async function show() {
  const list = await run(() => rpc('get_policies', {}), $('#sec-policies'));
  if (list) draw(list);
}

function draw(list) {
  const hr = state.me.role === 'hr';
  $('#pol-list').replaceChildren(
    ...list.map((p) => {
      const title = POLICY_TITLES[p.key] ?? p.key;
      const body = el('div', { class: 'policy-text' }, p.body);
      const who = el('p', { class: 'note' }, p.updated_at ? `Last changed by ${p.updated_by_name ?? 'HR'}, ${askedOn(p.updated_at)}.` : 'Not changed yet.');
      const parts = [el('h3', {}, title), body, who];
      if (hr) {
        const box = el('textarea', { rows: 12, maxlength: 20000, 'aria-label': `${title} text` });
        box.value = p.body;
        parts.push(
          el('div', { class: 'no-print' }, box),
          el('div', { class: 'actions no-print' }, el('button', { type: 'button', class: 'btn primary', 'aria-label': `Save ${title}`, onclick: () => save(p.key, title, box) }, 'Save')),
        );
      }
      return el('section', { class: 'card', 'aria-label': title }, ...parts);
    }),
  );
}

async function save(key, title, box) {
  const body = normalizePolicy(box.value);
  const problem = policyProblem(body);
  if (problem) return fail(problem);
  await run(async () => {
    await rpc('save_policy', { p_key: key, p_body: body });
    draw(await rpc('get_policies', {}));
    say(`${title} saved.`);
  }, $('#sec-policies'));
}
