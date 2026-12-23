/**
 * Remembers that a tile server cannot be reached, so that an offline device
 * stops waiting for it. Pure: no DOM, no Cesium.
 */

import { HttpStatusError, type PixelLoader } from './terrarium';

/** True for failures that say something about the connection, not about one tile. */
export function isNetworkFailure(error: unknown): boolean {
  return !(error instanceof HttpStatusError) || error.status >= 500 || error.status === 429;
}

export class NetworkGate {
  private failures = 0;
  private closedUntil = 0;
  private readonly threshold: number;
  private readonly retryAfterMs: number;
  private readonly now: () => number;

  constructor(threshold = 2, retryAfterMs = 30_000, now: () => number = Date.now) {
    this.threshold = threshold;
    this.retryAfterMs = retryAfterMs;
    this.now = now;
  }

  /** True when requests are worth making. */
  get open(): boolean {
    return this.now() >= this.closedUntil;
  }

  /** Wraps a loader so that its outcomes are recorded here. */
  watch(load: PixelLoader): PixelLoader {
    return async (url, signal) => {
      try {
        const pixels = await load(url, signal);
        this.failures = 0;
        return pixels;
      } catch (error) {
        if (isNetworkFailure(error) && ++this.failures >= this.threshold) {
          this.closedUntil = this.now() + this.retryAfterMs;
        }
        throw error;
      }
    };
  }
}
