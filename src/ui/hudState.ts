import { signal } from '@preact/signals';

/** What the debug HUD shows. Plain data, so the UI layer does not depend on Cesium. */
export interface HudState {
  /** Rendered frames per second, averaged over the last sampling interval. */
  fps: number;
  /** Camera longitude and latitude in degrees, height in metres above the ellipsoid. */
  lon: number;
  lat: number;
  height: number;
  /** True when every terrain and imagery tile for the current view has loaded. */
  tilesLoaded: boolean;
  /** Tiles still waiting to load. */
  tilesPending: number;
  /** Short description of the active data sources and settings, e.g. "terrain aws - imagery basemap - medium". */
  status: string;
}

export const hudState = signal<HudState>({
  fps: 0,
  lon: 0,
  lat: 0,
  height: 0,
  tilesLoaded: false,
  tilesPending: 0,
  status: 'starting',
});
