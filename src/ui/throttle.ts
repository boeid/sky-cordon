/** Rate limit for a control that is dragged, such as the timeline slider. Pure apart from the clock it is given. */

export interface Timers {
  /** Milliseconds, from any steady clock. */
  now(): number;
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
}

export interface Throttle<T> {
  /** Runs at once when the last run is long enough ago; otherwise the newest value runs a little later. */
  push(value: T): void;
  /** Runs the waiting value now. */
  flush(): void;
  /** Drops the waiting value. */
  cancel(): void;
}

const browserTimers: Timers = {
  now: () => performance.now(),
  set: (fn, ms) => window.setTimeout(fn, ms),
  clear: (id) => window.clearTimeout(id),
};

/**
 * Calls `run` at most once per `gapMs`, always ending on the newest value. A run
 * that itself takes longer than the gap is followed by a pause as long as it
 * took, so that the screen still gets drawn in between.
 */
export function createThrottle<T>(run: (value: T) => void, gapMs: number, timers: Timers = browserTimers): Throttle<T> {
  let waiting: { value: T } | null = null;
  let timer: number | null = null;
  let readyAt = Number.NEGATIVE_INFINITY;

  const stopTimer = (): void => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const fire = (): void => {
    stopTimer();
    if (!waiting) return;
    const { value } = waiting;
    waiting = null;
    const before = timers.now();
    run(value);
    const after = timers.now();
    readyAt = after + Math.max(gapMs, after - before);
  };

  return {
    push(value) {
      waiting = { value };
      if (timer !== null) return;
      const wait = readyAt - timers.now();
      if (wait <= 0) fire();
      else timer = timers.set(fire, wait);
    },
    flush: fire,
    cancel() {
      waiting = null;
      stopTimer();
    },
  };
}
