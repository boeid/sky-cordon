/**
 * The layered terrain behind the globe: which tiles make up each mesh tile, and
 * what to use when one cannot be had. Pure: no Cesium.
 *
 * Mesh tiles follow a geographic (plate carree) scheme, two tiles wide at level
 * 0, so they reach both poles. Their heights are resampled from Web Mercator
 * terrarium tiles. "Detail" is the zoom of a 256 px tile pyramid whose pixel
 * spacing matches the mesh posts: detail = mesh level - 1.
 *
 *   detail <= 3   bundled global tiles (64 px, zoom = level + 1): no network
 *   detail >= 4   theater DEM inside theater tiles, else the network service,
 *                 else a coarser parent from either, else the bundled tiles
 *
 * Nothing here ever fails a mesh tile: whatever cannot be loaded is replaced by
 * the nearest coarser data, and by sea level when there is none at all.
 */

import { lonSpan, type Bounds } from './mercator';
import { HeightMosaic, tilesTouching, type TileId } from './mosaic';
import { isNetworkFailure, type NetworkGate } from './networkGate';
import { theaterHasTile, type TheaterDemSpec, type TileSetSpec } from './sources';
import type { HeightTile, TerrariumTileFetcher } from './terrarium';

/** Coarsest detail taken from the network or a theater; anything coarser comes from the bundled tiles. */
const FIRST_FINE_DETAIL = 4;

export interface PyramidSource<Spec extends TileSetSpec = TileSetSpec> {
  spec: Readonly<Spec>;
  fetcher: TerrariumTileFetcher;
}

export interface TerrainPyramidOptions {
  /** Global tiles shipped with the app. */
  bundled?: PyramidSource;
  /** Detailed tiles shipped with the app. */
  theaters?: readonly PyramidSource<TheaterDemSpec>[];
  /** A streaming service, used only while its gate is open (cached tiles are used regardless). */
  remote?: PyramidSource & { gate: NetworkGate };
  /** Network loads in flight beyond which new mesh tiles are put off. Default 8. */
  maxConcurrentLoads?: number;
}

/** Post positions of one geographic mesh tile: longitudes west to east, latitudes north to south. */
export function meshPosts(level: number, x: number, y: number, posts: number): { lons: Float64Array; lats: Float64Array } {
  const span = 180 / 2 ** level;
  const step = span / (posts - 1);
  const lons = new Float64Array(posts);
  const lats = new Float64Array(posts);
  for (let i = 0; i < posts; i++) {
    lons[i] = -180 + x * span + i * step;
    lats[i] = 90 - y * span - i * step;
  }
  // The very last meridian is the first one; say so, or it would be sampled as a different place by rounding.
  if (lons[posts - 1]! >= 180) {
    lons[posts - 1] = -180;
  }
  return { lons, lats };
}

export class TerrainPyramid {
  private readonly options: Readonly<TerrainPyramidOptions>;

  constructor(options: Readonly<TerrainPyramidOptions>) {
    this.options = options;
  }

  /** Deepest detail any source can supply. */
  get maxDetail(): number {
    const { bundled, theaters = [], remote } = this.options;
    let detail = 0;
    if (bundled) {
      detail = equivalentZoom(bundled.spec.maxZoom, bundled.spec.tileSize);
    }
    if (remote) {
      detail = Math.max(detail, equivalentZoom(remote.spec.maxZoom, remote.spec.tileSize));
    }
    for (const theater of theaters) {
      detail = Math.max(detail, equivalentZoom(theater.spec.maxZoom, theater.spec.tileSize));
    }
    return detail;
  }

  /** False when a mesh tile would gain nothing over its parent, so the renderer can upsample instead. */
  hasData(level: number, x: number, y: number): boolean {
    const { bundled, theaters = [], remote } = this.options;
    const detail = level - 1;
    if (level === 0) {
      return true;
    }
    if (bundled && detail <= equivalentZoom(bundled.spec.maxZoom, bundled.spec.tileSize)) {
      return true;
    }
    if (remote && detail <= equivalentZoom(remote.spec.maxZoom, remote.spec.tileSize)) {
      return true;
    }
    const span = 180 / 2 ** level;
    const box: Bounds = { west: -180 + x * span, east: -180 + (x + 1) * span, north: 90 - y * span, south: 90 - (y + 1) * span };
    return theaters.some((t) => detail <= equivalentZoom(t.spec.maxZoom, t.spec.tileSize) && overlaps(t.spec.bounds, box));
  }

  /**
   * Heights of one mesh tile, row-major from the north-west post.
   * Returns undefined ("ask again later") while too many downloads are in flight.
   */
  heightGrid(level: number, x: number, y: number, posts: number): Promise<Float32Array> | undefined {
    const { lons, lats } = meshPosts(level, x, y, posts);
    const { bundled, theaters = [], remote } = this.options;
    const detail = level - 1;
    const hasFine = remote !== undefined || theaters.length > 0;

    let loads: Promise<void>[];
    const mosaic = new HeightMosaic();
    if (bundled && (detail < FIRST_FINE_DETAIL || !hasFine)) {
      const z = clampZoom(bundled.spec, level + 1 + Math.round(Math.log2(64 / bundled.spec.tileSize)));
      loads = tilesTouching(lons, lats, z, bundled.spec.tileSize).map((id) => this.addBundled(mosaic, id));
    } else {
      const target = Math.max(0, Math.min(detail, this.maxDetail));
      const ids = tilesTouching(lons, lats, target, 256);
      if (remote && remote.gate.open && remote.fetcher.pendingCount >= (this.options.maxConcurrentLoads ?? 8)) {
        const waiting = ids.some(
          (id) => !this.theaterFor(id) && id.z <= remote.spec.maxZoom && !remote.fetcher.has(id.z, id.x, id.y),
        );
        if (waiting) {
          return undefined;
        }
      }
      loads = ids.map((id) => this.addBest(mosaic, id));
    }

    return Promise.all(loads).then(() => {
      const heights = new Float32Array(posts * posts);
      for (let j = 0; j < posts; j++) {
        for (let i = 0; i < posts; i++) {
          heights[j * posts + i] = mosaic.sample(lons[i]!, lats[j]!) ?? 0;
        }
      }
      return heights;
    });
  }

  private theaterFor(id: Readonly<TileId>): PyramidSource<TheaterDemSpec> | undefined {
    return this.options.theaters?.find((t) => theaterHasTile(t.spec, id.z, id.x, id.y));
  }

  /** Adds the best data available for one tile of a 256 px pyramid: the tile itself or the nearest parent. */
  private async addBest(mosaic: HeightMosaic, target: Readonly<TileId>): Promise<void> {
    const { remote, bundled } = this.options;
    let online = remote !== undefined;
    for (let z = target.z; z >= (bundled ? FIRST_FINE_DETAIL : 0); z--) {
      const shrink = 2 ** (target.z - z);
      const id = { z, x: Math.floor(target.x / shrink), y: Math.floor(target.y / shrink) };

      const theater = this.theaterFor(id);
      if (theater) {
        const tile = await theater.fetcher.fetch(id.z, id.x, id.y).catch(() => undefined);
        if (tile) {
          mosaic.add(id, tile);
          return;
        }
      }
      if (remote && z <= remote.spec.maxZoom) {
        let tile: HeightTile | undefined = remote.fetcher.peek(id.z, id.x, id.y);
        if (!tile && online && (remote.gate.open || remote.fetcher.has(id.z, id.x, id.y))) {
          try {
            tile = await remote.fetcher.fetch(id.z, id.x, id.y);
          } catch (error) {
            // Without a connection, do not wait again for each parent; cached parents are still used.
            online = !isNetworkFailure(error);
          }
        }
        if (tile) {
          mosaic.add(id, tile);
          return;
        }
      }
    }

    if (!bundled) {
      return;
    }
    // The bundled tiles that cover this target, at the finest bundled zoom that helps.
    const wanted = clampZoom(bundled.spec, target.z + Math.round(Math.log2(256 / bundled.spec.tileSize)));
    const spread = 2 ** Math.max(0, wanted - target.z);
    const shrink = 2 ** Math.max(0, target.z - wanted);
    const loads: Promise<void>[] = [];
    for (let dy = 0; dy < spread; dy++) {
      for (let dx = 0; dx < spread; dx++) {
        loads.push(
          this.addBundled(mosaic, {
            z: wanted,
            x: Math.floor((target.x * spread) / shrink) + dx,
            y: Math.floor((target.y * spread) / shrink) + dy,
          }),
        );
      }
    }
    await Promise.all(loads);
  }

  /** Adds a bundled tile, or the nearest bundled parent that loads. */
  private async addBundled(mosaic: HeightMosaic, id: Readonly<TileId>): Promise<void> {
    const { bundled } = this.options;
    if (!bundled) {
      return;
    }
    for (let z = id.z; z >= bundled.spec.minZoom; z--) {
      const shrink = 2 ** (id.z - z);
      const parent = { z, x: Math.floor(id.x / shrink), y: Math.floor(id.y / shrink) };
      const tile = await bundled.fetcher.fetch(parent.z, parent.x, parent.y).catch(() => undefined);
      if (tile) {
        mosaic.add(parent, tile);
        return;
      }
    }
  }
}

function clampZoom(spec: Readonly<TileSetSpec>, z: number): number {
  return Math.min(Math.max(z, spec.minZoom), spec.maxZoom);
}

/** The zoom of a 256 px pyramid with the same pixel size. */
function equivalentZoom(z: number, tileSize: number): number {
  return z + Math.round(Math.log2(tileSize / 256));
}

/** True when two boxes share some area (longitudes compared around the globe). */
function overlaps(a: Readonly<Bounds>, b: Readonly<Bounds>): boolean {
  if (b.south >= a.north || b.north <= a.south) {
    return false;
  }
  const east = (from: number, to: number): number => (((to - from) % 360) + 360) % 360;
  return east(a.west, b.west) < lonSpan(a) || east(b.west, a.west) < lonSpan(b);
}
