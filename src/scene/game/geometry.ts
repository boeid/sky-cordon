/** Small pure geometry used by the scene. No Cesium import. */
import { destination, fromVec, groundDistance, toVec } from '../../game';
import type { LonLat } from '../../game';

const RAD = Math.PI / 180;

/** Flying objects are drawn at least this far above the drawn ground. */
export const GROUND_MARGIN_M = 15;

/** The height to draw at, so that nothing sinks into the rendered terrain. */
export function drawHeight(h: number, ground: number | undefined, marginM = GROUND_MARGIN_M): number {
  return ground === undefined ? h : Math.max(h, ground + marginM);
}

/** Unit vector, Earth-fixed, of the direction of travel at a place. */
export function travelDirection(
  lon: number,
  lat: number,
  headingDeg: number,
  pitchDeg: number,
  out: { x: number; y: number; z: number },
): void {
  const sLon = Math.sin(lon * RAD);
  const cLon = Math.cos(lon * RAD);
  const sLat = Math.sin(lat * RAD);
  const cLat = Math.cos(lat * RAD);
  const flat = Math.cos(pitchDeg * RAD);
  const east = flat * Math.sin(headingDeg * RAD);
  const north = flat * Math.cos(headingDeg * RAD);
  const up = Math.sin(pitchDeg * RAD);
  out.x = -sLon * east - sLat * cLon * north + cLat * cLon * up;
  out.y = cLon * east - sLat * sLon * north + cLat * sLon * up;
  out.z = cLat * north + sLat * up;
}

/** A circle on the ground as `segments` points (not closed). */
export function circlePoints(center: LonLat, radiusM: number, segments = 96): LonLat[] {
  return Array.from({ length: segments }, (_, i) => destination(center, (360 * i) / segments, radiusM));
}

/**
 * A fan on the ground: the centre, then the arc from one edge to the other (not
 * closed: closing it draws the second straight edge). `segments` is for a full circle.
 */
export function fanPoints(
  center: LonLat,
  radiusM: number,
  facingDeg: number,
  sectorDeg: number,
  segments = 96,
): LonLat[] {
  const steps = Math.max(2, Math.ceil((segments * sectorDeg) / 360));
  const from = facingDeg - sectorDeg / 2;
  const arc = Array.from({ length: steps + 1 }, (_, i) => destination(center, from + (sectorDeg * i) / steps, radiusM));
  return [center, ...arc];
}

/** Drops points that sit on the one before (or, at the end, on the first when `closed`). */
export function distinctPoints(points: readonly LonLat[], closed = false, minM = 1): LonLat[] {
  const out: LonLat[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || groundDistance(last, p) >= minM) out.push(p);
  }
  if (closed) {
    while (out.length > 1 && groundDistance(out[0] as LonLat, out[out.length - 1] as LonLat) < minM) out.pop();
  }
  return out;
}

/** A circle holding all the points: the middle of their directions and the farthest distance from it. */
export function enclosingCircle(points: readonly LonLat[]): { center: LonLat; radiusM: number } | null {
  const first = points[0];
  if (!first) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    const v = toVec(p.lon, p.lat, 0);
    x += v[0];
    y += v[1];
    z += v[2];
  }
  const mean = Math.hypot(x, y, z) > 1 ? fromVec([x, y, z]) : first;
  const center = { lon: mean.lon, lat: mean.lat };
  let radiusM = 0;
  for (const p of points) radiusM = Math.max(radiusM, groundDistance(center, p));
  return { center, radiusM };
}

/**
 * Camera distance from which a circle on the ground fits in the view.
 * `pitch` is the downward look in radians, `fovX` and `fovY` the full view angles.
 */
export function fitRange(radiusM: number, fovX: number, fovY: number, pitch: number, margin = 1.3): number {
  const radius = Math.max(radiusM, 3000);
  const across = radius / Math.tan(fovX / 2);
  // Seen at a slant the circle is flattened from top to bottom.
  const upDown = (radius * Math.abs(Math.sin(pitch))) / Math.tan(fovY / 2);
  return Math.min(Math.max(across, upDown) * margin, 20_000_000);
}

const WGS84_A = 6_378_137;
const WGS84_B = 6_356_752.314245;

interface Xyz {
  x: number;
  y: number;
  z: number;
}

/**
 * False when the Earth itself is between the camera and the point (Earth-fixed
 * metres). Terrain is ignored: icons are never hidden by mountains, only by the
 * far side of the globe.
 */
export function aboveHorizon(camera: Xyz, point: Xyz): boolean {
  const cx = camera.x / WGS84_A;
  const cy = camera.y / WGS84_A;
  const cz = camera.z / WGS84_B;
  const tx = point.x / WGS84_A - cx;
  const ty = point.y / WGS84_A - cy;
  const tz = point.z / WGS84_B - cz;
  const horizon = cx * cx + cy * cy + cz * cz - 1;
  const towards = -(tx * cx + ty * cy + tz * cz);
  if (horizon < 0) return towards <= 0;
  return !(towards > horizon && (towards * towards) / (tx * tx + ty * ty + tz * tz) > horizon);
}

export interface ViewBasis {
  position: Xyz;
  direction: Xyz;
  right: Xyz;
  up: Xyz;
}

/**
 * The rotation (radians, anticlockwise, 0 = up the screen) that makes an arrow at
 * `point` show a travel towards `velocity`, perspective included. Null when the
 * travel is along the line of sight, or the point is behind the camera.
 */
export function screenRotation(view: ViewBasis, point: Xyz, velocity: Xyz): number | null {
  const { position, direction: f, right: r, up: u } = view;
  const x = point.x - position.x;
  const y = point.y - position.y;
  const z = point.z - position.z;
  const depth = x * f.x + y * f.y + z * f.z;
  if (!(depth > 0)) return null;
  const forward = velocity.x * f.x + velocity.y * f.y + velocity.z * f.z;
  const sx =
    velocity.x * r.x + velocity.y * r.y + velocity.z * r.z - ((x * r.x + y * r.y + z * r.z) / depth) * forward;
  const sy =
    velocity.x * u.x + velocity.y * u.y + velocity.z * u.z - ((x * u.x + y * u.y + z * u.z) / depth) * forward;
  const speedSq = velocity.x ** 2 + velocity.y ** 2 + velocity.z ** 2;
  return sx * sx + sy * sy > 1e-4 * speedSq ? Math.atan2(-sx, sy) : null;
}

/**
 * How far below a unit's middle its name starts, CSS px. A fan unit's facing wedge
 * circles the icon; when it points down the screen, the name moves below it.
 * `rotation` is the wedge's, as `screenRotation` gives it.
 */
export function labelDrop(iconPx: number, rotation: number | null): number {
  const down = rotation !== null && Math.abs(Math.atan2(Math.sin(rotation), Math.cos(rotation))) > 2.1;
  return down ? WEDGE_REACH_PX : iconPx / 2;
}

const WEDGE_REACH_PX = 28;

/** Compass heading and elevation, degrees, from one place and height to another. */
export function headingPitchTo(
  from: LonLat & { h: number },
  to: LonLat & { h: number },
): { headingDeg: number; pitchDeg: number } {
  const a = toVec(from.lon, from.lat, from.h);
  const b = toVec(to.lon, to.lat, to.h);
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const sLon = Math.sin(from.lon * RAD);
  const cLon = Math.cos(from.lon * RAD);
  const sLat = Math.sin(from.lat * RAD);
  const cLat = Math.cos(from.lat * RAD);
  const east = -sLon * d[0] + cLon * d[1];
  const north = -sLat * cLon * d[0] - sLat * sLon * d[1] + cLat * d[2];
  const up = cLat * cLon * d[0] + cLat * sLon * d[1] + sLat * d[2];
  return {
    headingDeg: (Math.atan2(east, north) / RAD + 360) % 360,
    pitchDeg: Math.atan2(up, Math.hypot(east, north)) / RAD,
  };
}

/** Moves an angle in degrees a share of the way to another, the short way round. */
export function approachAngle(from: number, to: number, share: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return from + delta * Math.min(1, Math.max(0, share));
}
