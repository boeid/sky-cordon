import { Cartesian3, Event as CesiumEvent, type Viewer } from 'cesium';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDrawing, type Drawing } from '../src/scene/drawLoop';

const FRAME_MS = 1000 / 60;

/** A page and a globe that do nothing but count pictures, on a clock of their own. */
function stage() {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const pictures: number[] = [];
  /** Called while a picture is drawn, and the time that long pictures have taken. */
  const during = { run: (): void => undefined, lostMs: 0 };
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) =>
    setTimeout(() => run(performance.now() + during.lostMs), FRAME_MS),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  const globe = { tilesLoaded: true, imageryLayersUpdatedEvent: new CesiumEvent(), terrainProviderChanged: new CesiumEvent() };
  const scene = { globe, canvas: new EventTarget(), renderError: new CesiumEvent(), requestRender: () => undefined };
  const camera = { position: new Cartesian3(7e6, 0, 0), direction: new Cartesian3(-1, 0, 0), up: new Cartesian3(0, 0, 1) };
  const viewer = {
    scene,
    camera,
    isDestroyed: () => false,
    resize: () => undefined,
    render: () => {
      pictures.push(performance.now());
      during.run();
    },
  };
  const drawing: Drawing = startDrawing(viewer as unknown as Viewer);
  return { page, pictures, during, globe, scene, camera, drawing };
}

/** Pictures drawn within a few frames of the screen from now. */
function soon(pictures: readonly number[]): number {
  const before = pictures.length;
  vi.advanceTimersByTime(3 * FRAME_MS);
  return pictures.length - before;
}

describe('the loop that draws', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('wakes from its rest for whatever can change the globe', () => {
    const { page, pictures, globe, scene } = stage();
    const causes: Record<string, () => void> = {
      'a change of the app': () => scene.requestRender(),
      'a new map layer': () => globe.imageryLayersUpdatedEvent.raiseEvent(),
      'new terrain': () => globe.terrainProviderChanged.raiseEvent(),
      'a finger': () => scene.canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 1 })),
      'the wheel': () => scene.canvas.dispatchEvent(new Event('wheel')),
      'a turned phone': () => window.dispatchEvent(new Event('resize')),
      'coming back': () => page.dispatchEvent(new Event('visibilitychange')),
    };
    for (const [what, cause] of Object.entries(causes)) {
      vi.advanceTimersByTime(4000);
      // Just after a picture: the next one would come in half a second.
      const count = pictures.length;
      while (pictures.length === count) vi.advanceTimersByTime(1);
      vi.advanceTimersByTime(20);
      expect(soon(pictures), 'at rest').toBe(0);
      cause();
      expect(soon(pictures), what).toBeGreaterThan(0);
    }
  });

  it('goes on at once with a flight whose first picture took longer than a second', () => {
    const { pictures, during, camera, scene } = stage();
    vi.advanceTimersByTime(4000);
    during.run = () => {
      // The flight is asked for while this picture is drawn, starts with the next and then moves the camera.
      during.lostMs += 1500;
      during.run = () => {
        during.run = () => {
          camera.position.x += 1000;
        };
      };
    };
    scene.requestRender();
    vi.advanceTimersByTime(FRAME_MS);
    const first = pictures.length;
    vi.advanceTimersByTime(300);
    expect(pictures.length - first).toBeGreaterThan(10);
  });

  it('draws nothing while the page is hidden', () => {
    const { page, pictures, scene } = stage();
    vi.advanceTimersByTime(3000);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    const before = pictures.length;
    scene.requestRender();
    vi.advanceTimersByTime(5000);
    expect(pictures.length).toBe(before);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(soon(pictures)).toBeGreaterThan(0);
  });
});
