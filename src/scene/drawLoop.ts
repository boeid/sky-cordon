/** Draws the globe when `DrawRhythm` says so, and sleeps in between instead of waking for every frame of the screen. */
import { Cartesian3, type Camera, type Viewer } from 'cesium';

import { DrawRhythm, Pace, RATE } from './drawRhythm';

/** What the game wants from the loop. Both are called with the browser's frame time. */
export interface FrameClient {
  /** Comes right before a picture is drawn, and in between up to 60 times a second while `eager`. */
  frame(time: number): void;
  /** The loop is going to sleep, or the page is hidden: the time until the next frame does not count. */
  rest(): void;
  /** The run needs more steps than pictures. */
  eager(): boolean;
}

export interface Drawing {
  readonly rhythm: DrawRhythm;
  setClient(client: FrameClient): void;
  /** While set, the camera moves by itself with the run: at the run's rate, not at the player's. */
  steered: boolean;
}

/** Metres, and radians for the directions: far less than anybody can see. */
const STILL = { position: 1e-4, direction: 1e-8 } as const;

/**
 * Answers whether the camera has moved since the last time it had. In the camera's own frame
 * of reference: following something does not count, turning around it does. Cesium works the
 * directions out afresh in every frame, so the last digits of a camera at rest go on changing.
 */
export function createCameraWatch(camera: Pick<Camera, 'position' | 'direction' | 'up'>): () => boolean {
  const position = new Cartesian3();
  const direction = new Cartesian3();
  const up = new Cartesian3();
  return () => {
    const still =
      Cartesian3.equalsEpsilon(position, camera.position, 0, STILL.position) &&
      Cartesian3.equalsEpsilon(direction, camera.direction, 0, STILL.direction) &&
      Cartesian3.equalsEpsilon(up, camera.up, 0, STILL.direction);
    if (still) return false;
    Cartesian3.clone(camera.position, position);
    Cartesian3.clone(camera.direction, direction);
    Cartesian3.clone(camera.up, up);
    return true;
  };
}

/** Takes over from Cesium's own loop, which would draw at the speed of the screen. For a viewer without `useDefaultRenderLoop`. */
export function startDrawing(viewer: Viewer): Drawing {
  const { scene, camera } = viewer;
  let request = 0;
  let timer = 0;
  let stopped = false;
  let client: FrameClient | null = null;
  const between = new Pace();
  const cameraMoved = createCameraWatch(camera);

  const ask = (): void => {
    window.clearTimeout(timer);
    timer = 0;
    if (!request && !stopped) request = requestAnimationFrame(step);
  };
  const rhythm = new DrawRhythm(() => {
    // Only a sleeping loop has to be woken; while it runs it asks for every frame itself.
    if (timer) ask();
  });
  const drawing: Drawing = {
    rhythm,
    steered: false,
    setClient: (next) => {
      client = next;
    },
  };

  function step(time: number): void {
    request = 0;
    if (stopped || viewer.isDestroyed()) return;
    if (document.hidden) {
      // `visibilitychange` starts it again.
      client?.rest();
      return;
    }
    // Asked for first: an error thrown while drawing reaches the console, and does not freeze the picture for good.
    request = requestAnimationFrame(step);
    const draw = rhythm.due(time);
    const extra = client?.eager() && between.due(time, RATE.moving);
    if (draw || extra) client?.frame(time);
    if (draw) {
      viewer.resize();
      viewer.render();
      if (cameraMoved()) {
        if (drawing.steered) rhythm.changed();
        else rhythm.moved();
      }
      // Map tiles only go on loading as pictures are drawn.
      if (!scene.globe.tilesLoaded) rhythm.changed();
    }
    const sleep = rhythm.sleep(time);
    if (sleep > 0) {
      client?.rest();
      cancelAnimationFrame(request);
      request = 0;
      timer = window.setTimeout(ask, sleep);
    }
  }

  // Cesium calls this when a picture, a shape or a label it was waiting for has arrived, and the
  // app calls it after its own changes. In a loop of our own it would have no other effect.
  scene.requestRender = () => rhythm.changed();
  // For these two Cesium only calls it after the next picture, which at rest is up to half a second away.
  scene.globe.imageryLayersUpdatedEvent.addEventListener(() => rhythm.changed());
  scene.globe.terrainProviderChanged.addEventListener(() => rhythm.changed());
  scene.renderError.addEventListener(() => {
    stopped = true;
  });

  watchInput(scene.canvas, () => rhythm.moved());
  window.addEventListener('resize', () => rhythm.changed());
  window.addEventListener('skyresume', () => rhythm.changed());
  document.addEventListener('visibilitychange', () => {
    client?.rest();
    rhythm.changed();
    ask();
  });
  ask();
  return drawing;
}

/** Calls `moved` for everything a finger or the mouse does to the map; a mouse only passing over it does nothing. */
function watchInput(canvas: HTMLCanvasElement, moved: () => void): void {
  const options = { capture: true, passive: true } as const;
  const held = new Set<number>();
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      held.add(e.pointerId);
      moved();
    },
    options,
  );
  canvas.addEventListener('wheel', moved, options);
  // On the window: a drag may leave the map.
  window.addEventListener('pointermove', (e) => held.has(e.pointerId) && moved(), options);
  const up = (e: PointerEvent): void => {
    if (held.delete(e.pointerId)) moved();
  };
  window.addEventListener('pointerup', up, options);
  window.addEventListener('pointercancel', up, options);
}
