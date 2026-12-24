/**
 * The streamed detail imagery on the globe: the whole world sharp while the
 * device is online. It lies over every bundled layer, so that online there is
 * one look everywhere; offline, or switched off, the bundled maps are untouched.
 * If the connection goes while the game runs, what has been streamed stays, but
 * moves under the demo areas: their 10 m pictures are on the device.
 * While it hides them completely, the demo areas and the relief shading are switched
 * off: the globe would otherwise go on loading, keeping and drawing them. A new place
 * that is slow to load gets them back meanwhile, the demo areas on top.
 */
import {
  Credit,
  GeographicTilingScheme,
  ImageryLayer,
  Request,
  RequestState,
  Resource,
  UrlTemplateImageryProvider,
  type ImageryTypes,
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
  loadClock,
  SLOW_LOAD_MS,
} from '../terrain/detailImagery';
import { isNetworkFailure } from '../terrain/networkGate';
import type { TileIndex } from '../terrain/regionTone';
import { HttpStatusError } from '../terrain/terrarium';
import { createRetoucher, type Retoucher } from './retoucher';

const PROBE_TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 700;
/** Lighter and more colourful than the source: as bright as the base map it takes over from (compared in pictures). */
const DETAIL_LOOK = { gamma: 1.3, saturation: 1.2 } as const;
/** Which regions the service shows over-exposed or hazy, and what their ground really looks like. */
const TONE_MAP_URL = 'basemap/tone.png';

/**
 * Cesium's own way to drop a request (not in its type declarations): at the next frame the
 * connection is closed, the request slot freed and the tile's picture marked to be asked for again.
 */
function cancelRequest(request: Request): void {
  (request as Request & { cancel(): void }).cancel();
}

/** Has its pictures retouched, reports how its requests went, and makes none when the switch says so. */
class DetailProvider extends UrlTemplateImageryProvider {
  constructor(
    private readonly control: DetailSwitch,
    private readonly retoucher: Retoucher,
  ) {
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
    // Without a listener Cesium writes every failed tile to the console.
    this.errorEvent.addEventListener(() => undefined);
  }

  override requestImage(x: number, y: number, level: number, request = new Request()): Promise<ImageryTypes> | undefined {
    // A failed tile: Cesium draws what it has of the levels above, down to the bundled map.
    if (!this.control.mayFetch) return Promise.reject(new Error('detail imagery is not being fetched'));
    const url = detailTileUrl(level, x, y);
    let current = request;
    const loading = this.withRetry(url, { x, y, level }, request, (again) => (current = again));
    // Undefined: too many requests are open, and Cesium asks again later.
    if (!loading) return undefined;
    const over = this.control.tileAsked(() => cancelRequest(current));
    return this.report(url, request, loading.finally(over));
  }

  /**
   * Asks once more for a picture lost on the way, as happens on a mobile network: Cesium
   * would not, and the place would stay blurry for as long as its tile is kept.
   */
  private withRetry(
    url: string,
    tile: TileIndex,
    request: Request,
    retrying: (again: Request) => void,
  ): Promise<ImageryTypes> | undefined {
    // Resource keeps Cesium's request throttling. Undefined means Cesium should ask again later.
    const load = (by: Request): Promise<ImageryTypes> | undefined =>
      new Resource({ url, request: by }).fetchBlob()?.then((picture) => this.retoucher.retouch(picture, tile));
    // A cross-origin CORS request without credentials, as the service allows for any origin.
    return load(request)?.catch(async (error: unknown) => {
      if (request.state === RequestState.CANCELLED || !isNetworkFailure(tileProblem(error, url))) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      const second = new Request();
      retrying(second);
      const again = this.control.mayFetch ? load(second) : undefined;
      if (!again) throw error;
      return again;
    });
  }

  private report(url: string, request: Request, loading: Promise<ImageryTypes>): Promise<ImageryTypes> {
    return loading.then(
      (image) => {
        this.control.tileLoaded();
        return image;
      },
      (error: unknown) => {
        // Cancelled by Cesium because the tile is no longer wanted: not a failure.
        if (request.state !== RequestState.CANCELLED) this.control.tileFailed(tileProblem(error, url));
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

async function loadToneMap(): Promise<Blob> {
  const response = await fetch(TONE_MAP_URL);
  if (!response.ok) throw new HttpStatusError(response.status, TONE_MAP_URL);
  return response.blob();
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

export function createDetailImagery(viewer: Viewer): DetailImagery {
  let layer: ImageryLayer | null = null;
  let generation = 0;
  let demoAreas: readonly ImageryLayer[] | null = null;
  let inUse = false;
  /** Bundled layers the streamed pictures hide completely: not drawn, loaded or kept while they do. */
  let below: readonly ImageryLayer[] = [];
  let covering = false;
  const loadingFor = loadClock();
  let slow = false;
  /** Whether the demo areas have been put over the streamed layer. */
  let areasOnTop = false;

  const schedule = (run: () => void, ms: number): (() => void) => {
    const timer = window.setTimeout(run, ms);
    return () => window.clearTimeout(timer);
  };

  /** Started when the service is first asked: without the sharp map nobody needs it. */
  let retoucher: Retoucher | undefined;
  const theRetoucher = (): Retoucher =>
    (retoucher ??= createRetoucher({
      startWorker: () => new Worker(new URL('./retouch.worker.ts', import.meta.url), { type: 'module' }),
      toneMap: loadToneMap,
      look: DETAIL_LOOK,
      schedule,
    }));

  const control = new DetailSwitch({
    // No picture is asked for before it can be retouched.
    probe: () => theRetoucher().ready.then(probeService),
    online: () => navigator.onLine !== false,
    schedule,
    changed: sync,
  });

  /** Height decides whether anything is asked for at all, and how strongly it shows. */
  function frame(): void {
    const loadingMs = loadingFor(viewer.scene.globe.tilesLoaded, performance.now());
    slow = loadingMs !== null && loadingMs >= SLOW_LOAD_MS;
    if (!layer) return cover(false);
    const view = detailView(viewer.camera.positionCartographic.height, layer.show);
    if (layer.show !== view.show) layer.show = view.show;
    layer.alpha = view.alpha;
    cover(hidesLayersBelow(view.alpha, control.mayFetch, loadingMs, covering));
    order();
  }

  /**
   * The streamed layer is on top while its pictures arrive. The demo areas go over it while
   * the network is gone, and while a new place is slow to load: their pictures are on the
   * device, and an enlarged streamed one from far above would otherwise cover them.
   */
  function order(): void {
    const under = !control.mayFetch || slow;
    if (!layer || !demoAreas || under === areasOnTop) return;
    areasOnTop = under;
    if (under) for (const area of demoAreas) viewer.imageryLayers.raiseToTop(area);
    else viewer.imageryLayers.raiseToTop(layer);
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
      layer = new ImageryLayer(new DetailProvider(control, theRetoucher()), { show: false, ...DETAIL_LOOK });
      viewer.imageryLayers.add(layer);
      areasOnTop = false;
      // Its pictures are yet to come: taken as a slow place, so that the demo areas stay in
      // front until they are there. The next frame shows the layer; setting it up here would
      // count the globe's "complete" from before the layer as a frame.
      loadingFor(false, performance.now() - SLOW_LOAD_MS);
    }
    order();
    if (inUse !== control.inUse) {
      inUse = control.inUse;
      fitCredit(inUse);
    }
    viewer.scene.requestRender();
  }

  viewer.scene.preRender.addEventListener(frame);
  const networkChanged = (): void => control.networkChanged();
  window.addEventListener('online', networkChanged);
  window.addEventListener('offline', networkChanged);
  document.addEventListener('visibilitychange', () => control.screenChanged(!document.hidden));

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
