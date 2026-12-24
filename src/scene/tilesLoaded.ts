import type { Scene } from 'cesium';

/** Consecutive rendered frames with an empty tile queue before the globe counts as loaded. */
const STABLE_FRAMES = 3;

/**
 * Resolves `true` once all terrain and imagery tiles for the current view have
 * loaded and been drawn, or `false` if that does not happen within `timeoutMs`.
 *
 * The check runs after each rendered frame and needs a few quiet frames in a
 * row, because the tile queue is also empty before a new view has been
 * evaluated for the first time.
 */
export function whenTilesLoaded(scene: Scene, timeoutMs = 30_000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const deadline = performance.now() + timeoutMs;
    let quietFrames = 0;

    const finish = (loaded: boolean): void => {
      removeListener();
      window.clearTimeout(watchdog);
      resolve(loaded);
    };

    const removeListener = scene.postRender.addEventListener(() => {
      quietFrames = scene.globe.tilesLoaded ? quietFrames + 1 : 0;
      if (quietFrames >= STABLE_FRAMES) {
        finish(true);
      } else if (performance.now() > deadline) {
        finish(false);
      } else {
        // At rest the globe is drawn only twice a second.
        scene.requestRender();
      }
    });
    // Covers the case where no frames are rendered at all (hidden tab, stopped render loop).
    const watchdog = window.setTimeout(() => finish(false), timeoutMs + 500);

    scene.requestRender();
  });
}
