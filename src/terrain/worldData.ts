/**
 * What the world is made of, for the rest of the app. Filled in during start-up
 * (before `window.__sky.ready` resolves).
 */

import { signal } from '@preact/signals';

export interface TheaterSummary {
  id: string;
  name: string;
  /** [west, south, east, north], degrees. */
  bbox: readonly [number, number, number, number];
  /** [lon, lat], degrees. */
  center: readonly [number, number];
  /** A good opening view: degrees, height in metres. */
  suggestedCamera: Readonly<{ lon: number; lat: number; height: number; heading: number; pitch: number }>;
  attribution: string;
}

/** The theaters that are available. */
export const theaters = signal<readonly TheaterSummary[]>([]);

/** Attribution text of every data source in use, for the credits screen. */
export const attributions = signal<readonly string[]>([]);
