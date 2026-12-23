import { Cartographic, Ellipsoid, EllipsoidGeodesic } from 'cesium';
import { describe, expect, it } from 'vitest';

import {
  destinationPoint,
  EARTH_MEAN_RADIUS,
  greatCircleAngle,
  greatCircleDistance,
  initialBearing,
  toRadians,
  wrapPi,
  wrapTwoPi,
  type LonLat,
} from '../src/geo';
import { between, seededRandom } from './helpers/random';

const HALF_PI = Math.PI / 2;

function degrees(lonDeg: number, latDeg: number): LonLat {
  return { lonRad: toRadians(lonDeg), latRad: toRadians(latDeg) };
}

function randomPoint(random: () => number): LonLat {
  // Uniform on the sphere, kept away from the poles where bearings are undefined.
  return { lonRad: between(random, -Math.PI, Math.PI), latRad: Math.asin(between(random, -0.99, 0.99)) };
}

/** A sphere of the mean Earth radius, so that Cesium's geodesic solver computes great circles. */
const SPHERE = new Ellipsoid(EARTH_MEAN_RADIUS, EARTH_MEAN_RADIUS, EARTH_MEAN_RADIUS);

function cesiumGeodesic(a: LonLat, b: LonLat, ellipsoid: Ellipsoid): EllipsoidGeodesic {
  return new EllipsoidGeodesic(new Cartographic(a.lonRad, a.latRad, 0), new Cartographic(b.lonRad, b.latRad, 0), ellipsoid);
}

describe('angle wrapping', () => {
  it('wraps to [0, 2 pi) and [-pi, pi)', () => {
    expect(wrapTwoPi(-HALF_PI)).toBeCloseTo(1.5 * Math.PI, 15);
    expect(wrapTwoPi(5 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapTwoPi(-1e-20)).toBe(0);
    expect(wrapTwoPi(2 * Math.PI)).toBe(0);
    expect(wrapPi(Math.PI)).toBe(-Math.PI);
    expect(wrapPi(-Math.PI)).toBe(-Math.PI);
    expect(wrapPi(1.5 * Math.PI)).toBeCloseTo(-HALF_PI, 15);
    expect(wrapPi(0.25)).toBe(0.25); // in range: returned exactly
    expect(wrapTwoPi(0.25)).toBe(0.25);
    for (const angle of [-100, -7, -1e-9, 0, 1e-9, 3, 6.5, 1000]) {
      expect(wrapTwoPi(angle)).toBeGreaterThanOrEqual(0);
      expect(wrapTwoPi(angle)).toBeLessThan(2 * Math.PI);
      expect(wrapPi(angle)).toBeGreaterThanOrEqual(-Math.PI);
      expect(wrapPi(angle)).toBeLessThan(Math.PI);
    }
  });
});

describe('greatCircleDistance', () => {
  it('gives textbook values', () => {
    expect(greatCircleDistance(degrees(0, 0), degrees(0, 0))).toBe(0);
    expect(greatCircleDistance(degrees(0, 0), degrees(90, 0))).toBeCloseTo((Math.PI / 2) * EARTH_MEAN_RADIUS, 6);
    expect(greatCircleDistance(degrees(0, 90), degrees(0, -90))).toBeCloseTo(Math.PI * EARTH_MEAN_RADIUS, 6);
    expect(greatCircleAngle(degrees(10, 20), degrees(-170, -20))).toBeCloseTo(Math.PI, 12); // antipodes
    // One degree of latitude on the mean sphere is about 111.195 km.
    expect(greatCircleDistance(degrees(5, 50), degrees(5, 51))).toBeCloseTo(111_195.08, 1);
    // Works with any radius.
    expect(greatCircleDistance(degrees(0, 0), degrees(180, 0), 1)).toBeCloseTo(Math.PI, 12);
  });

  it('is symmetric and resolves very small separations', () => {
    const a = degrees(8.5417, 47.3769);
    const b = { lonRad: a.lonRad + 1e-9, latRad: a.latRad };
    expect(greatCircleDistance(a, b)).toBeCloseTo(greatCircleDistance(b, a), 12);
    // 1e-9 rad of longitude at this latitude is about 4.3 mm; acos-based formulas return 0 here.
    expect(greatCircleDistance(a, b)).toBeCloseTo(1e-9 * Math.cos(a.latRad) * EARTH_MEAN_RADIUS, 9);
  });

  it("matches Cesium's geodesic solver on a sphere", () => {
    const random = seededRandom(21);
    let worst = 0;
    let compared = 0;
    for (let i = 0; i < 2000; i++) {
      const a = randomPoint(random);
      const b = randomPoint(random);
      const angle = greatCircleAngle(a, b);
      if (angle < 1e-6 || angle > Math.PI - 0.05) {
        continue; // the iterative solver does not converge for (nearly) antipodal points
      }
      const oracle = cesiumGeodesic(a, b, SPHERE);
      worst = Math.max(worst, Math.abs(greatCircleDistance(a, b) - oracle.surfaceDistance));
      compared++;
    }
    expect(compared).toBeGreaterThan(1900);
    // Measured: micrometres over up to 20 000 km.
    expect(worst).toBeLessThan(1e-3);
  });

  it('stays within 0.6 % of the true WGS84 geodesic distance', () => {
    const random = seededRandom(22);
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const a = randomPoint(random);
      const b = randomPoint(random);
      const angle = greatCircleAngle(a, b);
      if (angle < 1e-3 || angle > Math.PI - 0.05) {
        continue;
      }
      const ellipsoidal = cesiumGeodesic(a, b, Ellipsoid.WGS84).surfaceDistance;
      worst = Math.max(worst, Math.abs(greatCircleDistance(a, b) - ellipsoidal) / ellipsoidal);
    }
    expect(worst).toBeLessThan(0.006);
  });
});

describe('initialBearing', () => {
  it('gives the cardinal directions', () => {
    expect(initialBearing(degrees(10, 10), degrees(10, 20))).toBeCloseTo(0, 12); // north
    expect(initialBearing(degrees(10, 0), degrees(20, 0))).toBeCloseTo(HALF_PI, 12); // east along the equator
    expect(initialBearing(degrees(10, 10), degrees(10, -20))).toBeCloseTo(Math.PI, 12); // south
    expect(initialBearing(degrees(10, 0), degrees(0, 0))).toBeCloseTo(1.5 * Math.PI, 12); // west
    expect(initialBearing(degrees(10, 10), degrees(10, 10))).toBe(0); // coincident: defined as 0
  });

  it('heads north of east on a west-to-east flight in the northern hemisphere', () => {
    // London to New York starts out roughly west-north-west (about 288 degrees).
    const bearing = initialBearing(degrees(-0.1278, 51.5074), degrees(-74.006, 40.7128));
    expect(bearing).toBeGreaterThan(toRadians(285));
    expect(bearing).toBeLessThan(toRadians(291));
  });

  it("matches Cesium's start heading on a sphere", () => {
    const random = seededRandom(23);
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const a = randomPoint(random);
      const b = randomPoint(random);
      const angle = greatCircleAngle(a, b);
      if (angle < 1e-4 || angle > Math.PI - 0.05) {
        continue;
      }
      const oracle = cesiumGeodesic(a, b, SPHERE);
      worst = Math.max(worst, Math.abs(wrapPi(initialBearing(a, b) - oracle.startHeading)));
    }
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('destinationPoint', () => {
  it('moves along meridians and the equator as expected', () => {
    const quarter = (Math.PI / 2) * EARTH_MEAN_RADIUS;
    const north = destinationPoint(degrees(30, 0), 0, quarter);
    expect(north.latRad).toBeCloseTo(HALF_PI, 12);
    const east = destinationPoint(degrees(30, 0), HALF_PI, quarter);
    expect(east.latRad).toBeCloseTo(0, 12);
    expect(east.lonRad).toBeCloseTo(toRadians(120), 12);
    // Crossing the antimeridian wraps the longitude.
    const wrapped = destinationPoint(degrees(170, 0), HALF_PI, toRadians(20) * EARTH_MEAN_RADIUS);
    expect(wrapped.lonRad).toBeCloseTo(toRadians(-170), 12);
    // Zero distance returns the start.
    const same = destinationPoint(degrees(12, 34), 1.234, 0);
    expect(same.lonRad).toBeCloseTo(toRadians(12), 14);
    expect(same.latRad).toBeCloseTo(toRadians(34), 14);
  });

  it('inverts distance and bearing', () => {
    const random = seededRandom(24);
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const a = randomPoint(random);
      const b = randomPoint(random);
      const angle = greatCircleAngle(a, b);
      if (angle < 1e-6 || angle > Math.PI - 1e-3) {
        continue; // the bearing is undefined for coincident or antipodal points
      }
      const reached = destinationPoint(a, initialBearing(a, b), greatCircleDistance(a, b));
      worst = Math.max(worst, greatCircleDistance(reached, b));
    }
    // Arrives within a micrometre of the target after up to 20 000 km.
    expect(worst).toBeLessThan(1e-6);
  });

  it("matches Cesium's interpolation along a spherical geodesic", () => {
    const random = seededRandom(25);
    let worst = 0;
    for (let i = 0; i < 500; i++) {
      const a = randomPoint(random);
      const b = randomPoint(random);
      const angle = greatCircleAngle(a, b);
      if (angle < 1e-3 || angle > Math.PI - 0.05) {
        continue;
      }
      const oracle = cesiumGeodesic(a, b, SPHERE);
      const part = between(random, 0.1, 0.9) * oracle.surfaceDistance;
      const expected = oracle.interpolateUsingSurfaceDistance(part);
      const reached = destinationPoint(a, initialBearing(a, b), part);
      worst = Math.max(worst, greatCircleDistance(reached, { lonRad: expected.longitude, latRad: expected.latitude }));
    }
    expect(worst).toBeLessThan(1e-3);
  });
});
