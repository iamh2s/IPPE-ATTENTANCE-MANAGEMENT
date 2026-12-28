// Spec O1: Leaflet 1.9.4 is vendored, file for file, from the npm tarball
// https://registry.npmjs.org/leaflet/-/leaflet-1.9.4.tgz (sha512-nxS1ynzJOmOlHp+iL3FyWqK89GtNL8U8rvlMOsQdTTssxZwCXh8N2NB3GDQOL+YR3XnWyZAxwQixURb+FA74PA==, checked when it was fetched).
// Only the library, its CSS, its icons and its licence are kept. A changed byte, an added file or a missing one fails here.
// The repo converts text files to LF (.gitattributes), and the tarball's LICENSE and leaflet.css have CRLF, so text files are hashed with line ends as LF; the icons are hashed as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { LEAFLET_DIR } from '../js/map-loader.js';

const DIR = new URL('../vendor/leaflet-1.9.4/', import.meta.url);
const PINS = {
  'LICENSE': 'sha256-u8lZqu90iLOJQufwXP0SRDUfi85UJhlR6hfdfPYPiUs=',
  'images/layers-2x.png': 'sha256-Bm2sqFDY/77wB68AsG6sABVyje4nnFHzy2xxbffELt8=',
  'images/layers.png': 'sha256-Hbvp0CjikvNvy6j4s6KNXokydU/CIVuaxp5M3s9RB8Y=',
  'images/marker-icon-2x.png': 'sha256-ABecTB7oMNOhCEEq4NKU9Vd2z+sIXGASmjmqb8SuJSg=',
  'images/marker-icon.png': 'sha256-V0w6XMqF9BFAhbaEFZbWLwDXyJLHsD8oy/owHesdxDc=',
  'images/marker-shadow.png': 'sha256-Jk9cZAM58ELdcpBiz8BMF/jqDymIK1OOOEjtjxDttNo=',
  'leaflet.css': 'sha256-M3v8pcq9A7OYFbJwD+vis7ft9VkhxZzUn4jssyghIwM=',
  'leaflet.js': 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',
};
const bytes = (f) => {
  const b = readFileSync(new URL(f, DIR));
  return f.endsWith('.png') ? b : Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
};
const walk = (url, prefix = '') => readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, url), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));

test('VL-01 exactly these files are vendored, and each is byte for byte what was pinned', () => {
  const files = walk(DIR).sort();
  assert.deepEqual(files, Object.keys(PINS).sort());
  for (const f of files) assert.equal(`sha256-${createHash('sha256').update(bytes(f)).digest('base64')}`, PINS[f], f);
});

test('VL-02 it is Leaflet 1.9.4, and the loader points at that folder', () => {
  assert.match(readFileSync(new URL('leaflet.js', DIR), 'utf8').slice(0, 200), /Leaflet 1\.9\.4/);
  assert.equal(LEAFLET_DIR, './vendor/leaflet-1.9.4/');
});

test('VL-03 the stylesheet reaches only its own icons (no remote url), so the CSP needs no new host for it', () => {
  const urls = [...readFileSync(new URL('leaflet.css', DIR), 'utf8').matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(urls)].sort(), ['#default#VML', 'images/layers-2x.png', 'images/layers.png', 'images/marker-icon.png']);
});
