/**
 * Local east-north-up (ENU) frames on the WGS84 ellipsoid.
 * "Up" is the ellipsoid normal (geodetic vertical), not the geocentric radial direction.
 */

import { geodeticToEcef, type Geodetic } from './ecef';
import type { Vec3 } from './vec3';

/** Unit vectors of a local ENU frame, expressed in ECEF. */
export interface EnuBasis {
  east: Vec3;
  north: Vec3;
  up: Vec3;
}

/** An ENU frame anchored at an ECEF origin. */
export interface EnuFrame extends EnuBasis {
  /** ECEF position of the frame origin, metres. */
  origin: Vec3;
}

/**
 * The east-north-up basis at a geodetic longitude and latitude (radians).
 * The basis does not depend on height. At the poles east is taken along the
 * given longitude's +90 degree meridian, which matches Cesium's convention for lon = 0.
 */
export function enuBasis(lonRad: number, latRad: number): EnuBasis {
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  return {
    east: { x: -sinLon, y: cosLon, z: 0 },
    north: { x: -sinLat * cosLon, y: -sinLat * sinLon, z: cosLat },
    up: { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat },
  };
}

/** The ENU frame whose origin is the given geodetic position. */
export function enuFrameAt(origin: Readonly<Geodetic>): EnuFrame {
  return { origin: geodeticToEcef(origin), ...enuBasis(origin.lonRad, origin.latRad) };
}

/** Rotates an ECEF direction (velocity, line of sight, ...) into ENU components (x = east, y = north, z = up). */
export function rotateEcefToEnu(basis: Readonly<EnuBasis>, v: Readonly<Vec3>): Vec3 {
  const { east, north, up } = basis;
  return {
    x: east.x * v.x + east.y * v.y + east.z * v.z,
    y: north.x * v.x + north.y * v.y + north.z * v.z,
    z: up.x * v.x + up.y * v.y + up.z * v.z,
  };
}

/** Rotates ENU components (x = east, y = north, z = up) into an ECEF direction. */
export function rotateEnuToEcef(basis: Readonly<EnuBasis>, enu: Readonly<Vec3>): Vec3 {
  const { east, north, up } = basis;
  return {
    x: east.x * enu.x + north.x * enu.y + up.x * enu.z,
    y: east.y * enu.x + north.y * enu.y + up.y * enu.z,
    z: east.z * enu.x + north.z * enu.y + up.z * enu.z,
  };
}

/** ECEF position to local ENU coordinates (metres) in the given frame. */
export function ecefToEnu(frame: Readonly<EnuFrame>, p: Readonly<Vec3>): Vec3 {
  const { origin } = frame;
  return rotateEcefToEnu(frame, { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z });
}

/** Local ENU coordinates (metres) in the given frame to an ECEF position. */
export function enuToEcef(frame: Readonly<EnuFrame>, enu: Readonly<Vec3>): Vec3 {
  const v = rotateEnuToEcef(frame, enu);
  const { origin } = frame;
  return { x: v.x + origin.x, y: v.y + origin.y, z: v.z + origin.z };
}
