/**
 * A set of decoded height tiles (possibly of different zooms and tile sizes)
 * sampled as one surface: the finest tile that covers a point wins, with
 * bilinear interpolation between pixel centres, across tile edges too.
 * Pure: no DOM, no Cesium.
 */

import { clampMercatorLat, latToTileY, lonToTileX, MERCATOR_MAX_LAT } from './mercator';
import type { HeightTile } from './terrarium';

export interface TileId {
  z: number;
  x: number;
  y: number;
}

/**
 * Height the poles are blended towards, metres. Web Mercator tiles stop near
 * 85 degrees; beyond that the edge row is carried on and faded to these values
 * (the Antarctic plateau in the south, the frozen sea in the north).
 */
export const SOUTH_POLE_HEIGHT = 2800;
export const NORTH_POLE_HEIGHT = 0;

/** Latitude (absolute, degrees) from which the polar height is used unmixed. */
const POLAR_BLEND_END = 88;

export function blendPolarHeight(edgeHeight: number, lat: number): number {
  const beyond = Math.abs(lat) - MERCATOR_MAX_LAT;
  if (beyond <= 0) {
    return edgeHeight;
  }
  const t = Math.min(beyond / (POLAR_BLEND_END - MERCATOR_MAX_LAT), 1);
  const weight = t * t * (3 - 2 * t);
  const pole = lat > 0 ? NORTH_POLE_HEIGHT : SOUTH_POLE_HEIGHT;
  return edgeHeight + (pole - edgeHeight) * weight;
}

interface Level {
  z: number;
  size: number;
  /** Ground resolution rank: the zoom a 256 px pyramid would need for the same pixel size. */
  rank: number;
  tiles: Map<number, HeightTile>;
}

export class HeightMosaic {
  /** Finest first. */
  private readonly levels: Level[] = [];
  private count = 0;

  get tileCount(): number {
    return this.count;
  }

  /** Adds a square tile. Adding the same tile twice is harmless. */
  add(id: Readonly<TileId>, tile: Readonly<HeightTile>): void {
    const size = tile.width;
    let level = this.levels.find((candidate) => candidate.z === id.z && candidate.size === size);
    if (!level) {
      level = { z: id.z, size, rank: id.z + Math.log2(size / 256), tiles: new Map() };
      this.levels.push(level);
      this.levels.sort((a, b) => b.rank - a.rank);
    }
    const key = id.y * 2 ** id.z + id.x;
    if (!level.tiles.has(key)) {
      this.count++;
    }
    level.tiles.set(key, tile);
  }

  /**
   * Height in metres at a point, or undefined where no tile covers it.
   * Beyond the Mercator limit the edge value is blended towards the polar height.
   */
  sample(lon: number, lat: number): number | undefined {
    const clamped = clampMercatorLat(lat);
    for (const level of this.levels) {
      const n = 2 ** level.z;
      const fx = lonToTileX(lon, level.z);
      const fy = Math.min(Math.max(latToTileY(clamped, level.z), 0), n - 1e-9);
      const tx = Math.min(Math.floor(fx), n - 1);
      const ty = Math.floor(fy);
      const tile = level.tiles.get(ty * n + tx);
      if (tile) {
        return blendPolarHeight(bilinear(level, tile, tx, ty, fx, fy), lat);
      }
    }
    return undefined;
  }
}

/** Bilinear interpolation between the four pixel centres around a fractional tile coordinate. */
function bilinear(level: Level, home: HeightTile, tx: number, ty: number, fx: number, fy: number): number {
  const { size } = level;
  const gx = fx * size - 0.5;
  const gy = fy * size - 0.5;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const ax = gx - x0;
  const ay = gy - y0;
  const top = pixel(level, home, tx, ty, x0, y0) * (1 - ax) + pixel(level, home, tx, ty, x0 + 1, y0) * ax;
  const bottom = pixel(level, home, tx, ty, x0, y0 + 1) * (1 - ax) + pixel(level, home, tx, ty, x0 + 1, y0 + 1) * ax;
  return top * (1 - ay) + bottom * ay;
}

/** Reads a pixel by its position in the whole zoom level; falls back to the edge of `home` when its tile is absent. */
function pixel(level: Level, home: HeightTile, tx: number, ty: number, gx: number, gy: number): number {
  const { size } = level;
  const n = 2 ** level.z;
  let x = gx - tx * size;
  let y = gy - ty * size;
  let tile = home;
  if (x < 0 || y < 0 || x >= size || y >= size) {
    const otherX = (((tx + Math.floor(x / size)) % n) + n) % n;
    const otherY = ty + Math.floor(y / size);
    const other = otherY >= 0 && otherY < n ? level.tiles.get(otherY * n + otherX) : undefined;
    if (other) {
      tile = other;
      x -= Math.floor(x / size) * size;
      y -= Math.floor(y / size) * size;
    } else {
      x = Math.min(Math.max(x, 0), size - 1);
      y = Math.min(Math.max(y, 0), size - 1);
    }
  }
  return tile.heights[y * size + x] ?? 0;
}

/**
 * The tiles of zoom `z` that bilinear sampling of the grid `lons` x `lats` reads.
 * Includes the neighbour across an edge when a point is within half a pixel of it.
 */
export function tilesTouching(lons: ArrayLike<number>, lats: ArrayLike<number>, z: number, size: number): TileId[] {
  const n = 2 ** z;
  const columns = new Set<number>();
  const rows = new Set<number>();
  const half = 0.5 / size;
  for (let i = 0; i < lons.length; i++) {
    const fx = lonToTileX(lons[i]!, z);
    columns.add((((Math.floor(fx - half) % n) + n) % n));
    columns.add(Math.floor(fx + half) % n);
  }
  for (let j = 0; j < lats.length; j++) {
    const fy = latToTileY(lats[j]!, z);
    rows.add(Math.min(Math.max(Math.floor(fy - half), 0), n - 1));
    rows.add(Math.min(Math.max(Math.floor(fy + half), 0), n - 1));
  }
  const ids: TileId[] = [];
  for (const y of rows) {
    for (const x of columns) {
      ids.push({ z, x, y });
    }
  }
  return ids;
}
