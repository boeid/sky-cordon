import { describe, expect, it } from 'vitest';

import type { SimEvent } from '../../src/game';
import { SKIP_BUDGET_MS } from '../../src/state';
import type { Store, StoreDeps } from '../../src/state';
import { HOME, at, harness } from './helpers';

const STEP = 0.05;

const isAction = (e: SimEvent): boolean =>
  e.type === 'interceptorLaunched' ||
  e.type === 'gunBurst' ||
  e.type === 'impact' ||
  (e.type === 'intercept' && e.by === 'gun');

/** A slow drone 60 km out, the first launched after five minutes, and whatever defends. */
async function approach(defence: 'mediumRange' | 'gun' | null, deps: Pick<Partial<StoreDeps>, 'now'> = {}, count = 1) {
  const h = harness({ now: () => 0, ...deps });
  const city = h.store.place('site', 'city', HOME)!;
  if (defence) h.store.place('defence', defence, at(1));
  h.store.importCatalog(JSON.stringify({ defences: { mediumRange: { weapon: { hitChance: { drone: 1 } } } } }));
  const red = h.store.place('launcher', 'drone', at(60))!;
  const order = h.store.addOrder(red, city)!;
  h.store.updateOrder(red, order, { count, startTime: 300, interval: 5 });
  expect(await h.store.startRun()).toBe(true);
  const heard: SimEvent[] = [];
  h.store.onEvents((batch) => heard.push(...batch));
  return { ...h, city, heard };
}

/** Ticks until the skip is over; returns how many ticks it took. */
function ride(store: Store): number {
  let ticks = 0;
  while (store.skipping.value) {
    store.tick(1 / 60);
    expect(++ticks).toBeLessThan(100_000);
  }
  return ticks;
}

describe('skipToAction', () => {
  it('runs to the first launch of an interceptor and goes on at normal speed', async () => {
    const { store, heard } = await approach('mediumRange');
    store.setTimeScale(16);
    store.skipToAction();
    expect(store.skipping.value).toBe(true);
    expect(store.sim.value!.time).toBe(0); // tick does the work
    expect(ride(store)).toBe(1);
    expect(store.timeScale.value).toBe(1);
    const action = heard.filter(isAction);
    expect(action.map((e) => e.type)).toEqual(['interceptorLaunched']);
    // Stopped on the very step of it.
    expect(action[0]!.time).toBe(store.sim.value!.time);
    expect(store.sim.value!.time).toBeGreaterThan(300);
    expect(store.reached.value).toBe(store.sim.value!.time);
    expect(store.events.value).toEqual(heard);
    store.tick(0.5);
    expect(store.sim.value!.time).toBeCloseTo(action[0]!.time + 0.5, 9);
  });

  it('stops at a gun burst, and then at the next, however close', async () => {
    const { store, heard } = await approach('gun', {}, 16);
    const stops: number[] = [];
    for (let i = 0; i < 4; i++) {
      const before = heard.length;
      const from = store.sim.value!.time;
      store.skipToAction();
      ride(store);
      const fresh = heard.slice(before);
      expect(fresh.filter(isAction)).toHaveLength(1);
      expect(isAction(fresh.filter(isAction)[0]!)).toBe(true);
      expect(fresh.filter(isAction)[0]!.time).toBe(store.sim.value!.time);
      // Starting on a step with an action, it still moves on.
      expect(store.sim.value!.time).toBeGreaterThanOrEqual(from + STEP - 1e-9);
      stops.push(store.sim.value!.time);
    }
    expect(new Set(stops).size).toBe(4);
  });

  it('stops at an impact', async () => {
    const { store, heard } = await approach(null, {}, 2);
    store.skipToAction();
    ride(store);
    expect(heard.at(-1)!.type).toBe('impact');
    expect(heard.filter((e) => e.type === 'impact')).toHaveLength(1);
  });

  it('runs to the end when nothing more happens', async () => {
    const { store, heard } = await approach('mediumRange');
    store.skipToAction();
    ride(store);
    store.skipToAction();
    ride(store);
    expect(store.phase.value).toBe('report');
    expect(store.timeScale.value).toBe(1);
    expect(store.sim.value!.finished).toBe(true);
    expect(heard.at(-1)!.type).toBe('finished');
    expect(heard.filter(isAction)).toHaveLength(1);
  });

  it('takes one budget a frame, so that the screen does not freeze', async () => {
    let clock = 0;
    // Every look at the clock costs 5 ms.
    const { store } = await approach('mediumRange', { now: () => (clock += 5) });
    store.skipToAction();
    store.tick(1 / 60);
    // Nothing in the air: straight to the launch, then steps in fives until the budget is spent.
    const first = store.sim.value!.time;
    expect(first).toBeCloseTo(300 + (SKIP_BUDGET_MS / 5 - 1) * 5 * STEP, 9);
    expect(store.skipping.value).toBe(true);
    const frame = store.frame.value;
    store.tick(1 / 60);
    expect(store.sim.value!.time - first).toBeCloseTo((SKIP_BUDGET_MS / 5) * 5 * STEP, 9);
    expect(store.frame.value).toBe(frame + 1);
    expect(ride(store)).toBeGreaterThan(3);
  });

  it('goes on whatever time is passed to tick, also when paused', async () => {
    const { store } = await approach('mediumRange');
    store.setTimeScale(0);
    store.skipToAction();
    store.tick(0);
    expect(store.skipping.value).toBe(false);
    expect(store.timeScale.value).toBe(1);
    expect(store.sim.value!.time).toBeGreaterThan(300);
  });

  it('can be cancelled, leaving the run at normal speed', async () => {
    let clock = 0;
    const { store } = await approach('mediumRange', { now: () => (clock += 5) });
    store.setTimeScale(60);
    store.skipToAction();
    store.tick(0.1);
    const time = store.sim.value!.time;
    store.cancelSkip();
    expect([store.skipping.value, store.timeScale.value]).toEqual([false, 1]);
    store.tick(0.1);
    expect(store.sim.value!.time).toBeCloseTo(time + 0.1, 9);
    store.setTimeScale(4);
    store.cancelSkip(); // nothing to cancel: the speed stays
    expect(store.timeScale.value).toBe(4);
  });

  it('is ended by choosing a speed, pausing, seeking or moving the clock otherwise', async () => {
    let clock = 0;
    const { store } = await approach('mediumRange', { now: () => (clock += 50) });
    const begin = (): void => {
      store.skipToAction();
      store.tick(0.1);
      expect(store.skipping.value).toBe(true);
    };
    begin();
    store.setTimeScale(0);
    expect([store.skipping.value, store.timeScale.value]).toEqual([false, 0]);
    begin();
    store.seek(store.sim.value!.time - 1);
    expect([store.skipping.value, store.timeScale.value]).toEqual([false, 0]);
    begin();
    store.advance(0.05);
    expect([store.skipping.value, store.timeScale.value]).toEqual([false, 1]);
    begin();
    store.endRun();
    expect(store.skipping.value).toBe(false);
  });

  it('works only during a run', async () => {
    const { store } = harness();
    store.skipToAction();
    expect(store.skipping.value).toBe(false);
    const run = await approach(null);
    run.store.advance(10_000);
    expect(run.store.phase.value).toBe('report');
    run.store.skipToAction();
    expect(run.store.skipping.value).toBe(false);
  });

  it('after seeking back, tells listeners of the replay and stops at the same place', async () => {
    const { store, heard } = await approach('mediumRange');
    store.skipToAction();
    ride(store);
    const time = store.sim.value!.time;
    store.seek(0);
    heard.length = 0;
    store.skipToAction();
    ride(store);
    expect(store.sim.value!.time).toBe(time);
    expect(heard.filter(isAction)).toHaveLength(1);
    expect(store.events.value).toEqual(heard);
  });

  it('at the end of a run sought back to, brings up the report', async () => {
    const { store } = await approach(null);
    store.advance(10_000);
    store.seek(1e9);
    store.skipToAction();
    ride(store);
    expect(store.phase.value).toBe('report');
  });
});
