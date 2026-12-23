/** The fan a sensor sees in: a width in degrees around the bearing the unit faces. */
import type { DefenceSpec, LonLat, ScenarioDefence, Vec3 } from './types';

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
/** A bearing this far past an edge, from rounding, still counts as on it. */
const EDGE_TOLERANCE_DEG = 1e-9;
/** A target within this ground distance of straight overhead has no bearing to speak of. */
const OVERHEAD_M = 1;

export interface Sector {
  /** Bearing of the middle of the fan, [0, 360). */
  facingDeg: number;
  /** Width of the fan, under 360. */
  sectorDeg: number;
}

/** The angle in [0, 360); 0 for a value that is not finite. */
export function normalDegrees(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const turned = ((deg % 360) + 360) % 360;
  // Adding 360 to a tiny negative angle gives 360 itself.
  return turned === 360 ? 0 : turned;
}

/** The fan of a defence of this kind, or null when the sensor sees all round. */
export function sectorOf(
  spec: Pick<DefenceSpec, 'sectorDeg'>,
  defence: Pick<ScenarioDefence, 'facingDeg'>,
): Sector | null {
  if (!(spec.sectorDeg < 360)) return null;
  return { facingDeg: normalDegrees(defence.facingDeg ?? 0), sectorDeg: spec.sectorDeg };
}

/** True when the bearing is within half the width of the facing; the edges are inside. */
export function bearingInSector(bearingDeg: number, facingDeg: number, sectorDeg: number): boolean {
  if (sectorDeg >= 360) return true;
  const off = normalDegrees(bearingDeg - facingDeg + 180) - 180;
  return Math.abs(off) <= sectorDeg / 2 + EDGE_TOLERANCE_DEG;
}

/** A fan fixed to a place, ready to test points in Earth-centred coordinates. */
export interface Fan extends Sector {
  readonly east: Vec3;
  readonly north: Vec3;
}

export function makeFan(at: LonLat, sector: Sector | null): Fan | null {
  if (!sector) return null;
  // East and north at the place. At a pole they are counted from its meridian, as
  // `bearing` and `destination` do.
  const east: Vec3 = [-Math.sin(at.lon * RAD), Math.cos(at.lon * RAD), 0];
  const sinLat = Math.sin(at.lat * RAD);
  const north: Vec3 = [-sinLat * Math.cos(at.lon * RAD), -sinLat * Math.sin(at.lon * RAD), Math.cos(at.lat * RAD)];
  return { ...sector, east, north };
}

/** Whether the point lies within the fan, seen from above. A point straight overhead does. */
export function inFan(fan: Fan, point: Vec3): boolean {
  // Both directions are level at the fan's place, so the place itself drops out.
  const east = fan.east[0] * point[0] + fan.east[1] * point[1];
  const north = fan.north[0] * point[0] + fan.north[1] * point[1] + fan.north[2] * point[2];
  if (east * east + north * north < OVERHEAD_M * OVERHEAD_M) return true;
  return bearingInSector(Math.atan2(east, north) * DEG, fan.facingDeg, fan.sectorDeg);
}
