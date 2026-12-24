/** Which boxes of terrain to load, and how two loaded fields are put together. */
import type { HeightField, LonLat } from '../game';
import type { Bounds } from './types';

const METRES_PER_DEGREE = 111_195;

/** Longitude wrapped into [-180, 180]. */
export function wrapLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** The smallest box holding the points (all taken to be near the first), widened by `marginM`. */
export function boundsAround(points: readonly LonLat[], marginM: number): Bounds {
  const first = points[0] ?? { lon: 0, lat: 0 };
  let west = 0;
  let east = 0;
  let south = first.lat;
  let north = first.lat;
  for (const p of points) {
    const d = wrapLon(p.lon - first.lon);
    west = Math.min(west, d);
    east = Math.max(east, d);
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
  }
  const latPad = marginM / METRES_PER_DEGREE;
  south = Math.max(-90, south - latPad);
  north = Math.min(90, north + latPad);
  const widest = Math.max(Math.abs(south), Math.abs(north));
  const lonPad = latPad / Math.max(Math.cos((widest * Math.PI) / 180), 0.01);
  if (east - west + 2 * lonPad >= 360 || widest >= 89) return { west: -180, south, east: 180, north };
  return { west: wrapLon(first.lon + west - lonPad), south, east: wrapLon(first.lon + east + lonPad), north };
}

export function contains(b: Bounds, lon: number, lat: number): boolean {
  if (lat < b.south || lat > b.north) return false;
  const x = wrapLon(lon);
  return b.west <= b.east ? x >= b.west && x <= b.east : x >= b.west || x <= b.east;
}

/** The longer side of the box in degrees of arc. */
export function extent(b: Bounds): number {
  const lonSpan = b.west <= b.east ? b.east - b.west : 360 + b.east - b.west;
  const middle = ((b.south + b.north) / 2) * (Math.PI / 180);
  return Math.max(b.north - b.south, lonSpan * Math.cos(middle));
}

/** Boxes up to this many degrees across are always loaded in one piece. */
const ONE_PIECE_DEG = 3;

/**
 * Terrain over `wide`. When that is large and the defended area `near` is much
 * smaller, `near` is loaded on its own too, so that it keeps its detail whatever
 * the loader does with a large box.
 */
export async function loadTerrain(
  load: (bounds: Bounds) => Promise<HeightField>,
  wide: Bounds,
  near: Bounds | null,
): Promise<HeightField> {
  if (!near || extent(wide) <= ONE_PIECE_DEG || 2 * extent(near) >= extent(wide)) return load(wide);
  const [outer, inner] = await Promise.all([load(wide), load(near)]);
  return {
    heightAt: (lon, lat) => (contains(near, lon, lat) ? inner : outer).heightAt(lon, lat),
  };
}
