import { EARTH_RADIUS_M, clamp, destination, distance, toVec } from './geo';
import { LOS_MAX_SAMPLES, LOS_MIN_SAMPLES, LOS_SAMPLE_SPACING_M, MAX_TERRAIN_M, SENSOR_MAST_M } from './rules';
import { normalDegrees } from './sector';
import type { Sector } from './sector';
import { surfaceAt } from './terrain';
import type { HeightField } from './terrain';
import type { LonLat, Vec3 } from './types';

const DEG = 180 / Math.PI;
const COVERAGE_STEPS = 60;

/** True when no sample of the straight segment is under the terrain or the sea. */
export function hasLineOfSight(from: Vec3, to: Vec3, terrain: HeightField): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const len2 = dx * dx + dy * dy + dz * dz;
  const k = clamp(Math.ceil(Math.sqrt(len2) / LOS_SAMPLE_SPACING_M), LOS_MIN_SAMPLES, LOS_MAX_SAMPLES);

  // The sample nearest the Earth's centre settles the sea-level and high-altitude cases at once.
  const nearest = len2 > 0 ? -(from[0] * dx + from[1] * dy + from[2] * dz) / len2 : 0;
  const u0 = clamp(Math.round(nearest * (k + 1)), 1, k) / (k + 1);
  const x0 = from[0] + dx * u0;
  const y0 = from[1] + dy * u0;
  const z0 = from[2] + dz * u0;
  const lowest = Math.sqrt(x0 * x0 + y0 * y0 + z0 * z0) - EARTH_RADIUS_M;
  if (lowest < 0) return false;
  if (lowest >= MAX_TERRAIN_M) return true;

  for (let i = 1; i <= k; i++) {
    const u = i / (k + 1);
    const x = from[0] + dx * u;
    const y = from[1] + dy * u;
    const z = from[2] + dz * u;
    const r = Math.sqrt(x * x + y * y + z * z);
    const h = r - EARTH_RADIUS_M;
    if (h >= MAX_TERRAIN_M) continue;
    if (h < terrain.heightAt(Math.atan2(y, x) * DEG, Math.asin(z / r) * DEG)) return false;
  }
  return true;
}

/** Within straight-line range and in line of sight. */
export function canSee(mast: Vec3, target: Vec3, rangeM: number, terrain: HeightField): boolean {
  return distance(mast, target) <= rangeM && hasLineOfSight(mast, target, terrain);
}

/** The bearings to look along: all round, or across a fan from one edge to the other. */
function outlineBearings(count: number, sector: Sector | null): number[] {
  if (!sector) return Array.from({ length: count }, (_, i) => (360 * i) / count);
  const { facingDeg, sectorDeg } = sector;
  const steps = Math.max(2, Math.ceil((count * sectorDeg) / 360));
  return Array.from({ length: steps + 1 }, (_, i) => normalDegrees(facingDeg - sectorDeg / 2 + (sectorDeg * i) / steps));
}

/**
 * For each bearing, the farthest of 60 steps out to `sensorKm` at which a target
 * `targetHeightM` above the ground can be seen (the sensor position if none).
 * With a `sector` (see `sectorOf`) the outline is that fan cut by the terrain: it
 * starts at the sensor, runs along the arc from one edge to the other and ends at
 * the sensor. `bearings` is then the number a full circle would have.
 */
export function coverageOutline(
  sensorPos: LonLat,
  sensorKm: number,
  targetHeightM: number,
  terrain: HeightField,
  bearings = 120,
  mastM = SENSOR_MAST_M,
  sector: Sector | null = null,
): LonLat[] {
  const mast = toVec(sensorPos.lon, sensorPos.lat, surfaceAt(terrain, sensorPos.lon, sensorPos.lat) + mastM);
  const rangeM = sensorKm * 1000;
  const outline: LonLat[] = [];
  const here = (): LonLat => ({ lon: sensorPos.lon, lat: sensorPos.lat });
  if (sector) outline.push(here());
  for (const heading of outlineBearings(bearings, sector)) {
    let farthest = here();
    // Walk inwards from the edge: the first visible point is the farthest one.
    for (let step = COVERAGE_STEPS; step >= 1; step--) {
      const p = destination(sensorPos, heading, (rangeM * step) / COVERAGE_STEPS);
      const target = toVec(p.lon, p.lat, surfaceAt(terrain, p.lon, p.lat) + targetHeightM);
      if (canSee(mast, target, rangeM, terrain)) {
        farthest = p;
        break;
      }
    }
    outline.push(farthest);
  }
  if (sector) outline.push(here());
  return outline;
}
