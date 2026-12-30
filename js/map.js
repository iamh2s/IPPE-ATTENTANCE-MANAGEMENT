// The map on the Zones and History screens (Spec O). Leaflet is added to the page the first time a map is made (map-loader.js).
// Zone and people's names are typed by people, so every label is a DOM node built with textContent, never an HTML string,
// and nothing here sets a style attribute: the look is in css/style.css. Typing the numbers always works; the map is an extra.
import { loadLeaflet } from './map-loader.js';
import { el } from './dom.js';

const INDIA = [20.5937, 78.9629];
const CLOSE = 16; // zoom for "the place itself"

function base(L, host) {
  const map = L.map(host, { center: INDIA, zoom: 5 });
  // The attribution is the one HTML string Leaflet takes, fixed here (an unquoted href keeps it a plain literal); no name or other data goes into it.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href=https://www.openstreetmap.org/copyright>OpenStreetMap</a> contributors', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
  return map;
}

// Shapes are drawn for the eye. The rows' buttons are the keyboard path, so a shape is no Tab stop (it has no name to read either).
const still = (layer) => layer.on('add', () => layer.getElement()?.setAttribute('tabindex', '-1'));

function drawZones(L, group, zones, named) {
  group.clearLayers();
  for (const z of zones) {
    const label = el('span', {}, z.name); // a text node, whatever the name holds
    still(L.circle([z.lat, z.lng], { radius: z.radius_m, className: z.active ? 'zone-ring' : 'zone-ring off' })).bindTooltip(label, named ? { permanent: true, direction: 'center' } : undefined).addTo(group); // named: always on, for a phone where nothing hovers
  }
}

const fit = (map, group) => group.getBounds().isValid() && map.fitBounds(group.getBounds(), { maxZoom: CLOSE, padding: [20, 20] });

/**
 * The zone form's map: every zone as a named circle, plus one draggable pin with a circle for the zone being set.
 * onPick(lat, lng) is called for a click and for a dropped pin; the screen writes the numbers and calls place() again.
 */
export async function zoneMap(host, onPick) {
  const L = await loadLeaflet();
  const map = base(L, host);
  const group = L.featureGroup().addTo(map);
  let pin;
  let ring;
  const drop = () => {
    pin?.remove();
    ring?.remove();
    pin = ring = undefined;
  };
  map.on('click', (e) => onPick(e.latlng.lat, e.latlng.lng));
  return {
    /** The grey overview. `fitView` opens the map on all of them. */
    zones(list, fitView) {
      drawZones(L, group, list);
      if (fitView && !pin) fit(map, group);
    },
    /** Put the pin and its circle at lat/lng; lat === null removes both; radius === null keeps the pin without a circle. */
    place(lat, lng, radius, view) {
      if (lat === null) return drop();
      if (pin) pin.setLatLng([lat, lng]);
      else {
        pin = L.marker([lat, lng], { draggable: true, keyboard: false, title: 'Zone centre' }).addTo(map); // no tab stop: the number fields are the keyboard path
        pin.on('drag', (e) => ring?.setLatLng(e.latlng ?? pin.getLatLng()));
        pin.on('dragend', () => onPick(pin.getLatLng().lat, pin.getLatLng().lng));
      }
      if (radius === null) {
        ring?.remove();
        ring = undefined;
      } else if (ring) {
        ring.setLatLng([lat, lng]);
        ring.setRadius(radius);
      } else ring = still(L.circle([lat, lng], { radius, className: 'zone-edit' })).addTo(map);
      if (view) map.setView([lat, lng], Math.max(map.getZoom(), CLOSE));
    },
    resize: () => map.invalidateSize(),
  };
}

/** History's map: a pin for each check-in with a saved position ({ key, lat, lng, label }), and the zones for context. */
export async function pinsMap(host) {
  const L = await loadLeaflet();
  const map = base(L, host);
  const zonesGroup = L.featureGroup().addTo(map);
  const pinsGroup = L.featureGroup().addTo(map);
  const byKey = new Map();
  map.createPane('me'); // "you are here" draws above the zone names (z-index in the css)
  return {
    zones: (list, named) => drawZones(L, zonesGroup, list, named),
    pins(list, fitToPins = true) {
      pinsGroup.clearLayers();
      byKey.clear();
      for (const p of list) {
        const hover = el('span', {}, p.label); // two nodes: one node cannot sit in two overlays
        const popup = el('span', {}, p.label);
        const mark = p.dot ? still(L.circleMarker([p.lat, p.lng], { radius: 9, className: 'me-dot', pane: 'me' })) : L.marker([p.lat, p.lng], { keyboard: false, title: p.label }); // a dot: "you are here"
        byKey.set(p.key, mark.bindTooltip(hover).bindPopup(popup).addTo(pinsGroup)); // the rows' buttons are the keyboard path
      }
      if (fitToPins) fit(map, pinsGroup);
    },
    /** Open the view on the zones and the pins together (the check-in screen's map). */
    fitAll() {
      const all = L.featureGroup([...zonesGroup.getLayers(), ...pinsGroup.getLayers()]);
      if (all.getBounds().isValid()) map.fitBounds(all.getBounds(), { maxZoom: CLOSE, padding: [20, 20], animate: false }); // one fit per read: a second one while a zoom runs is dropped
    },
    /** Move to one pin and open its label; false if that check-in has no pin. */
    show(key) {
      const m = byKey.get(key);
      if (!m) return false;
      map.setView(m.getLatLng(), Math.max(map.getZoom(), CLOSE));
      m.openPopup();
      return true;
    },
    resize: () => map.invalidateSize(),
  };
}
