import { useEffect, useState } from 'preact/hooks';

import type { Store } from '../state/types';

/**
 * Re-renders the caller as the run goes on, at most every `intervalMs`: the
 * store's `frame` changes far more often than text needs to. Read `frame`,
 * `sim` contents and `events` with `peek` or directly, never `frame.value`.
 */
export function useRunFrame(store: Pick<Store, 'frame'>, intervalMs = 200): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let timer = 0;
    let last = 0;
    const update = (): void => {
      timer = 0;
      last = performance.now();
      setShown(store.frame.peek());
    };
    const stop = store.frame.subscribe(() => {
      if (timer) return;
      timer = window.setTimeout(update, Math.max(0, intervalMs - (performance.now() - last)));
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [store, intervalMs]);
  return shown;
}
