import { describe, expect, it } from 'vitest';

import { AFTER_CHANGE_MS, AFTER_CHANGE_PICTURES, AFTER_MOVE_MS, DrawRhythm, Pace } from '../src/scene/drawRhythm';

/** The times a screen of `hertz` shows a picture, from `from` to `to` (ms). */
function* screen(hertz: number, from: number, to: number): Generator<number> {
  for (let i = 0; from + (i * 1000) / hertz < to; i++) yield from + (i * 1000) / hertz;
}

/** How many pictures are drawn; `before` runs ahead of each frame of the screen. */
function drawn(rhythm: DrawRhythm, hertz: number, from: number, to: number, before?: () => void): number {
  let count = 0;
  for (const time of screen(hertz, from, to)) {
    before?.();
    if (rhythm.due(time)) count++;
  }
  return count;
}

const quiet = (): DrawRhythm => new DrawRhythm(() => undefined);

describe('drawing rhythm', () => {
  for (const hertz of [60, 75, 90, 120, 144]) {
    it(`on a ${hertz} Hz screen: at most 60 while the map moves, 30 in a run, 2 at rest`, () => {
      const near = (count: number, rate: number): void => {
        expect(count).toBeLessThanOrEqual(rate * 10 + 1);
        expect(count).toBeGreaterThanOrEqual(rate * 10 - 1);
      };
      const moving = quiet();
      near(drawn(moving, hertz, 0, 10_000, () => moving.moved()), 60);
      const run = quiet();
      run.playing = 30;
      near(drawn(run, hertz, 0, 10_000), 30);
      const best = quiet();
      best.playing = 60;
      near(drawn(best, hertz, 0, 10_000), 60);
      const busy = quiet();
      near(drawn(busy, hertz, 0, 10_000, () => busy.changed()), 30);
      near(drawn(quiet(), hertz, 0, 10_000), 2);
    });
  }

  it('draws every frame of a screen that is a little slower than 60, or uneven', () => {
    const pace = new Pace();
    expect([...screen(59.94, 0, 60_000)].every((time) => pace.due(time, 60))).toBe(true);
    const uneven = new Pace();
    expect([...screen(60, 0, 10_000)].every((time, i) => uneven.due(time + (i % 2) * 1.5, 60))).toBe(true);
  });

  it('does not catch up on pictures missed in a stall', () => {
    const pace = new Pace();
    expect(pace.due(0, 30)).toBe(true);
    const after = [...screen(120, 5000, 6000)].filter((time) => pace.due(time, 30)).length;
    expect(after).toBeLessThanOrEqual(31);
  });

  it('goes on for a second after a change, then rests', () => {
    const rhythm = quiet();
    expect(rhythm.rate(0)).toBe(2);
    rhythm.changed();
    expect(drawn(rhythm, 60, 100, 100 + AFTER_CHANGE_MS)).toBeGreaterThanOrEqual(29);
    expect(rhythm.rate(99 + AFTER_CHANGE_MS)).toBe(30);
    expect(rhythm.rate(100 + AFTER_CHANGE_MS)).toBe(2);
  });

  it('draws some pictures in a row after a change also when the first of them takes long', () => {
    const rhythm = quiet();
    rhythm.changed();
    expect(rhythm.due(0)).toBe(true);
    const times = [...screen(60, 1500, 1800)].filter((time) => rhythm.due(time));
    expect(times).toHaveLength(AFTER_CHANGE_PICTURES - 1);
    expect(rhythm.rate(1800)).toBe(2);
  });

  it('follows a movement at once, and lets the picture settle after it', () => {
    const rhythm = quiet();
    rhythm.playing = 30;
    expect(rhythm.rate(0)).toBe(30);
    rhythm.moved();
    expect(rhythm.rate(10)).toBe(60);
    rhythm.playing = 0;
    expect(drawn(rhythm, 60, 10, 10 + AFTER_MOVE_MS)).toBe(15);
    expect(rhythm.rate(10 + AFTER_MOVE_MS)).toBe(30);
    expect(rhythm.rate(10 + AFTER_CHANGE_MS)).toBe(2);
  });

  it('draws in the very next frame of the screen after a change', () => {
    const rhythm = quiet();
    expect(rhythm.due(0)).toBe(true);
    expect(rhythm.due(100)).toBe(false);
    rhythm.changed();
    expect(rhythm.due(108)).toBe(true);
  });

  it('lets the loop sleep only at rest, until the next picture, and wakes it for every announcement', () => {
    let woken = 0;
    const rhythm = new DrawRhythm(() => woken++);
    expect(rhythm.due(0)).toBe(true);
    const first = rhythm.sleep(0);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(500);
    expect(rhythm.due(first)).toBe(true);
    expect(rhythm.sleep(first)).toBeCloseTo(500, 6);
    rhythm.changed();
    rhythm.moved();
    expect(woken).toBe(2);
    expect(rhythm.sleep(600)).toBe(0);
  });
});
