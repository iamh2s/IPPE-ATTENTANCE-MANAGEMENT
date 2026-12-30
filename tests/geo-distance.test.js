// Spec Q3: distanceM in js/geo.js is the server's private.dist_m (haversine, metres, R = 6371008.8) written again in JavaScript, so the
// words on the screen agree with the zone check at check-in. The first tests are the maths; the last one asks the real database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceM } from '../js/geo.js';
import { world, SKIP } from './db/harness.js';

const R = 6371008.8;
const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) <= tol * Math.max(1, want), `got ${got}, want ${want}`);

test('GD-01 known distances: the same point, one degree, a quarter and half of the great circle', () => {
  assert.equal(distanceM(12.9716, 77.5946, 12.9716, 77.5946), 0);
  near(distanceM(0, 0, 1, 0), (Math.PI / 180) * R);
  near(distanceM(0, 0, 0, 90), (Math.PI / 2) * R);
  near(distanceM(90, 0, -90, 0), Math.PI * R);
});

test('GD-02 it is symmetric, wraps across the antimeridian, and holds up on antipodes (no NaN from rounding)', () => {
  assert.equal(distanceM(12.9, 77.5, 13.1, 80.2), distanceM(13.1, 80.2, 12.9, 77.5));
  near(distanceM(0, 179.5, 0, -179.5), (Math.PI / 180) * R, 1e-9);
  assert.ok(Number.isFinite(distanceM(0, 0, 0, 180)));
  near(distanceM(0, 0, 0, 180), Math.PI * R);
  assert.ok(Number.isFinite(distanceM(45, 10, -45, -170)));
});

test('GD-03 a real pair: Bengaluru to Chennai is about 290 km', () => {
  const d = distanceM(12.9716, 77.5946, 13.0827, 80.2707);
  assert.ok(d > 285_000 && d < 295_000, String(d));
});

test('GD-04 it gives what the database gives, to a millimetre, for points near and far', { skip: SKIP }, async (t) => {
  const w = await world(t);
  const pairs = [
    [12.9716, 77.5946, 12.9716, 77.5946],
    [12.9716, 77.5946, 12.9729, 77.5951],
    [12.9716, 77.5946, 13.0827, 80.2707],
    [0, 179.5, 0, -179.5],
    [-33.8688, 151.2093, 51.5072, -0.1276],
    [89.9, 10, 89.9, -170],
    [0, 0, 0, 180],
  ];
  for (const [a, b, c, d] of pairs) {
    const sql = (await w.db.sql('select private.dist_m($1::float8, $2::float8, $3::float8, $4::float8) as d', [a, b, c, d]))[0].d;
    assert.ok(Math.abs(distanceM(a, b, c, d) - sql) < 0.001, `${[a, b, c, d]}: js ${distanceM(a, b, c, d)}, sql ${sql}`);
  }
});
