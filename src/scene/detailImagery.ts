/**
 * The streamed detail imagery on the globe: the whole world sharp while the
 * device is online. It lies over every bundled layer, so that online there is
 * one look everywhere; offline, or switched off, the bundled maps are untouched.
 * If the connection goes while the game runs, what has been streamed stays, but
 * moves under the demo areas: their 10 m pictures are on the device.
 * While it hides them completely, the demo areas and the relief shading are switched
 * off: the globe would otherwise go on loading, keeping and drawing them.
 */
import {
  Credit,
  GeographicTilingScheme,
  ImageryLayer,
  RequestState,
  UrlTemplateImageryProvider,
  type ImageryTypes,
  type Request,
  type Viewer,
} from 'cesium';

import { lodTileSize } from '../app/quality';
import {
  DETAIL_CREDIT_HTML,
  DETAIL_MAX_LEVEL,
  DETAIL_TILE_SIZE,
  DETAIL_URL_TEMPLATE,
  DetailSwitch,
  detailTileUrl,
  detailView,
  hidesLayersBelow,
} from '../terrain/detailImagery';
import { evenSea } from '../terrain/imageryPixels';
import { isNetworkFailure } from '../terrain/networkGate';
import { HttpStatusError } from '../terrain/terrarium';
import { requestEditedTile } from './imagery';

const PROBE_TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 700;
/** Lighter and more colourful than the source: as bright as the base map it takes over from (compared in pictures). */
const DETAIL_LOOK = { gamma: 1.3, saturation: 1.2 } as const;

/** Evens out the colour of the sea, reports how its requests went, and makes none when the switch says so. */
class DetailProvider extends UrlTemplateImageryProvider {
  private readonly control: DetailSwitch;

  constructor(control: DetailSwitch) {
    super({
      url: DETAIL_URL_TEMPLATE,
      // The service's "WGS84" tile matrix set is this scheme: 2 x 1 tiles at level 0.
      tilingScheme: new GeographicTilingScheme(),
      // Not the real width: see IMAGERY_SHARPENING.
      tileWidth: lodTileSize(DETAIL_TILE_SIZE),
      tileHeight: lodTileSize(DETAIL_TILE_SIZE),
      maximumLevel: DETAIL_MAX_LEVEL,
      hasAlphaChannel: false,
      enablePickFeatures: false,
      credit: new Credit(DETAIL_CREDIT_HTML, true),
    });
    this.control = control;
    // Without a listener Cesium writes every failed tile to the console.
    this.errorEvent.addEventListener(() => undefined);
  }

  override requestImage(x: number, y: number, level: number, request?: Request): Promise<ImageryTypes> | undefined {
    // A failed tile: Cesium draws what it has of the levels above, down to the bundled map.
    if (!this.control.mayFetch) return Promise.reject(new Error('detail imagery is not being fetched'));
    const url = detailTileUrl(level, x, y);
    return this.report(url, request, this.withRetry(url, request));
  }

  /**
   * Asks once more for a picture lost on the way, as happens on a mobile network: Cesium
   * would not, and the place would stay blurry for as long as its tile is kept.
   */
  private withRetry(url: string, request?: Request): Promise<ImageryTypes> | undefined {
    // A cross-origin CORS request without credentials, as the service allows for any origin.
    return requestEditedTile(url, request, evenSea)?.catch(async (error: unknown) => {
      if (request?.state === RequestState.CANCELLED || !isNetworkFailure(tileProblem(error, url))) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      const again = this.control.mayFetch ? requestEditedTile(url, undefined, evenSea) : undefined;
      if (!again) throw error;
      return again;
    });
  }

  private report(url: string, request: Request | undefined, loading?: Promise<ImageryTypes>): Promise<ImageryTypes> | undefined {
    return loading?.then(
      (image) => {
        this.control.tileLoaded();
        return image;
      },
      (error: unknown) => {
        // Cancelled by Cesium because the tile is no longer wanted: not a failure.
        if (request?.state !== RequestState.CANCELLED) this.control.tileFailed(tileProblem(error, url));
        throw error;
      },
    );
  }
}

/** Cesium's request error, as an HttpStatusError when the server did answer. */
function tileProblem(error: unknown, url: string): unknown {
  const status = (error as { statusCode?: unknown } | undefined)?.statusCode;
  return typeof status === 'number' ? new HttpStatusError(status, url) : error;
}

/** One small tile, past the browser's cache: a cached answer would say nothing about the connection. */
async function probeService(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(detailTileUrl(0, 0, 0), {
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    await response.arrayBuffer();
    return response.ok && (response.headers.get('content-type') ?? '').startsWith('image/');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface DetailState {
  /** Switched on and the service has answered: the layer and its credit are there. */
  inUse: boolean;
  mayFetch: boolean;
  /** The camera is low enough for the layer to be drawn. */
  showing: boolean;
}

export interface DetailImagery {
  setWanted(wanted: boolean): void;
  /**
   * Call once the bundled layers are on the globe: this one goes above them. `demoAreas` are
   * the theater layers, `shading` the relief shading; both are off while this one hides them.
   */
  attach(demoAreas: readonly ImageryLayer[], shading?: ImageryLayer): void;
  state(): DetailState;
}

export function createDetailImagery(viewer: Viewer, onUseChanged: (inUse: boolean) => void): DetailImagery {
  let layer: ImageryLayer | null = null;
  let generation = 0;
  let demoAreas: readonly ImageryLayer[] | null = null;
  let inUse = false;
  /** Bundled layers the streamed pictures hide completely: not drawn, loaded or kept while they do. */
  let below: readonly ImageryLayer[] = [];
  let covering = false;

  const control = new DetailSwitch({
    probe: probeService,
    online: () => navigator.onLine !== false,
    schedule: (run, ms) => {
      const timer = window.setTimeout(run, ms);
      return () => window.clearTimeout(timer);
    },
    changed: sync,
  });

  /** Height decides whether anything is asked for at all, and how strongly it shows. */
  function frame(): void {
    if (!layer) return cover(false);
    const view = detailView(viewer.camera.positionCartographic.height, layer.show);
    if (layer.show !== view.show) layer.show = view.show;
    layer.alpha = view.alpha;
    cover(hidesLayersBelow(view.alpha, control.mayFetch, viewer.scene.globe.tilesLoaded, covering));
  }

  function cover(now: boolean): void {
    if (now === covering) return;
    covering = now;
    for (const hidden of below) hidden.show = !now;
  }

  /**
   * The imagery's credit has to be readable in full, and the credit line is
   * otherwise one line cut off at the end. Let it take two smaller ones, using
   * the whole width, in the 20 px the overlay leaves free along the bottom.
   */
  function fitCredit(on: boolean): void {
    const line = viewer.bottomContainer as HTMLElement;
    line.style.whiteSpace = on ? 'normal' : '';
    line.style.maxWidth = on ? 'calc(100% - 12px)' : '';
    line.style.fontSize = on ? '8px' : '';
    line.style.lineHeight = on ? '9px' : '';
    const text = line.querySelector<HTMLElement>('.cesium-widget-credits');
    if (!text) return;
    text.style.fontSize = on ? '8px' : '';
    text.style.lineHeight = on ? '9px' : '';
    // Readable over bright desert and snow too.
    text.style.textShadow = on ? '0 0 2px #000, 0 0 3px #000' : '';
  }

  function remove(): void {
    if (layer) viewer.imageryLayers.remove(layer, true);
    layer = null;
  }

  function sync(): void {
    if (viewer.isDestroyed()) return;
    if (!demoAreas || !control.inUse) {
      remove();
    } else if (!layer || generation !== control.generation) {
      // A new layer after trouble: the old one remembers which tiles failed.
      remove();
      generation = control.generation;
      layer = new ImageryLayer(new DetailProvider(control), { show: false, ...DETAIL_LOOK });
      viewer.imageryLayers.add(layer);
      frame();
    }
    if (layer && demoAreas) {
      // On top while the network is there; under the demo areas while it is not.
      if (control.mayFetch) viewer.imageryLayers.raiseToTop(layer);
      else for (const area of demoAreas) viewer.imageryLayers.raiseToTop(area);
    }
    if (inUse !== control.inUse) {
      inUse = control.inUse;
      fitCredit(inUse);
      onUseChanged(inUse);
    }
    viewer.scene.requestRender();
  }

  viewer.scene.preRender.addEventListener(frame);
  const networkChanged = (): void => control.networkChanged();
  window.addEventListener('online', networkChanged);
  window.addEventListener('offline', networkChanged);

  return {
    setWanted: (wanted) => control.setWanted(wanted),
    attach: (areas, shading) => {
      demoAreas = areas;
      below = shading ? [...areas, shading] : areas;
      sync();
    },
    state: () => ({ inUse: control.inUse, mayFetch: control.mayFetch, showing: layer?.show ?? false }),
  };
}
