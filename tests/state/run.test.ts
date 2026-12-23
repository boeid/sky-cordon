import { describe, expect, it } from 'vitest';

import { flatTerrain } from '../../src/game';
import type { HeightField, SimEvent } from '../../src/game';
import {
  EVENT_LIMIT,
  FAST_TICK_BUDGET_MS,
  TICK_BUDGET_MS,
  TIME_SCALES,
  contains,
  tickBudgetMs,
} from '../../src/state';
import type { Store } from '../../src/state';
import { HOME, at, duel, harness } from './helpers';

/** A store running a long drone raid that nothing opposes. */
async function raid(deps: Parameters<typeof harness>[0] = {}) {
  const h = harness(deps);
  const city = h.store.place('site', 'city', HOME)!;
  const red = h.store.place('launcher', 'drone', at(100))!;
  const order = h.store.addOrder(red, city)!;
  h.store.updateOrder(red, order, { count: 16, startTime: 30, interval: 20 });
  expect(await h.store.startRun()).toBe(true);
  return { ...h, city, red };
}

function runOut(store: Store): void {
  for (let i = 0; i < 1000 && store.phase.value === 'run'; i++) store.advance(10);
}

describe('startRun', () => {
  it('shows busy, loads terrain around the scenario and enters the run', async () => {
    const h = harness();
    const { store, loads, red } = duel(h);
    store.updateOrder(red, store.scenario.value.launchers[0]!.orders[0]!.id, { waypoints: [at(30, 20)] });
    store.setTimeScale(60);
    const started = store.startRun();
    expect(store.busy.value).toBe('Loading terrain');
    expect(store.phase.value).toBe('plan');
    expect(await started).toBe(true);
    expect(store.busy.value).toBeNull();
    expect(store.phase.value).toBe('run');
    expect(store.timeScale.value).toBe(1);
    expect(store.sim.value?.time).toBe(0);
    expect(store.report.value).toBeNull();
    expect(loads).toHaveLength(1);
    for (const p of [HOME, at(20), at(30, 20)]) expect(contains(loads[0]!, p.lon, p.lat)).toBe(true);
  });

  it('loads the defended area on its own when the scenario is very wide', async () => {
    const detail: HeightField = { heightAt: () => 500 };
    const h = harness({
      loadHeightField: (b) => Promise.resolve(b.east - b.west < 3 ? detail : flatTerrain(100)),
    });
    const city = h.store.place('site', 'city', HOME)!;
    const red = h.store.place('launcher', 'ballistic', at(900))!;
    h.store.addOrder(red, city);
    expect(await h.store.startRun()).toBe(true);
    expect(h.store.sim.value!.sites[0]!.pos.h).toBe(500);
    expect(h.store.sim.value!.launchers[0]!.pos.h).toBe(100);
  });

  it('will not start with nothing to launch', async () => {
    const { store } = harness();
    store.place('site', 'city', HOME);
    expect(await store.startRun()).toBe(false);
    expect(store.phase.value).toBe('plan');
    expect(store.notice.value?.text).toContain('Nothing to launch');
  });

  it('will not start when every order is out of reach, and warns when some are', async () => {
    const { store, city, red } = duel();
    store.moveUnit(red, at(3));
    expect(await store.startRun()).toBe(false);
    expect(store.notice.value?.text).toContain('out of reach');
    const far = store.place('launcher', 'drone', at(30))!;
    store.addOrder(far, city);
    expect(await store.startRun()).toBe(true);
    expect(store.notice.value?.text).toContain('1 of 2');
  });

  it('copes with a loader that fails', async () => {
    const { store } = duel(harness({ loadHeightField: () => Promise.reject(new Error('offline')) }));
    expect(await store.startRun()).toBe(false);
    expect(store.busy.value).toBeNull();
    expect(store.phase.value).toBe('plan');
    expect(store.notice.value?.text).toContain('terrain');
  });

  it('is abandoned when another scenario arrives while loading', async () => {
    const { store } = duel();
    const started = store.startRun();
    store.newScenario();
    expect(await started).toBe(false);
    expect(store.phase.value).toBe('plan');
    expect(store.sim.value).toBeNull();
    expect(store.busy.value).toBeNull();
  });

  it('runs with the edited catalogue', async () => {
    const { store } = duel();
    store.importCatalog(JSON.stringify({ sites: { city: { hp: 7 } } }));
    await store.startRun();
    expect(store.sim.value!.sites[0]!.maxHp).toBe(7);
  });
});

describe('tick', () => {
  it.each(TIME_SCALES)('advances by real time x %s', async (scale) => {
    const { store } = await raid({ now: () => 0 });
    store.setTimeScale(scale);
    const frame = store.frame.value;
    store.tick(1);
    expect(store.sim.value!.time).toBeCloseTo(scale, 6);
    expect(store.frame.value > frame).toBe(scale > 0);
  });

  it('adds small frames up into steps', async () => {
    const { store } = await raid({ now: () => 0 });
    for (let i = 0; i < 100; i++) store.tick(0.016);
    expect(store.sim.value!.time).toBeCloseTo(1.6, 6);
  });

  it('spends at most about 8 ms and carries the rest over', async () => {
    let clock = 0;
    // Every look at the clock costs 2 ms.
    const { store } = await raid({ now: () => (clock += 2) });
    store.setTimeScale(16);
    store.tick(1);
    const first = store.sim.value!.time;
    expect(first).toBeCloseTo(1, 6); // four pieces of a quarter second
    store.tick(0);
    expect(store.sim.value!.time).toBeCloseTo(2, 6);
    for (let i = 0; i < 100; i++) store.tick(0);
    expect(store.sim.value!.time).toBeCloseTo(16, 6);
  });

  it.each([
    [1, 1], // one second asked for, four pieces
    [4, 1],
    [16, 1],
    [60, 2.5], // 20 ms: ten pieces
    [240, 2.5],
  ] as const)('lets the time budget grow with the speed: at %sx', async (scale, first) => {
    let clock = 0;
    const { store } = await raid({ now: () => (clock += 2) });
    store.setTimeScale(scale);
    store.tick(1);
    expect(store.sim.value!.time).toBeCloseTo(first, 6);
    expect(tickBudgetMs(scale)).toBe(scale >= 60 ? FAST_TICK_BUDGET_MS : TICK_BUDGET_MS);
  });

  it('does not let the carried time grow without end', async () => {
    let clock = 0;
    const { store } = await raid({ now: () => (clock += 20) });
    store.setTimeScale(4);
    for (let i = 0; i < 50; i++) store.tick(100);
    for (let i = 0; i < 1000; i++) store.tick(0);
    // Each long tick owes at most ten real seconds' worth; one quarter second runs per tick.
    expect(store.sim.value!.time).toBeLessThan(55);
  });

  it('drops carried time when the speed changes or the run is paused', async () => {
    let clock = 0;
    const { store } = await raid({ now: () => (clock += 20) });
    store.setTimeScale(60);
    store.tick(1);
    const time = store.sim.value!.time;
    store.setTimeScale(0);
    store.tick(1);
    store.setTimeScale(1);
    store.tick(0);
    expect(store.sim.value!.time).toBe(time);
  });

  it('does nothing while planning', () => {
    const { store } = duel();
    store.tick(5);
    expect(store.sim.value).toBeNull();
    expect(store.advance(5)).toEqual([]);
  });

  it('finishes with a report', async () => {
    const { store } = await raid();
    store.setTimeScale(60);
    for (let i = 0; i < 5000 && store.phase.value === 'run'; i++) store.tick(0.1);
    expect(store.phase.value).toBe('report');
    expect(store.sim.value!.finished).toBe(true);
    expect(store.report.value).toEqual(store.sim.value!.report());
    expect(store.report.value!.threats.drone.launched).toBe(16);
    expect(store.events.value.at(-1)!.type).toBe('finished');
  });

  it('lets go of a selected threat when the report comes up, but not of a unit', async () => {
    const { store, city } = await raid();
    store.advance(40);
    store.select({ type: 'threat', id: store.sim.value!.threats[0]!.id });
    runOut(store);
    expect(store.phase.value).toBe('report');
    expect(store.selection.value).toBeNull();

    await store.startRun();
    store.select({ type: 'site', id: city });
    runOut(store);
    expect(store.phase.value).toBe('report');
    expect(store.selection.value).toEqual({ type: 'site', id: city });
  });
});

describe('during a run', () => {
  it('keeps the last 60 events and tells listeners all of them', async () => {
    const { store } = duel();
    await store.startRun();
    const seen: SimEvent[] = [];
    const stop = store.onEvents((batch) => seen.push(...batch));
    runOut(store);
    store.advance(1000);
    expect(seen.length).toBeGreaterThan(0);
    expect(store.events.value).toEqual(seen.slice(-EVENT_LIMIT));
    stop();

    const long = await raid();
    const all: SimEvent[] = [];
    long.store.onEvents((batch) => all.push(...batch));
    long.store.setTimeScale(60);
    for (let i = 0; i < 5000 && long.store.phase.value === 'run'; i++) long.store.tick(0.1);
    long.store.endRun();
    expect(long.store.events.value).toEqual([]);
    await long.store.startRun();
    long.store.advance(100_000);
    expect(long.store.events.value.length).toBeLessThanOrEqual(EVENT_LIMIT);
  });

  it('caps the buffer at 60', async () => {
    const h = harness();
    const city = h.store.place('site', 'city', HOME)!;
    const red = h.store.place('launcher', 'rocket', at(20))!;
    for (let i = 0; i < 4; i++) {
      const order = h.store.addOrder(red, city)!;
      h.store.updateOrder(red, order, { count: 24, interval: 0.1 });
    }
    await h.store.startRun();
    h.store.advance(1000);
    expect(h.store.events.value).toHaveLength(EVENT_LIMIT);
    expect(h.store.events.value.at(-1)!.type).toBe('finished');
  });

  it('skips to the next launch', async () => {
    const { store } = await raid();
    store.skipToNextLaunch();
    expect(store.sim.value!.time).toBeCloseTo(30, 6);
    expect(store.events.value.filter((e) => e.type === 'launch')).toHaveLength(1);
    store.skipToNextLaunch();
    expect(store.sim.value!.time).toBeCloseTo(50, 6);
    store.advance(10_000);
    store.skipToNextLaunch();
    expect(store.phase.value).toBe('report');
  });

  it('changes modes and priority in the run only', async () => {
    const { store, battery } = duel();
    await store.startRun();
    const planned = store.scenario.value;
    store.advance(1);
    const threat = store.sim.value!.threats[0]!;
    const frame = store.frame.value;
    store.setPriority(threat.id, true);
    store.setDefenceMode(battery, 'hold');
    expect(threat.priority).toBe(true);
    expect(store.sim.value!.defences[0]!.mode).toBe('hold');
    expect(store.frame.value).toBe(frame + 2);
    expect(store.scenario.value).toBe(planned);
  });

  it('refuses edits until the run is ended', async () => {
    const { store, city, red, order } = duel();
    await store.startRun();
    const planned = store.scenario.value;
    expect(store.place('site', 'city', HOME)).toBeNull();
    expect(store.moveUnit(city, at(1))).toBe(false);
    expect(store.removeUnit(city)).toBe(false);
    expect(store.addOrder(red, city)).toBeNull();
    expect(store.updateOrder(red, order, { count: 1 })).toBe(false);
    store.removeOrder(red, order);
    expect(store.scenario.value).toBe(planned);
    expect(store.notice.value?.text).toContain('Stop the run');
  });

  it('goes back to the plan with the scenario intact', async () => {
    const { store, battery } = duel();
    const planned = store.scenario.value;
    await store.startRun();
    store.setDefenceMode(battery, 'hold');
    store.advance(5);
    store.select({ type: 'threat', id: 1 });
    store.setCameraMode('follow');
    store.endRun();
    expect(store.phase.value).toBe('plan');
    expect(store.sim.value).toBeNull();
    expect(store.report.value).toBeNull();
    expect(store.events.value).toEqual([]);
    expect(store.selection.value).toBeNull();
    expect(store.cameraMode.value).toBe('free');
    expect(store.scenario.value).toBe(planned);
    expect(await store.startRun()).toBe(true);
    expect(store.sim.value!.time).toBe(0);
  });
});

describe('quickStart and generateAttack', () => {
  it('quickStart gives a valid scenario that runs to a report', async () => {
    const { store, loads } = harness();
    const made = store.quickStart(HOME, 'medium', 4);
    expect(store.busy.value).toBe('Loading terrain');
    expect(await made).toBe(true);
    expect(loads).toHaveLength(2);
    expect(store.cameraCommand.value?.type).toBe('fitScenario');
    const s = store.scenario.value;
    expect(s.sites).toHaveLength(3);
    expect(s.defences).toHaveLength(9);
    const ids = [...s.sites, ...s.defences, ...s.launchers].map((x) => x.id);
    for (const l of s.launchers) ids.push(...l.orders.map((o) => o.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(await store.startRun()).toBe(true);
    expect(store.notice.value).toBeNull();
    runOut(store);
    expect(store.phase.value).toBe('report');
    expect(store.report.value!.interceptors.fired).toBeGreaterThan(0);
  }, 60_000);

  it('quickStart is repeatable with a seed and new without one', async () => {
    const a = harness();
    const b = harness();
    await a.store.quickStart(HOME, 'easy', 8);
    await b.store.quickStart(HOME, 'easy', 8);
    expect(a.store.scenario.value).toEqual(b.store.scenario.value);
    const first = a.store.scenario.value;
    await a.store.quickStart(HOME, 'easy');
    expect(a.store.scenario.value.seed).not.toBe(first.seed);
    const before = new Set(first.defences.map((d) => d.id));
    for (const d of a.store.scenario.value.defences) expect(before.has(d.id)).toBe(false);
  });

  it('generateAttack replaces its own launchers and keeps the player’s', async () => {
    const { store, red } = duel();
    expect(await store.generateAttack('easy')).toBe(true);
    const first = store.scenario.value.launchers;
    expect(first).toHaveLength(4);
    expect(await store.generateAttack('easy')).toBe(true);
    const second = store.scenario.value.launchers;
    expect(second).toHaveLength(4);
    expect(second[0]!.id).toBe(red);
    expect(second[1]!.pos).not.toEqual(first[1]!.pos);
    expect(await store.startRun()).toBe(true);
  });

  it('generateAttack needs a site', async () => {
    const { store } = harness();
    expect(await store.generateAttack('hard')).toBe(false);
    expect(store.notice.value?.text).toContain('site');
  });
});

describe('coverage', () => {
  it('computes an outline around a defence and hides it', async () => {
    const { store, battery, loads } = duel();
    const shown = store.showCoverage(battery, 100);
    expect(store.busy.value).toBe('Computing coverage');
    await shown;
    expect(store.busy.value).toBeNull();
    expect(store.coverage.value).toMatchObject({ defenceId: battery, heightM: 100 });
    expect(store.coverage.value!.outline).toHaveLength(120);
    expect(contains(loads[0]!, at(60).lon, at(60).lat)).toBe(true);
    store.hideCoverage();
    expect(store.coverage.value).toBeNull();
  });

  it('drops a result that is no longer wanted', async () => {
    const { store, battery } = duel();
    const hidden = store.showCoverage(battery, 100);
    store.hideCoverage();
    await hidden;
    expect(store.coverage.value).toBeNull();
    const moved = store.showCoverage(battery, 100);
    store.moveUnit(battery, at(5));
    await moved;
    expect(store.coverage.value).toBeNull();
    await store.showCoverage(battery, 100);
    store.removeUnit(battery);
    expect(store.coverage.value).toBeNull();
  });
});
