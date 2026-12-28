// Leaflet 1.9.4 (BSD-2-Clause, kept in vendor/) is added to the page once, only when a screen needs a map (Zones, History).
// The page's script-src and style-src already allow 'self', so no policy change is needed for it.
export const LEAFLET_DIR = './vendor/leaflet-1.9.4/';

let pending;

/** Resolves with Leaflet's `L`. Rejects with map_unavailable if the files cannot be loaded; the next call tries again. */
export function loadLeaflet() {
  pending ??= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = `${LEAFLET_DIR}leaflet.css`;
    const js = document.createElement('script');
    js.src = `${LEAFLET_DIR}leaflet.js`;
    const fail = () => {
      css.remove();
      js.remove();
      pending = undefined;
      reject(new Error('map_unavailable'));
    };
    js.onload = () => (globalThis.L ? resolve(globalThis.L) : fail());
    js.onerror = fail;
    document.head.append(css, js);
  });
  return pending;
}
