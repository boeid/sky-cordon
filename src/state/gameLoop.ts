/** Drives `store.tick` from the frames of the loop that draws. Kept apart so the store needs no clock of its own. */
import type { Store } from './types';

/** A longer gap than this (a stall, or a very slow device) is not caught up. */
const MAX_FRAME_S = 0.25;
/** From this speed on a run wants its steps in small portions: one `tick` may only take so long. */
const EAGER_SCALE = 16;

export interface GameClock {
  /** Calls `store.tick` with the real time passed since the last frame. `time` in milliseconds. */
  frame(time: number): void;
  /** The time until the next frame does not count: nothing was running, or nobody was looking. */
  rest(): void;
  /** Whether `frame` should come more often than there is something to draw. */
  eager(): boolean;
}

export function createGameClock(store: Pick<Store, 'tick' | 'phase' | 'timeScale' | 'skipping'>): GameClock {
  let last: number | null = null;
  return {
    frame(time) {
      const elapsed = last === null ? 0 : Math.min((time - last) / 1000, MAX_FRAME_S);
      last = time;
      if (elapsed > 0) store.tick(elapsed);
    },
    rest() {
      last = null;
    },
    eager: () => store.phase.peek() === 'run' && (store.skipping.peek() || store.timeScale.peek() >= EAGER_SCALE),
  };
}
