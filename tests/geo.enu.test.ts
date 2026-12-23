import { Cartesian3, Cartesian4, Matrix4, Transforms } from 'cesium';
import { describe, expect, it } from 'vitest';

import {
  ecefToEnu,
  enuBasis,
  enuFrameAt,
  enuToEcef,
  geodeticToEcef,
  rotateEcefToEnu,
  rotateEnuToEcef,
  Vec3Math,
  type Geodetic,
  type Vec3,
} from '../src/geo';
import { between, seededRandom } from './helpers/random';

const HALF_PI = Math.PI / 2;

/** Column 0, 1, 2 of Cesium's east-north-up matrix: the east, north and up axes in ECEF. */
function matrixColumn(matrix: Matrix4, index: 0 | 1 | 2): Vec3 {
  return Matrix4.getColumn(matrix, index, new Cartesian4());
}

function expectVectorsClose(actual: Vec3, expected: Vec3, tolerance: number): void {
  expect(Vec3Math.distance(actual, expected)).toBeLessThan(tolerance);
}

function randomGeodetic(random: () => number): Geodetic {
  return {
    lonRad: between(random, -Math.PI, Math.PI),
    latRad: between(random, -HALF_PI + 1e-3, HALF_PI - 1e-3),
    height: between(random, -400, 30_000),
  };
}

describe('enuBasis', () => {
  it('is orthonormal and right-handed (east x north = up)', () => {
    const random = seededRandom(11);
    for (let i = 0; i < 500; i++) {
      const g = randomGeodetic(random);
      const { east, north, up } = enuBasis(g.lonRad, g.latRad);
      for (const axis of [east, north, up]) {
        expect(Math.abs(Vec3Math.magnitude(axis) - 1)).toBeLessThan(1e-15);
      }
      expect(Math.abs(Vec3Math.dot(east, north))).toBeLessThan(1e-15);
      expect(Math.abs(Vec3Math.dot(east, up))).toBeLessThan(1e-15);
      expect(Math.abs(Vec3Math.dot(north, up))).toBeLessThan(1e-15);
      expectVectorsClose(Vec3Math.cross(east, north), up, 1e-15);
    }
  });

  it('has the expected axes at lon 0, lat 0', () => {
    const { east, north, up } = enuBasis(0, 0);
    expectVectorsClose(east, { x: 0, y: 1, z: 0 }, 1e-15);
    expectVectorsClose(north, { x: 0, y: 0, z: 1 }, 1e-15);
    expectVectorsClose(up, { x: 1, y: 0, z: 0 }, 1e-15);
  });

  it('points "up" along the ellipsoid normal, which is not the geocentric direction', () => {
    const g: Geodetic = { lonRad: 0.3, latRad: 0.8, height: 0 };
    const { up } = enuBasis(g.lonRad, g.latRad);
    const p = geodeticToEcef(g);
    const above = geodeticToEcef({ ...g, height: 1000 });
    expectVectorsClose(Vec3Math.scale(Vec3Math.subtract(above, p), 1 / 1000), up, 1e-9);
    // At 45.8 degrees latitude the normal and the radial direction differ by about 0.19 degrees.
    const radial = Vec3Math.normalize(p);
    expect(Math.acos(Vec3Math.dot(radial, up))).toBeGreaterThan(0.003);
  });

  it('does not depend on height, unlike the frame Cesium builds from an elevated origin', () => {
    const g: Geodetic = { lonRad: 0.3, latRad: 0.8, height: 400_000 };
    const { up } = enuBasis(g.lonRad, g.latRad);
    const p = geodeticToEcef(g);
    // True geodetic vertical: the direction in which height increases.
    const higher = geodeticToEcef({ ...g, height: g.height + 1000 });
    expectVectorsClose(Vec3Math.scale(Vec3Math.subtract(higher, p), 1 / 1000), up, 1e-9);
    // Cesium's frame at this 400 km high origin is tilted by about 2e-4 rad (documented here, not relied upon).
    const matrix = Transforms.eastNorthUpToFixedFrame(new Cartesian3(p.x, p.y, p.z));
    const tilt = Vec3Math.distance(up, matrixColumn(matrix, 2));
    expect(tilt).toBeGreaterThan(1e-4);
    expect(tilt).toBeLessThan(1e-3);
  });

  it("matches the columns of Cesium's Transforms.eastNorthUpToFixedFrame on the ellipsoid surface", () => {
    // The oracle is only exact at height 0: Cesium derives "up" from the normal of a scaled
    // ellipsoid through the origin, which above the surface tilts away from the true geodetic
    // vertical (measured at 45 degrees latitude: 5e-6 rad at 10 km, 2e-4 rad at 400 km).
    const random = seededRandom(12);
    for (let i = 0; i < 500; i++) {
      const g = { ...randomGeodetic(random), height: 0 };
      const origin = geodeticToEcef(g);
      const matrix = Transforms.eastNorthUpToFixedFrame(new Cartesian3(origin.x, origin.y, origin.z));
      const { east, north, up } = enuBasis(g.lonRad, g.latRad);
      expectVectorsClose(east, matrixColumn(matrix, 0), 1e-12);
      expectVectorsClose(north, matrixColumn(matrix, 1), 1e-12);
      expectVectorsClose(up, matrixColumn(matrix, 2), 1e-12);
    }
  });

  it("matches Cesium's convention at the poles for longitude 0", () => {
    for (const latRad of [HALF_PI, -HALF_PI]) {
      const origin = geodeticToEcef({ lonRad: 0, latRad, height: 0 });
      const matrix = Transforms.eastNorthUpToFixedFrame(new Cartesian3(origin.x, origin.y, origin.z));
      const { east, north, up } = enuBasis(0, latRad);
      expectVectorsClose(east, matrixColumn(matrix, 0), 1e-12);
      expectVectorsClose(north, matrixColumn(matrix, 1), 1e-12);
      expectVectorsClose(up, matrixColumn(matrix, 2), 1e-12);
    }
  });
});

describe('ENU frames', () => {
  it('map the origin to zero and a point overhead to +up', () => {
    const site: Geodetic = { lonRad: 0.2, latRad: 0.9, height: 120 };
    const frame = enuFrameAt(site);
    expectVectorsClose(ecefToEnu(frame, frame.origin), { x: 0, y: 0, z: 0 }, 1e-12);
    const overhead = geodeticToEcef({ ...site, height: site.height + 5000 });
    expectVectorsClose(ecefToEnu(frame, overhead), { x: 0, y: 0, z: 5000 }, 1e-8);
  });

  it('put a point slightly further north on the +north axis', () => {
    const site: Geodetic = { lonRad: -1.1, latRad: 0.5, height: 0 };
    const frame = enuFrameAt(site);
    const north = ecefToEnu(frame, geodeticToEcef({ ...site, latRad: site.latRad + 1e-5 }));
    expect(Math.abs(north.x)).toBeLessThan(1e-6);
    expect(north.y).toBeGreaterThan(60); // about 63.6 m for 1e-5 rad of latitude
    expect(north.y).toBeLessThan(65);
    const east = ecefToEnu(frame, geodeticToEcef({ ...site, lonRad: site.lonRad + 1e-5 }));
    expect(east.x).toBeGreaterThan(50); // about 56 m at latitude 0.5 rad
    expect(Math.abs(east.y)).toBeLessThan(1e-3);
  });

  it('round-trip positions and directions', () => {
    const random = seededRandom(13);
    for (let i = 0; i < 500; i++) {
      const frame = enuFrameAt(randomGeodetic(random));
      const local: Vec3 = {
        x: between(random, -200_000, 200_000),
        y: between(random, -200_000, 200_000),
        z: between(random, -5_000, 100_000),
      };
      expectVectorsClose(ecefToEnu(frame, enuToEcef(frame, local)), local, 1e-8);
      expectVectorsClose(rotateEcefToEnu(frame, rotateEnuToEcef(frame, local)), local, 1e-9);
      // Rotation keeps lengths.
      expect(Math.abs(Vec3Math.magnitude(rotateEnuToEcef(frame, local)) - Vec3Math.magnitude(local))).toBeLessThan(1e-9);
    }
  });

  it("agree with Cesium's fixed-frame matrix for whole positions (frame origin on the surface)", () => {
    const random = seededRandom(14);
    for (let i = 0; i < 300; i++) {
      const frame = enuFrameAt({ ...randomGeodetic(random), height: 0 });
      const origin = new Cartesian3(frame.origin.x, frame.origin.y, frame.origin.z);
      const toFixed = Transforms.eastNorthUpToFixedFrame(origin);
      const toLocal = Matrix4.inverseTransformation(toFixed, new Matrix4());
      const local: Vec3 = {
        x: between(random, -100_000, 100_000),
        y: between(random, -100_000, 100_000),
        z: between(random, 0, 50_000),
      };
      const cesiumFixed = Matrix4.multiplyByPoint(toFixed, new Cartesian3(local.x, local.y, local.z), new Cartesian3());
      const fixed = enuToEcef(frame, local);
      expectVectorsClose(fixed, cesiumFixed, 1e-6);
      const cesiumLocal = Matrix4.multiplyByPoint(toLocal, cesiumFixed, new Cartesian3());
      expectVectorsClose(ecefToEnu(frame, fixed), cesiumLocal, 1e-6);
    }
  });
});
