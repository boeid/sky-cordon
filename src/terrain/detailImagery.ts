/**
 * The streamed detail imagery: where it comes from, its credit, when it is worth
 * asking for, and what happens when it cannot be had. Pure: no DOM, no Cesium.
 *
 * Source: the 2016 "Sentinel-2 cloudless" mosaic by EOX (CC BY 4.0), served as
 * WMTS in the geographic (EPSG:4326) tile matrix set "WGS84": 2 x 1 tiles of
 * 256 px at level 0, about 10 m per pixel at level 13. The 2017 layer is also
 * CC BY 4.0 but has large areas with no picture (checked 23 December 2026), and
 * every layer from 2018 on is non-commercial and must not be used.
 */

import { HttpStatusError } from './terrarium';
import { isNetworkFailure } from './networkGate';

export const DETAIL_HOST = 'tiles.maps.eox.at';
export const DETAIL_LAYER = 's2cloudless';
export const DETAIL_URL_TEMPLATE = `https://${DETAIL_HOST}/wmts/1.0.0/${DETAIL_LAYER}/default/WGS84/{z}/{y}/{x}.jpg`;
export const DETAIL_TILE_SIZE = 256;
/** Deeper levels only enlarge the same pixels. */
export const DETAIL_MAX_LEVEL = 13;

export const DETAIL_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
/** The wording of the service's own description of this layer (read 23 December 2026). */
export const DETAIL_CREDIT_SENTENCE =
  'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)';
/** For the credits list, which shows plain text. The licence asks to say that the pictures were changed. */
export const DETAIL_CREDIT_TEXT = `${DETAIL_CREDIT_SENTENCE}, CC BY 4.0 (${DETAIL_LICENSE_URL}); colours modified`;
/** For the credit line on the map: the same words, with the links. */
export const DETAIL_CREDIT_HTML =
  'EOxCloudless <a href="https://cloudless.eox.at" target="_blank" rel="noopener">https://cloudless.eox.at</a> ' +
  'by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016), ' +
  `<a href="${DETAIL_LICENSE_URL}" target="_blank" rel="noopener">CC BY 4.0</a>`;

export function detailTileUrl(level: number, x: number, y: number): string {
  return DETAIL_URL_TEMPLATE.replace('{z}', String(level)).replace('{y}', String(y)).replace('{x}', String(x));
}

/**
 * The credits of the bundled data, plus the detail imagery's. That one is there offline too:
 * the tone map that ships with the game (regionTone.ts) is made from these pictures.
 */
export function creditList(bundled: readonly string[]): string[] {
  return [...new Set([...bundled.filter((text) => text !== ''), DETAIL_CREDIT_TEXT])];
}

/**
 * Camera heights, metres. Above `fadeStart` the bundled base map is about as sharp
 * as the screen, so nothing is asked for; the detail fades in on the way down and
 * is complete at `full`. Not from higher up: the service's ice is burned out and its
 * open sea has no depth, so seen from afar the bundled map looks better.
 */
export const DETAIL_HEIGHTS = { full: 1_500_000, fadeStart: 2_500_000, off: 2_800_000 } as const;

export interface DetailView {
  /** Whether the layer is on the globe at all (only then are its tiles asked for). */
  show: boolean;
  /** Its opacity, 0..1. */
  alpha: number;
}

/** `shown` is the state before: the gap between `fadeStart` and `off` stops the layer flickering on and off. */
export function detailView(cameraHeight: number, shown: boolean): DetailView {
  const { full, fadeStart, off } = DETAIL_HEIGHTS;
  const show = cameraHeight < (shown ? off : fadeStart);
  const alpha = Math.min(1, Math.max(0, (fadeStart - cameraHeight) / (fadeStart - full)));
  return { show, alpha: show ? alpha : 0 };
}

/** A new place that takes longer than this to load shows the layers below meanwhile. */
export const SLOW_LOAD_MS = 6_000;
/**
 * Complete frames in a row before the globe counts as loaded: its queue can be empty for a
 * frame between two batches. No more than two, so that the layers below are hidden again
 * by the time whenTilesLoaded reports the view.
 */
export const LOADED_FRAMES = 2;

/**
 * Told every frame whether the globe is complete; answers for how long it has not been, or null
 * when it is. A time before the present one makes the loading count from then.
 */
export function loadClock(): (loaded: boolean, now: number) => number | null {
  let since: number | null = null;
  let quiet = 0;
  return (loaded, now) => {
    quiet = loaded ? quiet + 1 : 0;
    if (!loaded) since = Math.min(since ?? now, now);
    else if (quiet >= LOADED_FRAMES) since = null;
    return since === null ? null : now - since;
  };
}

/**
 * Whether the streamed pictures hide the bundled demo areas and relief shading, so that
 * those need not be loaded, kept or drawn. It starts once a view is complete (`loadingMs`
 * null, see loadClock), and ends as soon as anything below can be seen or is needed again,
 * also when a new place is slow to load. `before` is the answer of the frame before.
 */
export function hidesLayersBelow(alpha: number, mayFetch: boolean, loadingMs: number | null, before: boolean): boolean {
  return mayFetch && alpha === 1 && (loadingMs === null || (before && loadingMs < SLOW_LOAD_MS));
}

/**
 * The setting, unless the URL said otherwise; the URL's word lasts until the
 * player changes the setting.
 */
export function detailPreference(fromUrl: boolean | null): (setting: boolean) => boolean {
  let override = fromUrl;
  let first: boolean | undefined;
  return (setting) => {
    first ??= setting;
    if (setting !== first) override = null;
    return override ?? setting;
  };
}

/** Consecutive tiles that fail to connect before the service counts as gone. */
export const FAILURE_LIMIT = 4;
/** No answer for this long while pictures are waited for: the service has gone silent without an error. */
export const SILENCE_MS = 15_000;
/** After the very first failure: often one lost request, with the player looking at the blurry map. */
export const QUICK_RETRY_MS = 3_000;
export const FIRST_RETRY_MS = 30_000;
/** Inside the Android app the page is not told when the network is back: this is the longest the sharp map then keeps the player waiting. */
export const LONGEST_RETRY_MS = 2 * 60_000;

export interface DetailSwitchDeps {
  /** Asks the service for one small tile; true when it answered properly. Must not reject. */
  probe: () => Promise<boolean>;
  /** False when the device knows it has no network. */
  online: () => boolean;
  /** Runs `run` after `ms`; returns the canceller. */
  schedule: (run: () => void, ms: number) => () => void;
  /** Called whenever `inUse`, `mayFetch` or `generation` changed. */
  changed: () => void;
}

/**
 * Decides whether the detail layer is used. Nothing is requested while it is
 * switched off or the device is offline; an unreachable service gets one small
 * request now and then, further apart each time.
 */
export class DetailSwitch {
  private wanted = false;
  private reached = false;
  private fetching = false;
  private probing = false;
  private failures = 0;
  private retryMs = FIRST_RETRY_MS;
  private failedBefore = false;
  private cancelRetry: (() => void) | null = null;
  /** The cancellers of the pictures being waited for. */
  private readonly waiting = new Set<() => void>();
  private cancelSilence: (() => void) | null = null;
  private away = false;
  /** Answers to probes of an earlier round are ignored. */
  private round = 0;
  private reloads = 0;
  private reported = '';

  constructor(private readonly deps: DetailSwitchDeps) {
    this.reported = this.describe();
  }

  /** The layer belongs on the globe (and its credit in the list). Stays true if the network drops later. */
  get inUse(): boolean {
    return this.wanted && this.reached;
  }

  /** Tiles may be asked for. */
  get mayFetch(): boolean {
    return this.wanted && this.fetching;
  }

  /** Goes up when the service came back after trouble: tiles that failed should be asked for again. */
  get generation(): number {
    return this.reloads;
  }

  setWanted(wanted: boolean): void {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    this.rest();
    this.retryMs = FIRST_RETRY_MS;
    if (wanted) this.tryNow();
    this.report();
  }

  /** The device went online or offline. */
  networkChanged(): void {
    if (!this.wanted) return;
    this.rest();
    this.retryMs = FIRST_RETRY_MS;
    this.tryNow();
    this.report();
  }

  /**
   * The app left the screen or came back to it. Away from it a phone may hold up answers and
   * timers, which is no silence; back on it the player should not have to wait for the next retry.
   */
  screenChanged(visible: boolean): void {
    this.away = !visible;
    if (!visible) this.stopAwaiting();
    else if (this.fetching) this.answered();
    else if (this.wanted && !this.probing) {
      this.cancelRetry?.();
      this.cancelRetry = null;
      this.tryNow();
    }
  }

  /**
   * A picture is being waited for; `cancel` really stops its request. Call the result
   * when the wait is over, however it ended.
   */
  tileAsked(cancel: () => void): () => void {
    const picture = (): void => cancel();
    this.waiting.add(picture);
    if (this.waiting.size === 1) this.awaitAnswer();
    return () => {
      if (this.waiting.delete(picture) && this.waiting.size === 0) this.stopAwaiting();
    };
  }

  tileLoaded(): void {
    this.answered();
    this.failures = 0;
    // Only a tile that arrives shortens the wait again: a probe can succeed while tiles fail.
    this.retryMs = FIRST_RETRY_MS;
  }

  tileFailed(error: unknown): void {
    // An error page is an answer too.
    if (error instanceof HttpStatusError) this.answered();
    // A tile the server simply does not have says nothing about the connection.
    if (!this.mayFetch || (error instanceof HttpStatusError && !isNetworkFailure(error))) return;
    if (++this.failures < FAILURE_LIMIT) return;
    this.giveUp();
  }

  dispose(): void {
    this.wanted = false;
    this.rest();
  }

  /** The service counts as gone: stop, and try again later. */
  private giveUp(): void {
    this.rest();
    this.retryLater();
    this.report();
  }

  /**
   * Counted from the service's last answer, not from when one picture was asked for:
   * on a slow network pictures still trickle in, one after the other.
   */
  private awaitAnswer(): void {
    this.stopAwaiting();
    if (this.away) return;
    this.cancelSilence = this.deps.schedule(() => {
      this.cancelSilence = null;
      this.giveUp();
    }, SILENCE_MS);
  }

  private answered(): void {
    if (this.waiting.size > 0) this.awaitAnswer();
  }

  private stopAwaiting(): void {
    this.cancelSilence?.();
    this.cancelSilence = null;
  }

  /** Stops fetching, cancels what is open and forgets pending retries and probes. */
  private rest(): void {
    const open = [...this.waiting];
    this.waiting.clear();
    this.stopAwaiting();
    for (const cancel of open) cancel();
    this.round++;
    this.probing = false;
    this.fetching = false;
    this.failures = 0;
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private tryNow(): void {
    if (!this.deps.online() || this.probing) return;
    this.probing = true;
    const round = this.round;
    void this.deps.probe().then((ok) => {
      if (round !== this.round) return;
      this.probing = false;
      if (ok) {
        if (this.reached) this.reloads++;
        this.reached = true;
        this.fetching = true;
        this.report();
      } else {
        this.retryLater(true);
      }
    });
  }

  /** `probe`: a test request failed, which the first time of all is tried again soon. */
  private retryLater(probe = false): void {
    const quick = probe && !this.failedBefore;
    this.failedBefore = true;
    const wait = quick ? QUICK_RETRY_MS : this.retryMs;
    if (!quick) this.retryMs = Math.min(LONGEST_RETRY_MS, wait * 2);
    this.cancelRetry = this.deps.schedule(() => {
      this.cancelRetry = null;
      this.tryNow();
    }, wait);
  }

  private describe(): string {
    return `${this.inUse} ${this.mayFetch} ${this.generation}`;
  }

  private report(): void {
    const now = this.describe();
    if (now === this.reported) return;
    this.reported = now;
    this.deps.changed();
  }
}
