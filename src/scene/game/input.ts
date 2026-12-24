/** Taps and clicks on the globe's canvas. Those on the HTML overlay never reach it. */
import { Cartesian2, Cartographic, Math as CesiumMath } from 'cesium';
import type { Viewer } from 'cesium';

import type { LonLat } from '../../game';
import { TapDetector } from './tap';

/** The place on the terrain under a point of the canvas, or null for the sky. */
export function pickGround(viewer: Viewer, x: number, y: number): LonLat | null {
  const { scene, camera } = viewer;
  const at = new Cartesian2(x, y);
  const ray = camera.getPickRay(at);
  const point = (ray && scene.globe.pick(ray, scene)) ?? camera.pickEllipsoid(at);
  if (!point) return null;
  const place = Cartographic.fromCartesian(point);
  return place ? { lon: CesiumMath.toDegrees(place.longitude), lat: CesiumMath.toDegrees(place.latitude) } : null;
}

/** Calls `onTap` with canvas coordinates for every tap that is not a camera drag. */
export function listenForTaps(
  canvas: HTMLCanvasElement,
  onTap: (x: number, y: number, pointerType: string) => void,
): () => void {
  const taps = new TapDetector();
  const local = (e: PointerEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const down = (e: PointerEvent): void => {
    taps.down({
      id: e.pointerId,
      ...local(e),
      time: e.timeStamp,
      type: e.pointerType,
      button: e.button,
      primary: e.isPrimary,
    });
  };
  const move = (e: PointerEvent): void => {
    const { x, y } = local(e);
    taps.move(e.pointerId, x, y);
  };
  const up = (e: PointerEvent): void => {
    const { x, y } = local(e);
    const tap = taps.up(e.pointerId, x, y, e.timeStamp);
    // A mouse released over the overlay is not a tap on the map.
    if (tap && e.target === canvas) onTap(tap.x, tap.y, tap.type);
  };
  const cancel = (e: PointerEvent): void => taps.cancel(e.pointerId);
  /**
   * A browser makes a click of every tap, where the finger was and after what the tap did. That
   * would press the button that the tap has just brought up there. The click also takes the focus
   * from a field that is being typed in, which is still wanted.
   */
  const noClick = (e: TouchEvent): void => {
    if (e.cancelable) e.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  // Capture phase: nothing on the way can swallow the events first.
  canvas.addEventListener('pointerdown', down, true);
  canvas.addEventListener('touchend', noClick);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  return () => {
    canvas.removeEventListener('pointerdown', down, true);
    canvas.removeEventListener('touchend', noClick);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
  };
}
