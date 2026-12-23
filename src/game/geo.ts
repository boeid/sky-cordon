import type { GeoPos, LonLat, Vec3 } from './types';

export const EARTH_RADIUS_M = 6_371_000;

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length(a: Vec3): number {
  return Math.sqrt(dot(a, a));
}

export function distance(a: Vec3, b: Vec3): number {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
}

/** Unit vector, or `[0,0,0]` for a zero vector. */
export function normalize(a: Vec3): Vec3 {
  const n = length(a);
  return n > 0 ? scale(a, 1 / n) : [0, 0, 0];
}

/** Some unit vector at right angles to the unit vector `a`. */
export function perpendicular(a: Vec3): Vec3 {
  return normalize(cross(a, Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
}

/** Longitude wrapped into [-180, 180]. */
export function normaliseLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function toVec(lon: number, lat: number, h: number): Vec3 {
  const r = EARTH_RADIUS_M + h;
  const c = Math.cos(lat * RAD);
  return [r * c * Math.cos(lon * RAD), r * c * Math.sin(lon * RAD), r * Math.sin(lat * RAD)];
}

export function fromVec(v: Vec3): GeoPos {
  const r = length(v);
  return {
    lon: Math.atan2(v[1], v[0]) * DEG,
    // Not asin(z / r), which loses centimetres to decimetres close to the poles.
    lat: Math.atan2(v[2], Math.sqrt(v[0] * v[0] + v[1] * v[1])) * DEG,
    h: r - EARTH_RADIUS_M,
  };
}

/** Haversine distance along the surface, in metres. */
export function groundDistance(a: LonLat, b: LonLat): number {
  const sLat = Math.sin(((b.lat - a.lat) * RAD) / 2);
  const sLon = Math.sin(((b.lon - a.lon) * RAD) / 2);
  const q = sLat * sLat + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * sLon * sLon;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(q)));
}

/** Initial bearing from `a` to `b`, degrees clockwise from north in [0, 360). */
export function bearing(a: LonLat, b: LonLat): number {
  const dLon = (b.lon - a.lon) * RAD;
  const lat1 = a.lat * RAD;
  const lat2 = b.lat * RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * DEG + 360) % 360;
}

/** Works from the exact poles too, where a bearing is counted from the meridian `a.lon`. */
export function destination(a: LonLat, bearingDeg: number, distM: number): LonLat {
  const d = distM / EARTH_RADIUS_M;
  const north = Math.cos(bearingDeg * RAD) * Math.sin(d);
  const east = Math.sin(bearingDeg * RAD) * Math.sin(d);
  const up = Math.cos(d);
  const sinLon = Math.sin(a.lon * RAD);
  const cosLon = Math.cos(a.lon * RAD);
  const sinLat = Math.sin(a.lat * RAD);
  const cosLat = Math.cos(a.lat * RAD);
  const outward = up * cosLat - north * sinLat; // away from the Earth's axis, on the meridian of `a`
  const { lon, lat } = fromVec([
    outward * cosLon - east * sinLon,
    outward * sinLon + east * cosLon,
    up * sinLat + north * cosLat,
  ]);
  return { lon, lat };
}

/** A great-circle leg prepared for fast repeated interpolation. */
export interface GreatArc {
  readonly start: Vec3;
  readonly tangent: Vec3;
  readonly angle: number;
}

export function greatArc(a: LonLat, b: LonLat): GreatArc {
  const start = normalize(toVec(a.lon, a.lat, 0));
  const end = normalize(toVec(b.lon, b.lat, 0));
  const c = dot(start, end);
  const angle = Math.atan2(length(cross(start, end)), c);
  const side = sub(end, scale(start, c));
  // Identical or opposite points have no unique direction; any one will do.
  const tangent = length(side) > 1e-12 ? normalize(side) : perpendicular(start);
  return { start, tangent, angle };
}

/** Unit vector a fraction `t` along the leg. */
export function arcUnit(arc: GreatArc, t: number): Vec3 {
  const th = arc.angle * t;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const { start: a, tangent: e } = arc;
  return [a[0] * c + e[0] * s, a[1] * c + e[1] * s, a[2] * c + e[2] * s];
}

/** Point a fraction `t` of the way from `a` to `b` along the great circle. */
export function slerpGround(a: LonLat, b: LonLat, t: number): LonLat {
  const { lon, lat } = fromVec(arcUnit(greatArc(a, b), t));
  return { lon, lat };
}

export interface Attitude {
  headingDeg: number;
  pitchDeg: number;
  speed: number;
}

/** Heading, pitch and speed of the velocity `v` as seen at `pos`. */
export function attitude(pos: LonLat, v: Vec3): Attitude {
  const sinLon = Math.sin(pos.lon * RAD);
  const cosLon = Math.cos(pos.lon * RAD);
  const sinLat = Math.sin(pos.lat * RAD);
  const cosLat = Math.cos(pos.lat * RAD);
  const east = -sinLon * v[0] + cosLon * v[1];
  const north = -sinLat * cosLon * v[0] - sinLat * sinLon * v[1] + cosLat * v[2];
  const up = cosLat * cosLon * v[0] + cosLat * sinLon * v[1] + sinLat * v[2];
  const speed = length(v);
  return {
    headingDeg: (Math.atan2(east, north) * DEG + 360) % 360,
    pitchDeg: speed > 0 ? Math.asin(clamp(up / speed, -1, 1)) * DEG : 0,
    speed,
  };
}
