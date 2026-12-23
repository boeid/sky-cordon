/**
 * Web Mercator (XYZ tile) maths in degrees. Pure: no DOM, no Cesium.
 *
 * Tile coordinates are fractional: x grows eastwards from 180 W, y grows
 * southwards from the Mercator limit, and both run from 0 to 2^z.
 */

/** Latitude where the square Web Mercator map ends, degrees. */
export const MERCATOR_MAX_LAT = 85.0511287798066;

/** A geographic box in degrees. `west > east` means it crosses the antimeridian. */
export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Longitude wrapped to [-180, 180). */
export function wrapLon(lon: number): number {
  if (lon >= -180 && lon < 180) {
    return lon;
  }
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function clampMercatorLat(lat: number): number {
  return Math.min(Math.max(lat, -MERCATOR_MAX_LAT), MERCATOR_MAX_LAT);
}

/** Fractional tile x in [0, 2^z) of a longitude (wrapped). */
export function lonToTileX(lon: number, z: number): number {
  return ((wrapLon(lon) + 180) / 360) * 2 ** z;
}

/** Fractional tile y of a latitude; latitudes beyond the Mercator limit are clamped to it. */
export function latToTileY(lat: number, z: number): number {
  const rad = (clampMercatorLat(lat) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z;
}

export function tileXToLon(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

export function tileYToLat(y: number, z: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
}

/** Longitude extent of a box in degrees, 0 to 360, going east from `west`. */
export function lonSpan(bounds: Readonly<Bounds>): number {
  const raw = bounds.east - bounds.west;
  if (raw >= 360) {
    return 360;
  }
  return raw >= 0 ? raw : raw + 360;
}

/** The rectangle of tiles at one zoom that covers a box. Columns start at `x0` and wrap around the antimeridian. */
export interface TileRange {
  z: number;
  x0: number;
  columns: number;
  y0: number;
  rows: number;
}

export function tileRange(bounds: Readonly<Bounds>, z: number): TileRange {
  const n = 2 ** z;
  const west = lonToTileX(bounds.west, z);
  const east = west + (lonSpan(bounds) / 360) * n;
  const x0 = Math.min(Math.floor(west), n - 1);
  // A box that ends exactly on a tile edge does not need the tile beyond it.
  const x1 = Math.max(x0, Math.ceil(east - 1e-9) - 1);
  const north = latToTileY(Math.max(bounds.north, bounds.south), z);
  const south = latToTileY(Math.min(bounds.north, bounds.south), z);
  const y0 = Math.min(Math.max(Math.floor(north), 0), n - 1);
  const y1 = Math.min(Math.max(Math.ceil(south - 1e-9) - 1, y0), n - 1);
  return { z, x0, columns: Math.min(x1 - x0 + 1, n), y0, rows: y1 - y0 + 1 };
}

export function rangeContains(range: Readonly<TileRange>, x: number, y: number): boolean {
  const n = 2 ** range.z;
  return (((x - range.x0) % n) + n) % n < range.columns && y >= range.y0 && y < range.y0 + range.rows;
}
