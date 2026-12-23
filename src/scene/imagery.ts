import {
  buildModuleUrl,
  Credit,
  ImageryLayer,
  Rectangle,
  Resource,
  SingleTileImageryProvider,
  TileMapServiceImageryProvider,
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
  type ImageryProvider,
  type Request,
  type Viewer,
} from 'cesium';

import { fetchOptionalJson } from '../app/optionalJson';
import { lodTileSize } from '../app/quality';
import { parseBasemapMeta, parsePolesMeta, type BasemapMeta, type PolesMeta } from '../app/tileMeta';
import { createBrowserPixelLoader } from '../terrain/browserPixelLoader';
import {
  blendTheaterTile,
  featherWidth,
  POLAR_FADE_DEGREES,
  polarCapPixels,
  seaTintFrom,
  theaterImageUrl,
  type Rgb,
  type SeaTint,
} from '../terrain/imageryPixels';
import { latToTileY, lonToTileX, type Bounds } from '../terrain/mercator';
import { formatTileUrl, type PixelLoader, type RgbaPixels } from '../terrain/terrarium';
import type { Theater } from '../terrain/theaters';

/** Page-relative location of the optional bundled base map descriptor. */
export const BASEMAP_META_URL = 'basemap/meta.json';

/** Page-relative location of the optional polar colours of the base map. */
export const POLES_META_URL = 'basemap/poles.json';

/** Blue Marble is dark on a phone screen, close up most of all. */
const BASE_GAMMA = { near: 1.35, far: 1.08 } as const;
/** Camera heights between which the gamma changes, metres. */
const GAMMA_HEIGHTS = { near: 1e6, far: 8e6 } as const;

/** Brightens the base layer and the polar caps as the camera comes down. */
export function brightenWithHeight(viewer: Viewer, layers: readonly ImageryLayer[]): void {
  viewer.scene.preRender.addEventListener(() => {
    const height = viewer.camera.positionCartographic.height;
    const t = Math.log(height / GAMMA_HEIGHTS.near) / Math.log(GAMMA_HEIGHTS.far / GAMMA_HEIGHTS.near);
    const gamma = BASE_GAMMA.near + (BASE_GAMMA.far - BASE_GAMMA.near) * Math.min(1, Math.max(0, t || 0));
    for (const layer of layers) layer.gamma = gamma;
  });
}

export type BaseImagerySource = 'basemap' | 'natural-earth';

export interface BaseImagery {
  provider: ImageryProvider;
  /** Which tile set is in use: the bundled base map, or Cesium's built-in Natural Earth II fallback. */
  source: BaseImagerySource;
  maximumLevel: number;
  attribution: string;
  /** Set for the bundled base map: lets other layers match its colours. */
  meta?: BasemapMeta;
}

const NATURAL_EARTH_ATTRIBUTION = 'Imagery: Natural Earth II (public domain)';

/**
 * Creates the base imagery provider. Only files that ship with the app are used:
 *
 * 1. the bundled base map, when basemap/meta.json exists and is valid;
 * 2. otherwise the low-resolution Natural Earth II tiles that come with CesiumJS.
 *
 * Network imagery is never requested here.
 */
export async function createBaseImagery(metaUrl: string = BASEMAP_META_URL): Promise<BaseImagery> {
  const meta = await loadOptionalMeta(metaUrl, parseBasemapMeta);
  if (meta) {
    return {
      provider: createBasemapProvider(meta),
      source: 'basemap',
      maximumLevel: meta.maxZoom,
      attribution: meta.attribution,
      meta,
    };
  }
  const provider = await TileMapServiceImageryProvider.fromUrl(buildModuleUrl('Assets/Textures/NaturalEarthII'), {
    fileExtension: 'jpg',
    credit: new Credit(NATURAL_EARTH_ATTRIBUTION, false),
  });
  return {
    provider,
    source: 'natural-earth',
    maximumLevel: provider.maximumLevel ?? 0,
    attribution: NATURAL_EARTH_ATTRIBUTION,
  };
}

async function loadOptionalMeta<T>(url: string, parse: (json: unknown) => T): Promise<T | undefined> {
  try {
    const json = await fetchOptionalJson(url);
    return json === undefined ? undefined : parse(json);
  } catch (error) {
    // The file exists but is unusable: that is a packaging bug, so say so loudly, then fall back.
    console.error(`Ignoring ${url}:`, error);
    return undefined;
  }
}

function createBasemapProvider(meta: Readonly<BasemapMeta>): UrlTemplateImageryProvider {
  return new UrlTemplateImageryProvider({
    // Relative template: the browser resolves tile URLs against the page.
    url: meta.urlTemplate,
    tilingScheme: new WebMercatorTilingScheme(),
    // Not the real width: see IMAGERY_SHARPENING.
    tileWidth: lodTileSize(meta.tileSize),
    tileHeight: lodTileSize(meta.tileSize),
    minimumLevel: meta.minZoom,
    maximumLevel: meta.maxZoom,
    // JPEG has no alpha channel; saying so saves texture memory.
    hasAlphaChannel: !/\.jpe?g$/i.test(meta.urlTemplate),
    enablePickFeatures: false,
    ...(meta.attribution ? { credit: new Credit(meta.attribution, true) } : {}),
  });
}

/**
 * Layers that fill the two holes Web Mercator imagery leaves around the poles,
 * in the colours given by basemap/poles.json, fading in just below the limit.
 * Add them directly above the base layer. Empty when the file is absent.
 */
export async function createPolarCapLayers(url: string = POLES_META_URL): Promise<ImageryLayer[]> {
  const poles = await loadOptionalMeta(url, parsePolesMeta);
  return poles ? [createCapLayer(poles, true), createCapLayer(poles, false)] : [];
}

function createCapLayer(poles: Readonly<PolesMeta>, north: boolean): ImageryLayer {
  const width = 16;
  const height = 256;
  const limit = poles.latitudeLimitDeg;
  const canvas = canvasFrom({
    width,
    height,
    data: polarCapPixels(north ? poles.north : poles.south, limit, north, width, height),
  });
  const low = limit - POLAR_FADE_DEGREES;
  const rectangle = north
    ? Rectangle.fromDegrees(-180, low, 180, 90)
    : Rectangle.fromDegrees(-180, -90, 180, -low);
  return new ImageryLayer(
    new SingleTileImageryProvider({ url: canvas.toDataURL('image/png'), tileWidth: width, tileHeight: height, rectangle }),
  );
}

function canvasFrom(pixels: { width: number; height: number; data: Uint8ClampedArray }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = context2d(canvas);
  const image = context.createImageData(pixels.width, pixels.height);
  image.data.set(pixels.data);
  context.putImageData(image, 0, 0);
  return canvas;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('2D canvas context is not available');
  }
  return context;
}

/** Loads a map tile and lets `edit` change its RGBA pixels. Undefined means Cesium should ask again later. */
export function requestEditedTile(
  url: string,
  request: Request | undefined,
  edit: (data: Uint8ClampedArray, width: number, height: number) => void,
): Promise<HTMLCanvasElement> | undefined {
  // Resource keeps Cesium's request throttling.
  const loading = new Resource(request ? { url, request } : { url }).fetchBlob();
  return loading?.then(async (blob) => {
    // Not flipped: unlike an ImageBitmap, the canvas returned here is flipped by Cesium on upload.
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = context2d(canvas);
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    edit(image.data, canvas.width, canvas.height);
    context.putImageData(image, 0, 0);
    return canvas;
  });
}

interface TheaterBlend {
  bounds: Bounds;
  featherMetres: number;
  seaTint: SeaTint | undefined;
}

/**
 * Theater imagery tiles, faded out towards the theater's edges and with the sea
 * matched to the base map, so that the detailed area does not show as a box.
 */
class TheaterImageryProvider extends UrlTemplateImageryProvider {
  private readonly template: string;
  private readonly blend: TheaterBlend;

  constructor(theater: Readonly<Theater>, blend: TheaterBlend) {
    const { imagery } = theater;
    const [west, south, east, north] = theater.bbox;
    super({
      url: imagery.urlTemplate,
      // Cesium's level equals the XYZ zoom of the files; see theaterImageUrl.
      tilingScheme: new WebMercatorTilingScheme(),
      // Not the real width: see IMAGERY_SHARPENING.
      tileWidth: lodTileSize(imagery.tileSize),
      tileHeight: lodTileSize(imagery.tileSize),
      minimumLevel: imagery.minZoom,
      maximumLevel: imagery.maxZoom,
      rectangle: Rectangle.fromDegrees(west, south, east, north),
      hasAlphaChannel: true,
      enablePickFeatures: false,
      credit: new Credit(theater.attribution, false),
    });
    this.template = imagery.urlTemplate;
    this.blend = blend;
  }

  override requestImage(x: number, y: number, level: number, request?: Request): Promise<HTMLCanvasElement> | undefined {
    const url = theaterImageUrl(this.template, x, y, level);
    return requestEditedTile(url, request, (data, width, height) =>
      blendTheaterTile(data, width, height, { x, y, level }, this.blend),
    );
  }
}

/** One imagery layer for a theater, to be added above the base layer and polar caps. */
export async function createTheaterLayer(theater: Readonly<Theater>, base?: Readonly<BasemapMeta>): Promise<ImageryLayer> {
  const [west, south, east, north] = theater.bbox;
  const bounds = { west, south, east, north };
  const seaTint = base ? await measureSeaTint(theater, base, createBrowserPixelLoader()).catch(() => undefined) : undefined;
  return new ImageryLayer(new TheaterImageryProvider(theater, { bounds, featherMetres: featherWidth(bounds), seaTint }));
}

/** Samples the theater and the base map at the same grid of points inside the theater. */
async function measureSeaTint(
  theater: Readonly<Theater>,
  base: Readonly<BasemapMeta>,
  loadPixels: PixelLoader,
): Promise<SeaTint | undefined> {
  const [west, south, east, north] = theater.bbox;
  const points: [number, number][] = [];
  const steps = 24;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      points.push([west + ((i + 0.5) / steps) * (east - west), south + ((j + 0.5) / steps) * (north - south)]);
    }
  }
  const sample = async (template: string, zoom: number): Promise<(Rgb | undefined)[]> => {
    const tiles = new Map<string, Promise<RgbaPixels | undefined>>();
    return Promise.all(
      points.map(async ([lon, lat]) => {
        const fx = lonToTileX(lon, zoom);
        const fy = latToTileY(lat, zoom);
        const url = formatTileUrl(template, zoom, Math.floor(fx), Math.floor(fy));
        let loading = tiles.get(url);
        if (!loading) {
          loading = loadPixels(url).catch(() => undefined);
          tiles.set(url, loading);
        }
        const tile = await loading;
        if (!tile) {
          return undefined;
        }
        const column = Math.floor((fx % 1) * tile.width);
        const row = Math.floor((fy % 1) * tile.height);
        const p = (row * tile.width + column) * 4;
        return [tile.data[p] ?? 0, tile.data[p + 1] ?? 0, tile.data[p + 2] ?? 0] as const;
      }),
    );
  };
  // A few levels below the deepest theater zoom: a handful of tiles, about the base map's sharpness.
  const theaterZoom = Math.min(theater.imagery.maxZoom, Math.max(theater.imagery.minZoom, 10));
  const [theaterPixels, basePixels] = await Promise.all([
    sample(theater.imagery.urlTemplate, theaterZoom),
    sample(base.urlTemplate, base.maxZoom),
  ]);
  const paired = theaterPixels.flatMap((pixel, i) => {
    const other = basePixels[i];
    return pixel && other ? [[pixel, other] as const] : [];
  });
  return seaTintFrom(
    paired.map(([pixel]) => pixel),
    // As it appears on the globe from where theaters are looked at.
    paired.map(([, other]) => other.map((c) => 255 * (c / 255) ** (1 / BASE_GAMMA.near)) as unknown as Rgb),
  );
}
