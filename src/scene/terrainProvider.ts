import {
  Credit,
  CustomHeightmapTerrainProvider,
  EllipsoidTerrainProvider,
  GeographicTilingScheme,
  type TerrainProvider,
} from 'cesium';

import { fetchOptionalJson } from '../app/optionalJson';
import type { TerrainMode } from '../app/params';
import { parseBundledTerrainMeta } from '../app/tileMeta';
import { createBrowserPixelLoader } from '../terrain/browserPixelLoader';
import { NetworkGate } from '../terrain/networkGate';
import { TerrainPyramid, type TerrainPyramidOptions } from '../terrain/pyramid';
import { AWS_TERRARIUM, TERRAIN_ATTRIBUTION, type TileSetSpec } from '../terrain/sources';
import { TerrariumTileFetcher, type PixelLoader } from '../terrain/terrarium';
import { theaterDem, type Theater } from '../terrain/theaters';
import { fixHeightmapUpsampling } from './heightmapUpsampling';

export { AWS_TERRARIUM } from '../terrain/sources';

/** Posts per side of every terrain heightmap handed to Cesium (64 intervals). */
export const HEIGHTMAP_POSTS = 65;

/** Page-relative location of the optional bundled terrain descriptor. */
export const BUNDLED_TERRAIN_META_URL = 'terrain/meta.json';

/** A streamed tile that takes longer than this counts as a connection failure. */
const REMOTE_TIMEOUT_MS = 8000;

export interface TerrainSetup {
  provider: TerrainProvider;
  /** The mode actually in use (a "bundled" request degrades to "off" when there is nothing bundled). */
  mode: TerrainMode;
  /** Attribution strings of the terrain data in use. */
  attributions: string[];
  /** The heights behind the provider; absent when terrain is off. */
  pyramid?: TerrainPyramid;
}

export interface CreateTerrainOptions {
  /** Theaters whose DEM tiles are used in "bundled" and "auto" mode. */
  theaters?: readonly Theater[];
  /** Replaces the browser image loader (tests, or a different transport). */
  loadPixels?: PixelLoader;
}

type HeightmapProviderOptions = ConstructorParameters<typeof CustomHeightmapTerrainProvider>[0];

/** A CustomHeightmapTerrainProvider that tells Cesium where its data ends. */
class PyramidTerrainProvider extends CustomHeightmapTerrainProvider {
  private readonly pyramid: TerrainPyramid;

  constructor(options: HeightmapProviderOptions, pyramid: TerrainPyramid) {
    super(options);
    this.pyramid = pyramid;
  }

  /** Where there is no new data Cesium upsamples the parent tile instead of asking. */
  override getTileDataAvailable(x: number, y: number, level: number): boolean {
    return level <= this.pyramid.maxDetail + 1 && this.pyramid.hasData(level, x, y);
  }
}

/**
 * Terrain from layered terrarium tiles (see terrain/pyramid.ts). The mesh uses
 * the geographic tiling scheme, so it covers the whole globe including both
 * poles.
 *
 * Heights are metres above mean sea level, used as if they were heights above
 * the WGS84 ellipsoid (the two differ by the geoid height, at most about 100 m).
 * Sea floor is raised to 0, so the sea is drawn flat.
 */
export function createPyramidTerrain(pyramid: TerrainPyramid, credit?: string): CustomHeightmapTerrainProvider {
  fixHeightmapUpsampling();
  return new PyramidTerrainProvider(
    {
      callback: (x, y, level) => pyramid.heightGrid(level, x, y, HEIGHTMAP_POSTS),
      width: HEIGHTMAP_POSTS,
      height: HEIGHTMAP_POSTS,
      tilingScheme: new GeographicTilingScheme(),
      ...(credit ? { credit: new Credit(credit, false) } : {}),
    },
    pyramid,
  );
}

/**
 * Creates the terrain provider for a mode:
 *   off      smooth WGS84 ellipsoid, no requests at all
 *   bundled  only what ships with the app: global tiles (terrain/meta.json) and theater DEMs
 *   aws      AWS terrarium tiles for detail; the bundled global tiles for coarse levels and as fallback
 *   auto     bundled and theater tiles, AWS for everything deeper while it can be reached
 *
 * No mode ever leaves a hole: a tile that cannot be loaded is replaced by coarser data.
 */
export async function createTerrain(requested: TerrainMode, options: Readonly<CreateTerrainOptions> = {}): Promise<TerrainSetup> {
  const off = (): TerrainSetup => ({ provider: new EllipsoidTerrainProvider(), mode: 'off', attributions: [] });
  if (requested === 'off') {
    return off();
  }
  const theaters = requested === 'aws' ? [] : (options.theaters ?? []);
  const bundled = await loadBundledTerrainSpec(BUNDLED_TERRAIN_META_URL);
  if (requested === 'bundled' && !bundled && theaters.length === 0) {
    return off();
  }

  const loadPixels = options.loadPixels ?? createBrowserPixelLoader();
  const fetcher = (spec: Readonly<TileSetSpec>, load: PixelLoader, maxEntries: number): TerrariumTileFetcher =>
    // minHeight 0 raises the sea floor to sea level.
    new TerrariumTileFetcher({ urlTemplate: spec.urlTemplate, loadPixels: load, maxEntries, minHeight: 0 });

  const layers: TerrainPyramidOptions = {
    theaters: theaters.map((theater) => {
      const spec = theaterDem(theater);
      return { spec, fetcher: fetcher(spec, loadPixels, 48) };
    }),
  };
  if (bundled) {
    layers.bundled = { spec: bundled.spec, fetcher: fetcher(bundled.spec, loadPixels, 256) };
  }
  if (requested !== 'bundled') {
    const gate = new NetworkGate();
    const remoteLoad = gate.watch(options.loadPixels ?? createBrowserPixelLoader(REMOTE_TIMEOUT_MS));
    layers.remote = { spec: AWS_TERRARIUM, fetcher: fetcher(AWS_TERRARIUM, remoteLoad, 96), gate };
  }

  const attributions = [TERRAIN_ATTRIBUTION];
  if (bundled?.attribution) {
    attributions.push(bundled.attribution);
  }
  for (const theater of theaters) {
    if (theater.terrainAttribution) {
      attributions.push(theater.terrainAttribution);
    }
  }
  const pyramid = new TerrainPyramid(layers);
  return { provider: createPyramidTerrain(pyramid, TERRAIN_ATTRIBUTION), mode: requested, attributions, pyramid };
}

async function loadBundledTerrainSpec(metaUrl: string): Promise<{ spec: TileSetSpec; attribution: string | undefined } | undefined> {
  try {
    const json = await fetchOptionalJson(metaUrl);
    if (json === undefined) {
      return undefined;
    }
    const { attribution, ...spec } = parseBundledTerrainMeta(json);
    return { spec, attribution };
  } catch (error) {
    // The file exists but is unusable: that is a packaging bug, so say so loudly, then carry on without it.
    console.error(`Ignoring ${metaUrl}:`, error);
    return undefined;
  }
}
