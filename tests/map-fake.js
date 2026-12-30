// A small stand-in for Leaflet's `L`, enough for js/map.js: it records what the page asks the map to do. Not a test file.
const points = (ll) => (Array.isArray(ll) ? { lat: ll[0], lng: ll[1] } : ll);

class Layer {
  constructor(kind, ll, opts = {}) { this.kind = kind; this.ll = ll ? points(ll) : null; this.opts = opts; this.h = {}; this.tip = null; this.popup = null; this.opened = false; this.removed = false; }
  on(t, f) { (this.h[t] ??= []).push(f); return this; }
  fire(t, e = {}) { (this.h[t] ?? []).forEach((f) => f({ target: this, ...e })); }
  addTo(parent) { this.parent = parent; parent.layers.push(this); if (this.kind !== 'tile') { this.el = { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } }; this.fire('add'); } return this; }
  getElement() { return this.el ?? null; }
  remove() { this.removed = true; if (this.parent) this.parent.layers = this.parent.layers.filter((l) => l !== this); return this; }
  getLatLng() { return this.ll; }
  setLatLng(ll) { this.ll = points(ll); this.fire('move'); return this; }
  setRadius(r) { this.opts = { ...this.opts, radius: r }; return this; }
  bindTooltip(content, opts) { this.tip = { content, opts }; return this; }
  bindPopup(content, opts) { this.popup = { content, opts }; return this; }
  openPopup() { this.opened = true; return this; }
  getBounds() { return { isValid: () => true, of: this.ll }; }
}

class Group {
  constructor(layers = []) { this.layers = [...layers]; }
  getLayers() { return this.layers; }
  addTo(map) { this.parent = map; map.groups.push(this); return this; }
  clearLayers() { this.layers.forEach((l) => (l.removed = true)); this.layers = []; return this; }
  getBounds() { return { isValid: () => this.layers.length > 0, count: this.layers.length }; }
}

class FakeMap {
  constructor(host, opts) { this.host = host; this.opts = opts; this.layers = []; this.groups = []; this.h = {}; this.calls = []; this.zoom = opts.zoom ?? 5; this.view = null; this.removed = false; this.contains = true; }
  on(t, f) { (this.h[t] ??= []).push(f); return this; }
  click(lat, lng) { (this.h.click ?? []).forEach((f) => f({ latlng: { lat, lng } })); }
  setView(ll, zoom) { this.view = { ll: points(ll), zoom }; this.zoom = zoom ?? this.zoom; this.calls.push(['setView', points(ll), zoom]); return this; }
  getZoom() { return this.zoom; }
  getBounds() { return { contains: () => this.contains }; }
  fitBounds(b, o) { this.calls.push(['fitBounds', b, o]); return this; }
  createPane(name) { (this.panes ??= []).push(name); return {}; }
  invalidateSize() { this.calls.push(['invalidateSize']); return this; }
  remove() { this.removed = true; }
  all() { return [...this.layers, ...this.groups.flatMap((g) => g.layers)]; }
}

export function makeL() {
  const L = {
    maps: [],
    map(host, opts = {}) { const m = new FakeMap(host, opts); L.maps.push(m); return m; },
    tileLayer(url, opts) { return Object.assign(new Layer('tile', null, opts), { url }); },
    marker: (ll, opts) => new Layer('marker', ll, opts),
    circle: (ll, opts) => new Layer('circle', ll, opts),
    circleMarker: (ll, opts) => new Layer('dot', ll, opts),
    featureGroup: (layers) => new Group(layers),
    layerGroup: () => new Group(),
  };
  return L;
}
