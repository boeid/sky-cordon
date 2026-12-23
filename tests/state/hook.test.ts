import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installGameHook } from '../../src/app/gameHook';
import { startGameLoop } from '../../src/state';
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

describe('game loop', () => {
  it('ticks with the real time passed and rests while hidden', () => {
    const frames: ((time: number) => void)[] = [];
    const page = { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const cancel = vi.fn();
    vi.stubGlobal('document', page);
    vi.stubGlobal('requestAnimationFrame', (f: (time: number) => void) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const tick = vi.fn();
    const stop = startGameLoop({ tick });
    const frame = (time: number): void => frames.shift()!(time);
    frame(1000);
    frame(1100);
    frame(9000);
    page.hidden = true;
    frame(9100);
    page.hidden = false;
    frame(20_000);
    frame(20_050);
    expect(tick.mock.calls.map((c) => c[0] as number)).toEqual([0.1, 0.25, 0.05]);
    stop();
    expect(cancel).toHaveBeenCalled();
    expect(page.removeEventListener).toHaveBeenCalled();
  });
});
