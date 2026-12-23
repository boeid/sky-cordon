/** What the overlay UI needs from the rest of the app, besides the store. */
import type { LonLat } from '../game';

/** One row of public/data/places.json, in the order given by places.meta.json. */
export type PlaceRow = readonly [
  name: string,
  asciiName: string,
  regionName: string,
  lat: number,
  lon: number,
  population: number,
  rank: number,
];

export interface TheaterLink {
  id: string;
  name: string;
  /** [lon, lat] in degrees, or the same as an object. */
  center: readonly [number, number] | Readonly<LonLat>;
  suggestedCamera: Readonly<{ lon: number; lat: number; height: number; heading?: number; pitch?: number }>;
}

export interface UiExtras {
  theaters: readonly TheaterLink[];
  attributions: readonly string[];
  places: () => Promise<readonly PlaceRow[]>;
  /**
   * The point on the ground the camera is looking at, for "Quick start here".
   * When absent it is worked out from `window.__sky.viewer.camera`.
   */
  viewCenter?: () => LonLat | null;
}
