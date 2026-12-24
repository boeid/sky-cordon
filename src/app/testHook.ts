import type { Viewer } from 'cesium';

import type { DetailState } from '../scene/detailImagery';
import type { Drawing } from '../scene/drawLoop';
import type { BaseImagerySource } from '../scene/imagery';
import type { CameraView, Quality, TerrainMode } from './params';

/** Which data sources ended up active. Filled in before `ready` resolves. */
export interface ActiveSources {
  imagery: BaseImagerySource | 'pending';
  terrain: TerrainMode | 'pending';
  quality: Quality;
}

/**
 * The hook that automated tests and the capture harness drive, published as `window.__sky`.
 *
 *   await window.__sky.ready;
 *   window.__sky.setCamera({ lon: 10, lat: 46.5, height: 30000, heading: 0, pitch: -25, roll: 0 });
 *   const loaded = await window.__sky.whenTilesLoaded(60000);
 */
export interface SkyTestHook {
  /** Resolves when imagery and terrain are attached and the first view is set; rejects if start-up fails. */
  ready: Promise<void>;
  viewer: Viewer;
  /** When the globe is drawn. `viewer.scene.requestRender()` asks for pictures for the next second. */
  drawing: Drawing;
  /** Moves the camera instantly. Degrees and metres; omitted fields keep their current value. */
  setCamera(view: Partial<CameraView>): void;
  /** Resolves true when every tile for the current view is loaded and drawn, false after `timeoutMs` (default 30 s). */
  whenTilesLoaded(timeoutMs?: number): Promise<boolean>;
  sources: ActiveSources;
  /** The player's "online imagery" setting changed (a `detail` URL parameter wins until it does). */
  setOnlineImagery(setting: boolean): void;
  /** The streamed detail imagery right now. */
  detailState(): DetailState;
}
