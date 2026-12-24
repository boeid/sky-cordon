/** When a battery's launchers are drawn, and how solid. No Cesium import. */
import { STAND_RING_M } from '../../game';

/**
 * Pixels put on a tap's distance to a launcher, as in `PickCandidate.bias`: next to a unit's own
 * symbol the unit is meant, next to an interceptor that is just leaving it the battery is.
 */
export const STAND_TAP_BIAS = -6;

/** From the middle of the battery's symbol, clear of its name too, CSS px: from here on a launcher's own shows, and at the second it is solid. */
const SHOW_PX = 34;
const SOLID_PX = 46;

/**
 * How solid a launcher's symbol is, 0 to 1, this many pixels from its battery's. It fades, so that
 * it cannot flicker. One that stands nearer than the ring, `awayM` from the battery, shows
 * together with those on it.
 */
export function standOpacity(px: number, awayM: number): number {
  const onRing = (px * STAND_RING_M) / Math.max(1, awayM);
  return Math.min(1, Math.max(0, (onRing - SHOW_PX) / (SOLID_PX - SHOW_PX)));
}

/** The name written under a unit: where its middle and its top are on the screen, and half its width. CSS px. */
export interface NameBox {
  x: number;
  top: number;
  half: number;
}

const NAME_HEIGHT_PX = 15;
/** Half a launcher's symbol. */
const REACH_PX = 8;
/** Its corners are empty: over the edge of the name by this much it hides nothing. */
const CORNER_PX = 4;
const UNDER_NAME = 0.3;

/** Less solid behind a name, so that the name can be read. `x` and `y` are where the launcher is on the screen. */
export function nameFade(x: number, y: number, names: readonly NameBox[]): number {
  let clear = 1;
  for (const { x: middle, top, half } of names) {
    const beside = Math.abs(x - middle) - half + CORNER_PX;
    const over = Math.abs(y - top - NAME_HEIGHT_PX / 2) - NAME_HEIGHT_PX / 2 + CORNER_PX;
    clear = Math.min(clear, Math.max(0, Math.max(beside, over) / REACH_PX));
  }
  return UNDER_NAME + (1 - UNDER_NAME) * clear;
}

/** The edges of the picture are drawn larger than its middle, by up to about this much. */
const EDGE = 1.5;

/** From this far away no launcher can stand clear of its battery. `pxPerRadian` is the view's scale at its middle. */
export function showDistance(pxPerRadian: number): number {
  return STAND_RING_M * (1 + (EDGE * pxPerRadian) / SHOW_PX);
}
