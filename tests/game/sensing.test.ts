import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_M,
  coneTerrain,
  coverageOutline,
  flatTerrain,
  fromVec,
  groundDistance,
  mulberry32,
  ridgeTerrain,
  toVec,
} from '../../src/game';
import type { HeightField, LonLat, Vec3 } from '../../src/game';
import { hasLineOfSight } from '../../src/game/sensing';
import { HOME, at } from './helpers';

const mast = toVec(HOME.lon, HOME.lat, 20);
const point = (p: LonLat, h: number): Vec3 => toVec(p.lon, p.lat, h);

/** The rule as written: every sample, no shortcuts. */
function slowLineOfSight(a: Vec3, b: Vec3, terrain: HeightField): boolean {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const k = Math.min(192, Math.max(8, Math.ceil(d / 400)));
  for (let i = 1; i <= k; i++) {
    const u = i / (k + 1);
    const p = fromVec([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]);
    if (p.h < 0 || p.h < terrain.heightAt(p.lon, p.lat)) return false;
  }
  return true;
}

describe('line of sight', () => {
  it('is blocked by a ridge, but not for a high target', () => {
    const ridge = ridgeTerrain({ lon: at(20).lon, heightM: 1500, halfWidthM: 3_000 });
    expect(hasLineOfSight(mast, point(at(40), 100), flatTerrain())).toBe(true);
    expect(hasLineOfSight(mast, point(at(40), 100), ridge)).toBe(false);
    expect(hasLineOfSight(mast, point(at(40), 6000), ridge)).toBe(true);
  });

  it('is blocked by the curve of the Earth for a low target far away', () => {
    expect(hasLineOfSight(mast, point(at(200), 100), flatTerrain())).toBe(false);
    expect(hasLineOfSight(mast, point(at(200), 20_000), flatTerrain())).toBe(true);
    // Below sea level blocks even where the terrain itself is deeper still.
    expect(hasLineOfSight(mast, point(at(200), 100), flatTerrain(-4000))).toBe(false);
  });

  it('gives the same answer as sampling every point', () => {
    const rng = mulberry32(5);
    const terrain = coneTerrain({ center: at(30), radiusM: 40_000, peakM: 2500 });
    let blocked = 0;
    for (let i = 0; i < 3000; i++) {
      const a = point(at(rng() * 50, rng() * 360), 20 + rng() * 500);
      const b = point(at(rng() * 300, rng() * 360), rng() ** 3 * 40_000);
      const expected = slowLineOfSight(a, b, terrain);
      expect(hasLineOfSight(a, b, terrain)).toBe(expected);
      if (!expected) blocked++;
    }
    expect(blocked).toBeGreaterThan(300);
    expect(blocked).toBeLessThan(2700);
  });
});

describe('coverage outline', () => {
  it('reaches the horizon on flat ground', () => {
    const outline = coverageOutline(HOME, 300, 100, flatTerrain());
    expect(outline).toHaveLength(120);
    const horizon = Math.sqrt(2 * EARTH_RADIUS_M * 20) + Math.sqrt(2 * EARTH_RADIUS_M * 100);
    for (const p of outline) {
      const d = groundDistance(HOME, p);
      expect(d).toBeLessThanOrEqual(horizon + 100);
      expect(d).toBeGreaterThan(horizon - 5_100);
    }
  });

  it('shows the shadow of a ridge', () => {
    const ridge = ridgeTerrain({ lon: at(12).lon, heightM: 1500, halfWidthM: 2_000 });
    const [north, east, south, west] = coverageOutline(HOME, 60, 100, ridge, 4);
    expect(groundDistance(HOME, east!)).toBeLessThan(13_000);
    expect(groundDistance(HOME, west!)).toBeGreaterThan(40_000);
    expect(groundDistance(HOME, north!)).toBeGreaterThan(40_000);
    expect(groundDistance(HOME, south!)).toBeGreaterThan(40_000);
  });

  it('stops at the sensor range', () => {
    for (const p of coverageOutline(HOME, 25, 5000, flatTerrain(), 8)) {
      expect(groundDistance(HOME, p)).toBeLessThanOrEqual(25_000 + 1);
      expect(groundDistance(HOME, p)).toBeGreaterThan(24_000);
    }
  });
});
