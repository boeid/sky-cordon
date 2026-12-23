/** Drives `store.tick` from the browser's frame clock. Kept apart so the store needs no DOM. */
import type { Store } from './types';

/** A longer gap than this (a stall, or a very slow device) is not caught up. */
const MAX_FRAME_S = 0.25;

/** Calls `store.tick` every frame with the real time passed; rests while the page is hidden. Returns a stop function. */
export function startGameLoop(store: Pick<Store, 'tick'>): () => void {
  let last: number | null = null;
  let request = 0;
  const step = (time: number): void => {
    request = requestAnimationFrame(step);
    if (document.hidden) {
      last = null;
      return;
    }
    const elapsed = last === null ? 0 : Math.min((time - last) / 1000, MAX_FRAME_S);
    last = time;
    if (elapsed > 0) store.tick(elapsed);
  };
  const forget = (): void => {
    last = null;
  };
  document.addEventListener('visibilitychange', forget);
  request = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(request);
    document.removeEventListener('visibilitychange', forget);
  };
}
