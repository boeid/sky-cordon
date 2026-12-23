import { Cartesian3, Cartographic, Ellipsoid } from 'cesium';
import { describe, expect, it } from 'vitest';

import {
  ecefFromDegrees,
  ecefToGeodetic,
  geodeticFromDegrees,
  geodeticToDegrees,
  geodeticToEcef,
  WGS84_A,
  WGS84_B,
  WGS84_E2,
  WGS84_F,
  type Geodetic,
  type Vec3,
} from '../src/geo';
import { between, seededRandom } from './helpers/random';

const HALF_PI = Math.PI / 2;

/** Heights from the deepest ocean trench to beyond the Moon, metres. */
const HEIGHTS = [-11_000, -430, 0, 1, 8848, 30_000, 120_000, 400_000, 2_000_000, 20_200_000, 35_786_000, 384_000_000];

/** Latitudes that tend to break conversions: poles, equator and their close neighbours. */
const SPECIAL_LATITUDES = [HALF_PI, -HALF_PI, 0, 1e-9, -1e-9, HALF_PI - 1e-9, -HALF_PI + 1e-9, HALF_PI - 1e-5, 1.2, -1.5];

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function samplePoints(count: number, seed: number, maxAbsLat = HALF_PI): Geodetic[] {
  const random = seededRandom(seed);
  const points: Geodetic[] = [];
  for (const height of HEIGHTS) {
    for (const latRad of SPECIAL_LATITUDES) {
      if (Math.abs(latRad) <= maxAbsLat) {
        points.push({ lonRad: between(random, -Math.PI, Math.PI), latRad, height });
      }
    }
    for (let i = 0; i < count; i++) {
      points.push({
        lonRad: between(random, -Math.PI, Math.PI),
        latRad: between(random, -maxAbsLat, maxAbsLat),
        height,
      });
    }
  }
  return points;
}

describe('WGS84 constants', () => {
  it('match the defining parameters', () => {
    expect(WGS84_A).toBe(6378137);
    expect(1 / WGS84_F).toBeCloseTo(298.257223563, 9);
    expect(WGS84_B).toBeCloseTo(6356752.314245, 6);
    expect(WGS84_E2).toBeCloseTo(0.00669437999014, 14);
  });

  it("match Cesium's WGS84 ellipsoid", () => {
    const { radii } = Ellipsoid.WGS84;
    expect(radii.x).toBe(WGS84_A);
    expect(radii.y).toBe(WGS84_A);
    expect(Math.abs(radii.z - WGS84_B)).toBeLessThan(1e-8);
  });
});

describe('geodeticToEcef', () => {
  it('places the cardinal points on the axes', () => {
    expect(geodeticToEcef({ lonRad: 0, latRad: 0, height: 0 })).toEqual({ x: WGS84_A, y: 0, z: 0 });

    const east = geodeticToEcef({ lonRad: HALF_PI, latRad: 0, height: 0 });
    expect(Math.abs(east.x)).toBeLessThan(1e-9);
    expect(east.y).toBeCloseTo(WGS84_A, 9);
    expect(east.z).toBe(0);

    const north = geodeticToEcef({ lonRad: 0, latRad: HALF_PI, height: 100 });
    expect(Math.hypot(north.x, north.y)).toBeLessThan(1e-9);
    expect(north.z).toBeCloseTo(WGS84_B + 100, 8);
  });

  it("agrees with Cesium's Cartesian3.fromRadians to better than a micrometre", () => {
    let worst = 0;
    for (const g of samplePoints(400, 1)) {
      const ours = geodeticToEcef(g);
      const cesium = Cartesian3.fromRadians(g.lonRad, g.latRad, g.height);
      // Scale the tolerance with the size of the numbers: 384 000 km cannot be held to the same absolute error as 6 400 km.
      const relative = distance(ours, cesium) / Math.hypot(ours.x, ours.y, ours.z);
      worst = Math.max(worst, relative);
    }
    // Measured 5e-16 (rounding noise). 4e-15 relative is about 25 nm at the Earth's surface.
    expect(worst).toBeLessThan(4e-15);
  });

  it('has a degrees convenience wrapper', () => {
    const viaDegrees = ecefFromDegrees(7.6586, 45.9763, 4478);
    const cesium = Cartesian3.fromDegrees(7.6586, 45.9763, 4478);
    expect(distance(viaDegrees, cesium)).toBeLessThan(1e-8);
    const back = geodeticToDegrees(geodeticFromDegrees(7.6586, 45.9763, 4478));
    expect(back.lonDeg).toBeCloseTo(7.6586, 12);
    expect(back.latDeg).toBeCloseTo(45.9763, 12);
    expect(back.height).toBe(4478);
  });
});

describe('ecefToGeodetic', () => {
  it('round-trips to far better than 1 mm, from ocean trenches to lunar distance', () => {
    let worstNearEarth = 0;
    let worstOverall = 0;
    for (const g of samplePoints(2000, 2)) {
      const p = geodeticToEcef(g);
      const back = ecefToGeodetic(p);
      const error = distance(p, geodeticToEcef(back));
      worstOverall = Math.max(worstOverall, error);
      if (g.height <= 2_000_000) {
        worstNearEarth = Math.max(worstNearEarth, error);
      }
      // Heights survive the round trip too (same bound; height is one component of the position).
      expect(Math.abs(back.height - g.height)).toBeLessThan(1e-6 + 1e-15 * Math.abs(g.height) * 4);
    }
    // Requirement: better than 1 mm. Measured: about 4 nm up to 2 000 km altitude, 0.2 micrometres at the Moon.
    expect(worstNearEarth).toBeLessThan(1e-7);
    expect(worstOverall).toBeLessThan(1e-6);
  });

  it('recovers longitude and latitude themselves, not just the position', () => {
    for (const g of samplePoints(500, 3, HALF_PI - 1e-3)) {
      const back = ecefToGeodetic(geodeticToEcef(g));
      expect(Math.abs(back.latRad - g.latRad)).toBeLessThan(1e-13);
      // Longitude is ill-defined at the poles; samples stay 0.06 degrees away from them.
      expect(Math.abs(Math.atan2(Math.sin(back.lonRad - g.lonRad), Math.cos(back.lonRad - g.lonRad)))).toBeLessThan(1e-12);
    }
  });

  it("agrees with Cesium's Cartographic.fromCartesian away from the poles", () => {
    // Cesium takes asin() of the normal's z component, which loses precision close to the
    // poles (centimetres of error within a fraction of a degree of them). Our round trip
    // above covers the poles; here the oracle is used where it is accurate.
    let worst = 0;
    for (const g of samplePoints(1000, 4, (88 * Math.PI) / 180)) {
      if (g.height > 2_000_000) {
        continue;
      }
      const p = geodeticToEcef(g);
      const ours = ecefToGeodetic(p);
      const cesium = Cartographic.fromCartesian(new Cartesian3(p.x, p.y, p.z));
      expect(cesium).toBeDefined();
      const cesiumPosition = geodeticToEcef({ lonRad: cesium.longitude, latRad: cesium.latitude, height: cesium.height });
      worst = Math.max(worst, distance(geodeticToEcef(ours), cesiumPosition));
    }
    // Measured: a few micrometres (Cesium's own iteration tolerance), so 0.1 mm is a safe bound below the 1 mm target.
    expect(worst).toBeLessThan(1e-4);
  });

  it('handles the poles, the axis and the centre without NaN', () => {
    const northPole = ecefToGeodetic({ x: 0, y: 0, z: WGS84_B + 1000 });
    expect(northPole.latRad).toBeCloseTo(HALF_PI, 12);
    expect(northPole.lonRad).toBe(0);
    expect(northPole.height).toBeCloseTo(1000, 8);

    const southPole = ecefToGeodetic({ x: 0, y: 0, z: -WGS84_B });
    expect(southPole.latRad).toBeCloseTo(-HALF_PI, 12);
    expect(southPole.height).toBeCloseTo(0, 8);

    const equator = ecefToGeodetic({ x: -WGS84_A - 250, y: 0, z: 0 });
    expect(equator.latRad).toBe(0);
    expect(Math.abs(equator.lonRad)).toBeCloseTo(Math.PI, 12);
    expect(equator.height).toBeCloseTo(250, 8);

    const centre = ecefToGeodetic({ x: 0, y: 0, z: 0 });
    expect(Number.isFinite(centre.latRad) && Number.isFinite(centre.lonRad) && Number.isFinite(centre.height)).toBe(true);
  });

  it('accepts a Cesium Cartesian3 directly', () => {
    const g = ecefToGeodetic(Cartesian3.fromDegrees(86.925, 27.9881, 8848));
    const degrees = geodeticToDegrees(g);
    expect(degrees.lonDeg).toBeCloseTo(86.925, 10);
    expect(degrees.latDeg).toBeCloseTo(27.9881, 10);
    expect(degrees.height).toBeCloseTo(8848, 6);
  });
});
