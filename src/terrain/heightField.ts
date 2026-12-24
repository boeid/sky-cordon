/**
 * Terrain heights for the simulation: load an area once, then query it
 * synchronously. No Cesium import.
 *
 *   const terrain = await loadHeightField({ west: -16.8, south: 28.0, east: -16.4, north: 28.4 });
 *   terrain.heightAt(-16.642, 28.272); // metres above sea level
 *
 * Tiles are taken, in order of preference, from the theater DEM, the AWS
 * terrarium service and the bundled global terrain.
 */

import { fetchOptionalJson } from '../app/optionalJson';
import { parseBundledTerrainMeta } from '../app/tileMeta';
import { createBrowserPixelLoader } from './browserPixelLoader';
import { latToTileY, lonSpan, lonToTileX, MERCATOR_MAX_LAT, tileRange, wrapLon, type Bounds, type TileRange } from './mercator';
import { HeightMosaic, type TileId } from './mosaic';
import { isNetworkFailure } from './networkGate';
import { AWS_TERRARIUM, theaterHasTile, type TheaterDemSpec, type TileSetSpec } from './sources';
import { decodeTerrarium, formatTileUrl, type HeightTile, type PixelLoader } from './terrarium';
import { loadTheaters, theaterDem } from './theaters';

export type { Bounds } from './mercator';

/** Structurally the same as the HeightField of the game rules. */
export interface HeightField {
  /** Metres above sea level. Bilinear; 0 outside the loaded area. */
  heightAt(lonDeg: number, latDeg: number): number;
}

export interface LoadedHeightField extends HeightField {
  /** Zoom of the 256 px pyramid that was chosen. */
  readonly zoom: number;
  /** How many of the covering tiles came from each source; `missing` ones read as 0. */
  readonly tiles: Readonly<{ theater: number; remote: number; bundled: number; missing: number }>;
}

export interface LoadHeightFieldOptions {
  /** Fetches and decodes one tile image. Default: the browser loader. */
  fetchTile?: PixelLoader;
  /** Theater DEMs. Default: those listed in theaters/index.json. */
  theaters?: readonly TheaterDemSpec[];
  /** Streaming service; null switches the network off. Default: the AWS terrarium tiles. */
  remote?: Readonly<TileSetSpec> | null;
  /** Bundled global terrain; null for none. Default: the one described by terrain/meta.json. */
  bundled?: Readonly<TileSetSpec> | null;
  /** Most tiles the covering area may use. Default 64. */
  maxTiles?: number;
  /** Time limit per network tile, ms. Default 4000. */
  tileTimeoutMs?: number;
  /** Time limit for all network work of one call, ms. Default 12000. */
  timeoutMs?: number;
  /** Raise sea floor to 0, as the globe draws it. Default true. */
  clampBelowSeaLevel?: boolean;
}

const MAX_ZOOM = 12;
const CONCURRENT_NETWORK_LOADS = 8;
/** Bundled and theater tiles are local files; this only guards against a load that never settles. */
const LOCAL_TIMEOUT_MS = 8000;

const NUDGES = [
  [-1e-7, 1e-7],
  [1e-7, 1e-7],
  [-1e-7, -1e-7],
  [1e-7, -1e-7],
] as const;

/** The deepest zoom at which the area still fits in `maxTiles` tiles. */
export function chooseZoom(bounds: Readonly<Bounds>, maxTiles: number, maxZoom: number = MAX_ZOOM): number {
  for (let z = maxZoom; z > 0; z--) {
    const range = tileRange(bounds, z);
    if (range.columns * range.rows <= maxTiles) {
      return z;
    }
  }
  return 0;
}

export async function loadHeightField(
  bounds: Readonly<Bounds>,
  options: Readonly<LoadHeightFieldOptions> = {},
): Promise<LoadedHeightField> {
  if (![bounds.west, bounds.south, bounds.east, bounds.north].every(Number.isFinite)) {
    throw new RangeError('loadHeightField: bounds must be finite numbers');
  }
  const theaters = options.theaters ?? (await loadTheaters()).map(theaterDem);
  const remote = options.remote === undefined ? AWS_TERRARIUM : options.remote;
  const bundled = options.bundled === undefined ? await defaultBundled() : options.bundled;
  const loadPixels = options.fetchTile ?? createBrowserPixelLoader();
  const minHeight = (options.clampBelowSeaLevel ?? true) ? 0 : undefined;

  const zoom = chooseZoom(bounds, options.maxTiles ?? 64);
  const range = tileRange(bounds, zoom);
  const wanted = idsOf(range);

  const mosaic = new HeightMosaic();
  const counts = { theater: 0, remote: 0, bundled: 0, missing: 0 };

  const load = async (spec: Readonly<TileSetSpec>, id: TileId, signal: AbortSignal, timeoutMs: number): Promise<HeightTile> => {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal.addEventListener('abort', abort);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<never>((_, reject) => {
        const giveUp = (): void => {
          controller.abort();
          reject(new Error(`timed out loading ${formatTileUrl(spec.urlTemplate, id.z, id.x, id.y)}`));
        };
        timer = setTimeout(giveUp, timeoutMs);
        controller.signal.addEventListener('abort', giveUp);
      });
      const pixels = await Promise.race([loadPixels(formatTileUrl(spec.urlTemplate, id.z, id.x, id.y), controller.signal), limit]);
      return decodeTerrarium(pixels, minHeight);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  };

  const never = new AbortController().signal;
  /** Loads each local tile once, however many areas fall back to it. */
  const local = new Map<string, Promise<HeightTile | undefined>>();
  const loadLocal = (spec: Readonly<TileSetSpec>, id: TileId): Promise<HeightTile | undefined> => {
    const url = formatTileUrl(spec.urlTemplate, id.z, id.x, id.y);
    let pending = local.get(url);
    if (!pending) {
      pending = load(spec, id, never, LOCAL_TIMEOUT_MS).catch(() => undefined);
      local.set(url, pending);
    }
    return pending;
  };

  const overall = new AbortController();
  const deadline = setTimeout(() => overall.abort(), options.timeoutMs ?? 12_000);
  let networkDown = false;

  const fromTheater = async (id: TileId): Promise<boolean> => {
    const theater = theaters.find((t) => theaterHasTile(t, id.z, id.x, id.y));
    const tile = theater && (await loadLocal(theater, id));
    if (tile) {
      mosaic.add(id, tile);
      counts.theater++;
    }
    return tile !== undefined;
  };

  const fromRemote = async (id: TileId): Promise<boolean> => {
    if (!remote || networkDown || overall.signal.aborted || id.z < remote.minZoom || id.z > remote.maxZoom) {
      return false;
    }
    try {
      mosaic.add(id, await load(remote, id, overall.signal, options.tileTimeoutMs ?? 4000));
      counts.remote++;
      return true;
    } catch (error) {
      if (isNetworkFailure(error)) {
        networkDown = true;
      }
      return false;
    }
  };

  const fromFallback = async (id: TileId): Promise<void> => {
    // A coarser theater tile is still finer than the global set.
    for (let z = id.z - 1; z >= 0; z--) {
      const shrink = 2 ** (id.z - z);
      if (await fromTheater({ z, x: Math.floor(id.x / shrink), y: Math.floor(id.y / shrink) })) {
        return;
      }
    }
    // The bundled tile of the same zoom, or its nearest parent: never more tiles than the area already has.
    for (let z = bundled ? Math.min(bundled.maxZoom, id.z) : -1; bundled && z >= bundled.minZoom; z--) {
      const shrink = 2 ** (id.z - z);
      const covering = { z, x: Math.floor(id.x / shrink), y: Math.floor(id.y / shrink) };
      const tile = await loadLocal(bundled, covering);
      if (tile) {
        mosaic.add(covering, tile);
        counts.bundled++;
        return;
      }
    }
    counts.missing++;
  };

  try {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < wanted.length) {
        const id = wanted[next++]!;
        if (!(await fromTheater(id)) && !(await fromRemote(id))) {
          await fromFallback(id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENT_NETWORK_LOADS, wanted.length) }, worker));
  } finally {
    clearTimeout(deadline);
  }

  const west = wrapLon(bounds.west);
  const span = lonSpan(bounds);
  const south = Math.min(bounds.south, bounds.north);
  const north = Math.max(bounds.south, bounds.north);

  return {
    zoom,
    tiles: counts,
    heightAt(lonDeg: number, latDeg: number): number {
      // "Loaded" is the covering tiles, or the box itself (which near a pole reaches past them).
      const inBox = latDeg >= south && latDeg <= north && (((lonDeg - west) % 360) + 360) % 360 <= span;
      if (!inBox && !inRange(range, lonDeg, latDeg)) {
        return 0;
      }
      const direct = mosaic.sample(lonDeg, latDeg);
      if (direct !== undefined) {
        return direct;
      }
      // A point exactly on an edge of the covering tiles may round into the tile beyond: step back inside.
      for (const [east, north] of NUDGES) {
        const height = mosaic.sample(lonDeg + east, latDeg + north);
        if (height !== undefined) {
          return height;
        }
      }
      return 0;
    },
  };
}

function inRange(range: Readonly<TileRange>, lon: number, lat: number): boolean {
  if (!(Math.abs(lat) <= MERCATOR_MAX_LAT)) {
    return false;
  }
  const n = 2 ** range.z;
  const x = lonToTileX(lon, range.z);
  const y = latToTileY(lat, range.z);
  return (((x - range.x0) % n) + n) % n < range.columns && y >= range.y0 && y < range.y0 + range.rows;
}

function idsOf(range: Readonly<TileRange>): TileId[] {
  const n = 2 ** range.z;
  const ids: TileId[] = [];
  for (let row = 0; row < range.rows; row++) {
    for (let column = 0; column < range.columns; column++) {
      ids.push({ z: range.z, x: (range.x0 + column) % n, y: range.y0 + row });
    }
  }
  return ids;
}

let bundledTerrain: Promise<TileSetSpec | null> | undefined;

/** The description of the bundled terrain, read once. */
function defaultBundled(): Promise<TileSetSpec | null> {
  bundledTerrain ??= readBundled();
  return bundledTerrain;
}

async function readBundled(): Promise<TileSetSpec | null> {
  try {
    const json = await fetchOptionalJson('terrain/meta.json');
    return json === undefined ? null : parseBundledTerrainMeta(json);
  } catch (error) {
    console.error('Ignoring terrain/meta.json:', error);
    return null;
  }
}
