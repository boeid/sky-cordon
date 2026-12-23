import { Math as CesiumMath, type Viewer } from 'cesium';

import { hudState } from '../ui/hudState';

const SAMPLE_INTERVAL_MS = 500;

/**
 * Samples the viewer twice a second and publishes the result to the HUD signal.
 * @param describe Returns the status line (active data sources and settings).
 * @returns A function that stops the feed.
 */
export function startHudFeed(viewer: Viewer, describe: () => string): () => void {
  const { scene, camera } = viewer;
  let frames = 0;
  let windowStart = performance.now();
  let tilesPending = 0;

  const removeProgressListener = scene.globe.tileLoadProgressEvent.addEventListener((queueLength: number) => {
    tilesPending = queueLength;
  });
  const removeRenderListener = scene.postRender.addEventListener(() => {
    frames++;
    const now = performance.now();
    const elapsed = now - windowStart;
    if (elapsed < SAMPLE_INTERVAL_MS) {
      return;
    }
    const position = camera.positionCartographic;
    hudState.value = {
      fps: (frames * 1000) / elapsed,
      lon: CesiumMath.toDegrees(position.longitude),
      lat: CesiumMath.toDegrees(position.latitude),
      height: position.height,
      tilesLoaded: scene.globe.tilesLoaded,
      tilesPending,
      status: describe(),
    };
    frames = 0;
    windowStart = now;
  });

  return () => {
    removeProgressListener();
    removeRenderListener();
  };
}
