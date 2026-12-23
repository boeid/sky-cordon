/**
 * Great-circle (spherical Earth) navigation helpers: distance, initial bearing
 * and destination point.
 *
 * These treat the Earth as a sphere of the given radius (default: WGS84 mean
 * radius). Against true WGS84 geodesics the distance error is at most about
 * 0.5 %, and bearings can differ by a few tenths of a degree, which is fine for
 * range rings, HUD read-outs and coarse planning. Physics should work in ECEF.
 */

import { wrapPi, wrapTwoPi } from './angles';
import { EARTH_MEAN_RADIUS } from './wgs84';

/** A longitude / latitude pair in RADIANS. A `Geodetic` can be passed where this is expected. */
export interface LonLat {
  lonRad: number;
  latRad: number;
}

/** Central angle between two points, radians in [0, pi]. Accurate for tiny and near-antipodal separations. */
export function greatCircleAngle(a: Readonly<LonLat>, b: Readonly<LonLat>): number {
  const sinLatA = Math.sin(a.latRad);
  const cosLatA = Math.cos(a.latRad);
  const sinLatB = Math.sin(b.latRad);
  const cosLatB = Math.cos(b.latRad);
  const deltaLon = b.lonRad - a.lonRad;
  const sinDeltaLon = Math.sin(deltaLon);
  const cosDeltaLon = Math.cos(deltaLon);
  const y = Math.hypot(cosLatB * sinDeltaLon, cosLatA * sinLatB - sinLatA * cosLatB * cosDeltaLon);
  const x = sinLatA * sinLatB + cosLatA * cosLatB * cosDeltaLon;
  return Math.atan2(y, x);
}

/** Great-circle distance along the surface of a sphere, metres. */
export function greatCircleDistance(a: Readonly<LonLat>, b: Readonly<LonLat>, radius = EARTH_MEAN_RADIUS): number {
  return radius * greatCircleAngle(a, b);
}

/**
 * Initial bearing (forward azimuth) of the great circle from `a` to `b`:
 * radians clockwise from true north, in [0, 2*pi).
 * Undefined when the points coincide or are antipodal; 0 is returned for coincident points.
 */
export function initialBearing(a: Readonly<LonLat>, b: Readonly<LonLat>): number {
  const deltaLon = b.lonRad - a.lonRad;
  const cosLatB = Math.cos(b.latRad);
  const y = Math.sin(deltaLon) * cosLatB;
  const x = Math.cos(a.latRad) * Math.sin(b.latRad) - Math.sin(a.latRad) * cosLatB * Math.cos(deltaLon);
  return wrapTwoPi(Math.atan2(y, x));
}

/**
 * The point reached by travelling `distance` metres from `start` along the
 * great circle with the given initial bearing (radians clockwise from north).
 * The returned longitude is wrapped to [-pi, pi).
 */
export function destinationPoint(
  start: Readonly<LonLat>,
  bearingRad: number,
  distance: number,
  radius = EARTH_MEAN_RADIUS,
): LonLat {
  const angle = distance / radius;
  const sinAngle = Math.sin(angle);
  const cosAngle = Math.cos(angle);
  const sinLat = Math.sin(start.latRad);
  const cosLat = Math.cos(start.latRad);
  const sinBearing = Math.sin(bearingRad);
  const cosBearing = Math.cos(bearingRad);

  // Destination unit vector, in the frame whose axes are: the start meridian's
  // outward direction in the equatorial plane, east of it, and the polar axis.
  const outward = cosLat * cosAngle - sinLat * sinAngle * cosBearing;
  const eastward = sinAngle * sinBearing;
  const poleward = sinLat * cosAngle + cosLat * sinAngle * cosBearing;

  // atan2 forms (rather than asin) keep full precision near the poles.
  return {
    lonRad: wrapPi(start.lonRad + Math.atan2(eastward, outward)),
    latRad: Math.atan2(poleward, Math.hypot(outward, eastward)),
  };
}
