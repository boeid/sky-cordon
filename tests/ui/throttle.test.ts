import { describe, expect, it } from 'vitest';

import { createThrottle } from '../../src/ui/throttle';
import type { Timers } from '../../src/ui/throttle';

/** A clock that moves only when told to. */
function fakeClock() {
  let time = 0;
  let nextId = 0;
  const waiting = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    now: () => time,
    set: (fn, ms) => {
      waiting.set(++nextId, { at: time + ms, fn });
      return nextId;
    },
    clear: (id) => void waiting.delete(id),
  };
  return {
    timers,
    pending: () => waiting.size,
    /** Time that the work itself takes. */
    spend: (ms: number) => {
      time += ms;
    },
    pass(ms: number) {
      const end = time + ms;
      for (;;) {
        const due = [...waiting].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        waiting.delete(due[0]);
        time = Math.max(time, due[1].at);
        due[1].fn();
      }
      time = end;
    },
  };
}

describe('the slider throttle', () => {
  it('runs the first value at once, then only the newest one after the gap', () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const throttle = createThrottle<number>((v) => seen.push(v), 100, clock.timers);
    throttle.push(1);
    throttle.push(2);
    clock.pass(40);
    throttle.push(3);
    expect(seen).toEqual([1]);
    clock.pass(60);
    expect(seen).toEqual([1, 3]);
    clock.pass(1000);
    expect(seen).toEqual([1, 3]);
    throttle.push(4);
    expect(seen).toEqual([1, 3, 4]);
  });

  it('keeps going through a long drag, at most once per gap', () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const throttle = createThrottle<number>((v) => seen.push(v), 100, clock.timers);
    for (let i = 0; i < 100; i++) {
      throttle.push(i);
      clock.pass(10);
    }
    clock.pass(100);
    expect(seen.length).toBeGreaterThanOrEqual(10);
    expect(seen.length).toBeLessThanOrEqual(12);
    expect(seen.at(-1)).toBe(99);
  });

  it('pauses as long as a slow run took, so the screen can be drawn', () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const throttle = createThrottle<number>(
      (v) => {
        seen.push(v);
        clock.spend(400);
      },
      100,
      clock.timers,
    );
    throttle.push(1);
    throttle.push(2);
    clock.pass(399);
    expect(seen).toEqual([1]);
    clock.pass(1);
    expect(seen).toEqual([1, 2]);
  });

  it('runs the waiting value when the drag ends, and nothing after a cancel', () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const throttle = createThrottle<number>((v) => seen.push(v), 100, clock.timers);
    throttle.push(1);
    throttle.push(2);
    throttle.flush();
    expect(seen).toEqual([1, 2]);
    expect(clock.pending()).toBe(0);
    throttle.flush();
    expect(seen).toEqual([1, 2]);
    throttle.push(3);
    throttle.cancel();
    clock.pass(1000);
    expect(seen).toEqual([1, 2]);
    expect(clock.pending()).toBe(0);
  });
});
