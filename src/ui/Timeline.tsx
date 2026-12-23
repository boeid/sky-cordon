/** The strip under the top bar for going back in a run: a slider and two jumps. */
import type { TargetedEvent } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';

import type { Store } from '../state/types';
import { formatClock, shareOf } from './format';
import { useRunFrame } from './hooks';
import { createThrottle } from './throttle';

/** A drag moves the run at most this often: going back means working the run out again. */
export const SEEK_GAP_MS = 100;

const JUMPS_S = [60, 10] as const;

export function Timeline({ store }: { store: Store }) {
  useRunFrame(store, 100);
  /** Where the finger holds the slider, while it does. */
  const [drag, setDrag] = useState<number | null>(null);
  const seeking = useMemo(() => createThrottle((time: number) => store.seek(time), SEEK_GAP_MS), [store]);
  useEffect(() => () => seeking.cancel(), [seeking]);
  const sim = store.sim.value;
  if (!sim) return null;

  const reached = store.reached.peek();
  const time = drag ?? sim.time;
  /** A skip in progress would run away from where the player wants to be. */
  const stopSkip = (): void => {
    if (store.skipping.peek()) store.cancelSkip();
  };
  const release = (): void => {
    seeking.flush();
    setDrag(null);
  };

  return (
    <section class="sc-timeline sc-panel" aria-label="Timeline">
      {JUMPS_S.map((seconds) => (
        <button
          key={seconds}
          type="button"
          class="sc-btn sc-jump"
          disabled={sim.time <= 0}
          onClick={() => {
            stopSkip();
            seeking.cancel();
            setDrag(null);
            store.rewind(seconds);
          }}
        >
          Back {seconds} s
        </button>
      ))}
      <span class="sc-time-at">{formatClock(time)}</span>
      <input
        class="sc-slider"
        type="range"
        aria-label="Timeline position"
        aria-valuetext={`${formatClock(time)} of ${formatClock(reached)}`}
        min={0}
        max={reached}
        step="any"
        value={time}
        disabled={reached <= 0}
        style={{ '--sc-share': `${shareOf(time, reached) * 100}%` }}
        onInput={(e: TargetedEvent<HTMLInputElement>) => {
          const next = Number(e.currentTarget.value);
          stopSkip();
          setDrag(next);
          seeking.push(next);
        }}
        onChange={release}
        // No "change" comes when the thumb is let go where it started.
        onPointerUp={release}
        onPointerCancel={release}
        onBlur={release}
      />
      <span class="sc-time-end">{formatClock(reached)}</span>
    </section>
  );
}
