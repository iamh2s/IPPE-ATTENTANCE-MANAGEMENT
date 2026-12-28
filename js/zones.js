// Work zones (supervisor, HR): a circle on the map where check-in is allowed. HR sees all zones; a supervisor sees the "everyone" zones and their own.
// Only the server decides who may edit (can_edit) and what a zone applies to. Same list-and-form pattern as codes.js.
import { rpc, state } from './api.js';
import { $, el, emptyRow, run, say, fail, mapsLink } from './dom.js';
import { zoneMap } from './map.js';
import { RADIUS, MAX_ACCURACY_M, accuracyOk, zoneProblem, scopeLabel, here, whereError, parseMapsText } from './geo.js';

let zones = [];
let editing = null; // id of the zone in the form, or null for a new one
let map = null; // the map on this screen, once Leaflet has loaded; the number fields work without it

export function init() {
  $('#zone-form').addEventListener('submit', submit);
  $('#zone-clear').addEventListener('click', reset);
  $('#zone-here').addEventListener('click', useHere);
  $('#zone-paste-go').addEventListener('click', fillFromPaste);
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

const payload = (z) => ({ id: z.id, name: z.name, lat: z.lat, lng: z.lng, radius_m: z.radius_m, active: z.active });

async function submit(ev) {
  ev.preventDefault();
  const f = { name: $('#zone-name').value, lat: $('#zone-lat').value, lng: $('#zone-lng').value, radius: $('#zone-radius').value };
  const problem = zoneProblem(f);
  if (problem) return fail(problem);
  await run(async () => {
    // upsert_zone takes ONE argument named p (a jsonb object), so the payload is wrapped
    const p = { name: f.name.trim(), lat: Number(f.lat), lng: Number(f.lng), radius_m: Number(f.radius), active: $('#zone-active').checked };
    if (editing) p.id = editing;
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

function render() {
  drawMap();
  const role = state.me.role;
  $('#zone-table tbody').replaceChildren(
    ...(zones.length ? [] : [emptyRow(6, 'No zones yet. Add the first one above.')]),
    ...zones.map((z) =>
      el(
        'tr',
        { 'data-zone': z.id, class: z.active ? '' : 'off' },
        el('th', { scope: 'row' }, z.name),
        el('td', { class: 'num' }, `${z.radius_m} m`),
        el('td', {}, scopeLabel(z.scope, role)),
        el('td', {}, el('span', { class: 'pill', 'data-on': z.active ? '1' : '0' }, z.active ? 'Active' : 'Inactive')),
        el('td', {}, z.created_by_name ?? ''),
        el(
          'td',
          { class: 'acts' },
          z.can_edit
            ? [
                el('button', { type: 'button', class: 'btn small', 'aria-label': `Edit ${z.name}`, onclick: () => edit(z) }, 'Edit'),
                el('button', { type: 'button', class: 'btn small toggle', 'aria-label': `${z.active ? 'Deactivate' : 'Activate'} ${z.name}`, onclick: () => toggle(z) }, z.active ? 'Deactivate' : 'Activate'),
              ]
            : el('span', { class: 'muted' }, 'Read only'),
          mapsLink(z.lat, z.lng, z.name),
        ),
      ),
    ),
  );
}
