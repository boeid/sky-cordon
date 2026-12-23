/**
 * Conversions between geodetic coordinates on the WGS84 ellipsoid and
 * Earth-centred, Earth-fixed (ECEF) Cartesian coordinates.
 *
 * ECEF axes: +X through (lat 0, lon 0), +Y through (lat 0, lon 90 E), +Z through the north pole.
 * This is the same frame as Cesium's "fixed" frame (Cartesian3 world coordinates).
 */

import { toDegrees, toRadians } from './angles';
import type { Vec3 } from './vec3';
import { WGS84_A, WGS84_B, WGS84_E2, WGS84_EP2, WGS84_F } from './wgs84';

/** A position relative to the WGS84 ellipsoid. Angles are in RADIANS. */
export interface Geodetic {
  /** Longitude in radians, positive east. */
  lonRad: number;
  /** Geodetic latitude in radians, positive north. */
  latRad: number;
  /** Height above the ellipsoid in metres. */
  height: number;
}

/** The same position with angles in degrees, for the UI / file boundary. */
export interface GeodeticDegrees {
  lonDeg: number;
  latDeg: number;
  height: number;
}

export function geodeticFromDegrees(lonDeg: number, latDeg: number, height = 0): Geodetic {
  return { lonRad: toRadians(lonDeg), latRad: toRadians(latDeg), height };
}

export function geodeticToDegrees(g: Readonly<Geodetic>): GeodeticDegrees {
  return { lonDeg: toDegrees(g.lonRad), latDeg: toDegrees(g.latRad), height: g.height };
}

/** Geodetic (radians, metres) to ECEF (metres). Exact closed form. */
export function geodeticToEcef(g: Readonly<Geodetic>): Vec3 {
  const sinLat = Math.sin(g.latRad);
  const cosLat = Math.cos(g.latRad);
  // Prime-vertical radius of curvature.
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const r = (n + g.height) * cosLat;
  return {
    x: r * Math.cos(g.lonRad),
    y: r * Math.sin(g.lonRad),
    z: (n * (1 - WGS84_E2) + g.height) * sinLat,
  };
}

/** Convenience: degrees and metres straight to ECEF. */
export function ecefFromDegrees(lonDeg: number, latDeg: number, height = 0): Vec3 {
  return geodeticToEcef(geodeticFromDegrees(lonDeg, latDeg, height));
}

const MAX_ITERATIONS = 10;
const LATITUDE_TOLERANCE = 1e-15;

/**
 * ECEF (metres) to geodetic (radians, metres).
 *
 * Bowring's method, iterated on the parametric latitude until the geodetic
 * latitude stops changing. It converges in 2 to 3 iterations for anything from
 * the ocean floor to beyond geostationary altitude, with a round-trip position
 * error of a few nanometres (see tests/geo.ecef.test.ts).
 *
 * Longitude is in (-pi, pi]. On the polar axis longitude is undefined and 0 is
 * returned. Not intended for points within about 50 km of the Earth's centre,
 * where geodetic latitude is not unique.
 */
export function ecefToGeodetic(p: Readonly<Vec3>): Geodetic {
  const { x, y, z } = p;
  const rho = Math.hypot(x, y); // distance from the rotation axis
  const lonRad = rho === 0 ? 0 : Math.atan2(y, x);

  if (rho === 0 && z === 0) {
    return { lonRad: 0, latRad: 0, height: -WGS84_A };
  }

  // Parametric (reduced) latitude of the point's projection, as if it were on the ellipsoid.
  let beta = Math.atan2(WGS84_A * z, WGS84_B * rho);
  let latRad = 0;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const sinBeta = Math.sin(beta);
    const cosBeta = Math.cos(beta);
    const next = Math.atan2(
      z + WGS84_EP2 * WGS84_B * sinBeta * sinBeta * sinBeta,
      rho - WGS84_E2 * WGS84_A * cosBeta * cosBeta * cosBeta,
    );
    const change = Math.abs(next - latRad);
    latRad = next;
    if (i > 0 && change <= LATITUDE_TOLERANCE) {
      break;
    }
    beta = Math.atan2((1 - WGS84_F) * Math.sin(latRad), Math.cos(latRad));
  }

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  // Well conditioned at every latitude (no division by cos or sin of the latitude).
  const height = rho * cosLat + z * sinLat - WGS84_A * Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return { lonRad, latRad, height };
}
