import { signal } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installGameHook } from '../../src/app/gameHook';
import { createGameClock } from '../../src/state';
import type { Phase, TimeScale } from '../../src/state';
import { harness } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('game hook', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
  });

  it('drives a game from quick start to report', async () => {
    const { store } = harness();
    const game = installGameHook(store);
    expect(window.__sky?.game).toBe(game);
    await game.quickStart(10, 46, 'easy', 3);
    await game.start();
    expect(game.report()).toBeNull();
    const frame = store.frame.value;
    const events = game.advance(1);
    expect(store.sim.value!.time).toBeCloseTo(1, 6);
    expect(store.frame.value).toBe(frame + 1);
    expect(store.events.value).toEqual(events);
    game.advance(100_000);
    expect(store.phase.value).toBe('report');
    expect(game.report()).toBe(store.report.value);
    expect(game.report()?.threats.drone.launched).toBe(12);
    // The clock stops soon after the last thing has happened.
    expect(store.sim.value!.time).toBeLessThan(5000);
  }, 60_000);

  it('rejects when a game cannot start', async () => {
    const game = installGameHook(harness().store);
    await expect(game.start()).rejects.toThrow('Nothing to launch');
  });
});

describe('game clock', () => {
  function clock(phase: Phase = 'run') {
    const store = { tick: vi.fn(), phase: signal(phase), timeScale: signal<TimeScale>(1), skipping: signal(false) };
    return { store, clock: createGameClock(store) };
  }

  it('ticks with the real time passed, and leaves out stalls and rests', () => {
    const { store, clock: c } = clock();
    c.frame(1000);
    c.frame(1100);
    c.frame(9000);
    c.rest();
    c.frame(20_000);
    c.frame(20_050);
    expect(store.tick.mock.calls.map((call) => call[0] as number)).toEqual([0.1, 0.25, 0.05]);
  });

  it('keeps the same time at 30 pictures a second as at 60', () => {
    for (const step of [1000 / 30, 1000 / 60, 1000 / 90]) {
      const { store, clock: c } = clock();
      for (let time = 0; time <= 10_000.5; time += step) c.frame(time);
      expect(store.tick.mock.calls.reduce((sum, call) => sum + (call[0] as number), 0)).toBeCloseTo(10, 1);
    }
  });

  it('wants more steps than pictures only for a fast run or a skip', () => {
    const { store, clock: c } = clock();
    expect(c.eager()).toBe(false);
    store.timeScale.value = 240;
    expect(c.eager()).toBe(true);
    store.timeScale.value = 0;
    expect(c.eager()).toBe(false);
    store.skipping.value = true;
    expect(c.eager()).toBe(true);
    store.phase.value = 'report';
    expect(c.eager()).toBe(false);
  });
});
