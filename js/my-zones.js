// "Show my zones" on the dashboard (Spec Q3): the zones this person's check-in uses, drawn on Spec O's free map, and where they are now.
// Nothing is fetched from OpenStreetMap until the button is pressed: the map code is imported then, not at start-up. The position is
// read on this device and drawn on this screen only: it is never saved and never sent to our server (my_zones takes no arguments).
// The line of words under the map is the answer for everyone, and the only one for keyboard and screen-reader users: shapes are no Tab stops.
import { rpc } from './api.js';
import { $, run } from './dom.js';
import { odWindowText } from './extra-rules.js';
import { here, whereError, accuracyText, accuracyOk, distanceM } from './geo.js';

const GUIDE = ' The map is a guide; check-in decides.';
const metres = (m) => (m < 1000 ? `${Math.max(1, Math.round(m))} m` : `${(m / 1000).toFixed(1)} km`);

/** The answer in words. zones: [{ name, lat, lng, radius_m }]; pos: { lat, lng, accuracy } or { error }; od: { from, to } when an OD is approved today (Spec R2), else null. */
export function zoneLine({ zones, pos, od }) {
  // On OD the window comes first; after it the zone rule applies again, so the usual answer follows.
  return od ? `${odWindowText(od)} ${zoneAnswer({ zones, pos })}` : zoneAnswer({ zones, pos });
}

function zoneAnswer({ zones, pos }) {
  if (!zones.length) return `No work zones are set for you yet.${GUIDE}`;
  if (!pos || pos.error) return `Your location is off, so only the zones are shown. ${whereError(pos?.error)}${GUIDE}`;
  const acc = accuracyText(pos.accuracy);
  if (!accuracyOk(pos.accuracy)) return `Your location is too rough for check-in${acc ? ` (${acc})` : ''}. Move somewhere with a clear view of the sky and press Check again.`; // check_in would say location_unclear, so no inside or outside
  const tail = acc ? ` (${acc})` : '';
  const far = zones.map((z) => ({ z, d: distanceM(pos.lat, pos.lng, z.lat, z.lng) })).map((x) => ({ ...x, edge: x.d - x.z.radius_m }));
  const inside = far.filter((x) => x.edge <= 0).sort((a, b) => a.d - b.d)[0]; // as check_in: the nearest centre of the zones that hold the person
  if (inside) return `You are inside ${inside.z.name}${tail}.${GUIDE}`;
  const near = far.sort((a, b) => a.edge - b.edge)[0]; // the distance is to the circle's edge
  return `You are about ${metres(near.edge)} outside ${near.z.name}${tail}.${GUIDE}`;
}

let map = null; // the map, once it has loaded; the words work without it
let zones = [];
let od = null;
let checking = false;

async function check() {
  if (checking) return;
  checking = true;
  $('#zm-line').textContent = 'Finding your location...';
  try {
    const pos = await here();
    $('#zm-line').textContent = zoneLine({ zones, pos, od });
    const acc = pos.error ? '' : accuracyText(pos.accuracy);
    map?.pins(pos.error ? [] : [{ key: 'me', lat: pos.lat, lng: pos.lng, label: acc ? `You are here (${acc})` : 'You are here', dot: true }], false);
    map?.fitAll();
  } finally {
    checking = false;
  }
}

async function open() {
  const res = await run(() => rpc('my_zones'), $('#zm-open'));
  if (!res) return;
  zones = Array.isArray(res.zones) ? res.zones : [];
  od = res.od?.from !== undefined ? res.od : null;
  $('#zm-open').hidden = true;
  $('#zm-again').hidden = false;
  $('#zm-again').focus(); // the pressed button is gone: keep focus on the page's next button
  $('#zm-map').hidden = false; // a hidden box has no size to draw a map in
  try {
    const { pinsMap } = await import('./map.js'); // the first and only place the map code is asked for
    map = await pinsMap($('#zm-map'));
    map.zones(zones.map((z) => ({ ...z, active: true })), true);
  } catch {
    map = null;
    $('#zm-map').hidden = true;
    $('#zm-note').textContent = 'The map could not be loaded. The words below still tell you where you are.';
  }
  await check();
}

export function init() {
  $('#zm-open')?.addEventListener('click', open);
  $('#zm-again')?.addEventListener('click', check);
}
