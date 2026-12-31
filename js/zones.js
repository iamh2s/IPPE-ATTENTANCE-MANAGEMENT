// Work zones (supervisor, HR): a circle on the map where check-in is allowed. HR sees all zones; a supervisor sees the "everyone" zones and their own.
// Only the server decides who may edit (can_edit) and what a zone applies to. Same list-and-form pattern as codes.js.
import { rpc, state } from './api.js';
import { $, el, emptyRow, run, say, fail, errorText, mapsLink } from './dom.js';
import { zoneMap } from './map.js';
import { eligible, matches, whoText } from './zone-people.js';
import { RADIUS, MAX_ACCURACY_M, accuracyOk, zoneProblem, here, whereError, parseMapsText } from './geo.js';

let zones = [];
let editing = null; // id of the zone in the form, or null for a new one
let deleting = null; // the zone whose delete panel is open
const chosen = new Set(); // ids ticked in the form; a search hides boxes but keeps their ticks
let who = { kind: 'hr', owner: null }; // what the form being filled is for: an HR zone, or a supervisor's ('team') whose team the people come from
let ready = false; // the form has been set up
let map = null; // the map on this screen, once Leaflet has loaded; the number fields work without it

export function init() {
  $('#zone-form').addEventListener('submit', submit);
  $('#zone-clear').addEventListener('click', reset);
  for (const id of ['#zone-for-all', '#zone-for-people']) $(id).addEventListener('change', drawWho);
  $('#zone-people-q').addEventListener('input', drawPeople);
  $('#zone-here').addEventListener('click', useHere);
  $('#zone-paste-go').addEventListener('click', fillFromPaste);
  $('#zone-del-send').addEventListener('click', sendCode);
  $('#zone-del-again').addEventListener('click', sendCode);
  $('#zone-del-cancel').addEventListener('click', () => closeDelete(true));
  $('#zone-del').addEventListener('submit', finishDelete);
  $('#zone-del').addEventListener('keydown', (e) => e.key === 'Escape' && closeDelete(true));
  for (const id of ['#zone-lat', '#zone-lng']) $(id).addEventListener('input', () => pinFromFields(true));
  $('#zone-radius').addEventListener('input', () => pinFromFields(false));
  $('#zone-paste').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // Enter fills the numbers; it does not save the zone
    fillFromPaste();
  });
}

export async function show() {
  const list = await run(() => rpc('get_zones'), $('#sec-zones'));
  if (!list) return;
  zones = list;
  if (!ready) {
    ready = true; // the first time: the form starts as a new zone for everyone (or the whole team); later visits keep a half-filled form
    setWho(state.me.role === 'hr' ? 'hr' : 'team', state.me.id, 'all', []);
  }
  render();
  await ensureMap();
}

// Leaflet loads the first time this screen shows (never at start-up, never on the check-in screen). If it cannot, the numbers still work.
async function ensureMap() {
  if (map) return;
  $('#zone-map').hidden = false; // a hidden box has no size to draw a map in
  try {
    map = await zoneMap($('#zone-map'), pick);
    $('#zone-map-note').textContent = '';
    drawMap(true);
    pinFromFields(true);
  } catch {
    $('#zone-map').hidden = true;
    $('#zone-map-note').textContent = 'The map could not be loaded. You can still type the numbers.';
  }
}

const drawMap = (fitView = false) => map?.zones(zones.filter((z) => z.id !== editing), fitView);

// The pin and circle follow the number fields. A place that cannot exist (empty, out of range) has no pin; a radius the server would refuse has no circle.
function pinFromFields(view) {
  const num = (s) => (String(s).trim() === '' ? NaN : Number(s));
  const [lat, lng, r] = [num($('#zone-lat').value), num($('#zone-lng').value), num($('#zone-radius').value)];
  const place = Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  map?.place(place ? lat : null, lng, r >= RADIUS.min && r <= RADIUS.max ? r : null, view);
}

// A click on the map or a dropped pin: write the numbers, as "Use my current location" does.
function pick(lat, lng) {
  $('#zone-lat').value = lat.toFixed(6);
  $('#zone-lng').value = lng.toFixed(6);
  $('#zone-acc').textContent = '';
  pinFromFields(false);
  say('Latitude and longitude set from the map.');
}

function reset() {
  editing = null;
  setWho(state.me.role === 'hr' ? 'hr' : 'team', state.me.id, 'all', []);
  $('#zone-form').reset();
  $('#zone-radius').value = String(RADIUS.def);
  $('#zone-acc').textContent = '';
  $('#zone-paste').value = '';
  $('#zone-form-h').textContent = 'Add work zone';
  pinFromFields(false);
  drawMap();
}

function edit(z) {
  editing = z.id;
  $('#zone-form-h').textContent = `Edit ${z.name}`;
  setWho(z.kind ?? (z.scope === 'everyone' ? 'hr' : 'team'), z.created_by, z.scope === 'people' ? 'people' : 'all', z.people ?? []);
  $('#zone-name').value = z.name;
  $('#zone-lat').value = String(z.lat);
  $('#zone-lng').value = String(z.lng);
  $('#zone-radius').value = String(z.radius_m);
  $('#zone-active').checked = z.active;
  $('#zone-acc').textContent = '';
  $('#zone-paste').value = ''; // text left from another zone must not fill this one
  pinFromFields(true);
  drawMap();
  $('#zone-name').focus();
}

// Fill latitude and longitude from pasted Google Maps text. The text is only read, never opened or fetched.
function fillFromPaste() {
  const got = parseMapsText($('#zone-paste').value);
  if (got.problem) {
    fail(got.problem);
    return $('#zone-paste').focus(); // the text stays, so it can be corrected
  }
  $('#zone-lat').value = String(got.lat);
  $('#zone-lng').value = String(got.lng);
  $('#zone-paste').value = '';
  $('#zone-acc').textContent = '';
  pinFromFields(true);
  say('Latitude and longitude filled from the pasted Google Maps text.');
}

// Fill latitude and longitude from this device. A fix worse than 150 m is refused: the zone would sit in the wrong place.
async function useHere() {
  await run(async () => {
    const pos = await here();
    if (pos.error) return say(whereError(pos.error), 'info');
    if (!accuracyOk(pos.accuracy)) {
      $('#zone-acc').textContent = '';
      return say(`Your location is only accurate to about ${pos.accuracy} m, and a zone needs ${MAX_ACCURACY_M} m or better. Go outdoors, turn on precise location and try again.`, 'info');
    }
    $('#zone-lat').value = pos.lat.toFixed(6);
    $('#zone-lng').value = pos.lng.toFixed(6);
    $('#zone-acc').textContent = `Filled from your location, accurate to about ${pos.accuracy} m.`;
    pinFromFields(true);
    say('Latitude and longitude filled from your location.');
  }, $('#zone-form'));
}

// "Who is this zone for?": the two choices, the tick list and the search. kind 'hr' = any active person; 'team' = the team of owner.
function setWho(kind, owner, choice, ids) {
  who = { kind, owner };
  const people = eligible(state.profiles, who);
  chosen.clear();
  for (const id of ids) if (people.some((p) => p.id === id)) chosen.add(id); // a person no longer on the list cannot be kept
  $('#zone-for-all').checked = choice === 'all';
  $('#zone-for-people').checked = choice === 'people';
  $('#zone-for-all-t').textContent = kind === 'hr' ? 'Everyone' : owner === state.me.id ? 'My whole team' : 'Whole team';
  $('#zone-people-q').value = '';
  drawWho();
}

function drawWho() {
  $('#zone-people').hidden = !$('#zone-for-people').checked;
  drawPeople();
}

function drawPeople() {
  const people = eligible(state.profiles, who);
  const shown = people.filter((p) => matches(p, $('#zone-people-q').value));
  $('#zone-people-list').replaceChildren(
    ...shown.map((p) => {
      const box = el('input', { type: 'checkbox', value: p.id, checked: chosen.has(p.id) });
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(p.id);
        else chosen.delete(p.id);
        drawCount(people.length, shown.length);
      });
      return el('label', { class: 'check' }, box, el('span', {}, p.full_name, el('span', { class: 'muted' }, ` ${[p.emp_code, p.department].filter(Boolean).join(', ')}`)));
    }),
  );
  drawCount(people.length, shown.length);
}

const drawCount = (all, shown) => {
  $('#zone-people-count').textContent = `${chosen.size} chosen. ${all === 0 ? (who.kind === 'hr' ? 'No one to choose from.' : 'No one is on this team yet.') : shown === 0 ? 'No one matches.' : `${shown} shown.`}`;
};

const payload = (z) => ({ id: z.id, name: z.name, lat: z.lat, lng: z.lng, radius_m: z.radius_m, active: z.active });

async function submit(ev) {
  ev.preventDefault();
  const f = { name: $('#zone-name').value, lat: $('#zone-lat').value, lng: $('#zone-lng').value, radius: $('#zone-radius').value };
  const problem = zoneProblem(f);
  if (problem) return fail(problem);
  if ($('#zone-for-people').checked && !chosen.size) {
    fail('Choose at least one person, or pick the whole group.');
    return $('#zone-people-q').focus();
  }
  await run(async () => {
    // upsert_zone takes ONE argument named p (a jsonb object), so the payload is wrapped
    const p = { name: f.name.trim(), lat: Number(f.lat), lng: Number(f.lng), radius_m: Number(f.radius), active: $('#zone-active').checked };
    if (editing) p.id = editing;
    p.scope = $('#zone-for-people').checked ? 'people' : who.kind === 'hr' ? 'everyone' : 'team';
    if (p.scope === 'people') p.people = [...chosen];
    await rpc('upsert_zone', { p });
    zones = await rpc('get_zones');
    reset();
    render();
    say(`Saved zone ${p.name}.`);
  }, $('#zone-form'));
}

async function toggle(z) {
  await run(async () => {
    await rpc('upsert_zone', { p: { ...payload(z), active: !z.active } });
    zones = await rpc('get_zones');
    render();
    say(`${z.name} is now ${z.active ? 'inactive' : 'active'}.`);
    $(`tr[data-zone="${z.id}"] .toggle`)?.focus();
  }, $('#sec-zones'));
}

// ---- delete a zone: two steps, both by the person (Spec O5, O12). The server emails the code and checks it; nothing here can skip a step. ----
function askDelete(z) {
  deleting = z;
  $('#zone-del-h').textContent = `Delete zone ${z.name}?`;
  $('#zone-del-ask').textContent = "This can't be undone. We'll email a code to the address you signed in with. Type it here to confirm.";
  $('#zone-del-sent').textContent = '';
  $('#zone-del-code').value = '';
  $('#zone-del-more').hidden = true;
  $('#zone-del-send').hidden = false;
  $('#zone-del').hidden = false;
  $('#zone-del-h').focus();
}

function closeDelete(back) {
  const z = deleting;
  deleting = null;
  $('#zone-del').hidden = true;
  $('#zone-del-code').value = '';
  if (back && z) $(`tr[data-zone="${z.id}"] .del`)?.focus();
}

// zone_delete_start's rate_limited is the cap on codes (backend: 5 a person an hour, 10 an India day), not the one-minute limit; docs/CONTRACT.md carries the same words.
const CODE_CAP = "You've asked for too many codes. Each person can ask for 5 an hour and 10 a day. Try again later, or switch the zone off for now.";

async function sendCode() {
  const z = deleting;
  if (!z) return;
  await run(async () => {
    let got;
    try {
      got = await rpc('zone_delete_start', { p_id: z.id });
    } catch (e) {
      await ifGone(e);
      throw e?.code === 'rate_limited' ? CODE_CAP : e; // here the limit is the codes' own (fail() shows a string as it is)
    }
    $('#zone-del-sent').textContent = `We sent a 6-digit code to ${got.email_hint}. It works for 10 minutes.`; // the hint is the server's: first letter, dots, the domain
    $('#zone-del-send').hidden = true;
    $('#zone-del-more').hidden = false;
    $('#zone-del-code').value = '';
    $('#zone-del-code').focus();
  }, $('#zone-del'));
}

async function finishDelete(ev) {
  ev.preventDefault();
  const z = deleting;
  if (!z) return;
  const code = $('#zone-del-code').value.trim();
  if (!/^\d{6}$/.test(code)) {
    fail('Type the 6 digits from the email.');
    return $('#zone-del-code').focus(); // nothing was sent, so no try is used
  }
  await run(async () => {
    let got;
    try {
      got = await rpc('zone_delete_finish', { p_id: z.id, p_code: code });
    } catch (e) {
      if (e?.code === 'code_expired') backToStepOne();
      else await ifGone(e);
      throw e; // run() shows the message for this code
    }
    if (got?.error === 'code_wrong') { // a wrong code is returned, not raised, so the server keeps the try
      $('#zone-del-code').value = '';
      fail(`${errorText({ code: 'code_wrong' })} ${got.tries_left} ${got.tries_left === 1 ? 'try' : 'tries'} left.`);
      return $('#zone-del-code').focus();
    }
    if (got?.error || !got?.deleted_at) { // success is {id, deleted_at}; anything else is not a deletion
      backToStepOne();
      return fail({ code: got?.error });
    }
    zones = await rpc('get_zones');
    closeDelete(false);
    if (editing === z.id) reset();
    render();
    say(`Deleted zone ${z.name}.`);
    $('#h-zones').focus();
  }, $('#zone-del'));
}

// The zone is gone or no longer yours (invalid_input, forbidden): close the panel and show the list as it now is.
async function ifGone(e) {
  if (e?.code !== 'forbidden' && e?.code !== 'invalid_input') return;
  closeDelete(false);
  zones = await rpc('get_zones').catch(() => zones);
  render();
}

function backToStepOne() {
  $('#zone-del-more').hidden = true;
  $('#zone-del-send').hidden = false;
  $('#zone-del-code').value = '';
  $('#zone-del-send').focus();
}

function render() {
  drawMap();
  $('#zone-table tbody').replaceChildren(
    ...(zones.length ? [] : [emptyRow(6, 'No zones yet. Add the first one above.')]),
    ...zones.map((z) =>
      el(
        'tr',
        { 'data-zone': z.id, class: z.active ? '' : 'off' },
        el('th', { scope: 'row' }, z.name),
        el('td', { class: 'num' }, `${z.radius_m} m`),
        el('td', {}, whoText(z, state.byId)),
        el('td', {}, el('span', { class: 'pill', 'data-on': z.active ? '1' : '0' }, z.active ? 'Active' : 'Inactive')),
        el('td', {}, z.created_by_name ?? ''),
        el(
          'td',
          { class: 'acts' },
          z.can_edit
            ? [
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Edit ${z.name}`, onclick: () => edit(z) }, 'Edit'),
                el('button', { type: 'button', class: 'btn small toggle', 'aria-label': `${z.active ? 'Deactivate' : 'Activate'} ${z.name}`, onclick: () => toggle(z) }, z.active ? 'Deactivate' : 'Activate'),
                el('button', { type: 'button', class: 'btn small danger del', 'aria-label': `Delete ${z.name}`, onclick: () => askDelete(z) }, 'Delete'),
              ]
            : el('span', { class: 'muted' }, 'Read only'),
          mapsLink(z.lat, z.lng, z.name),
        ),
      ),
    ),
  );
}
