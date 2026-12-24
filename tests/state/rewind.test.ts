import { describe, expect, it } from 'vitest';

import { createSimulation, sanitizeCatalog, flatTerrain, mulberry32 } from '../../src/game';
import type { DefenceMode, FanNumber, SimEvent, Simulation } from '../../src/game';
import { EVENT_LIMIT, KEYFRAME_STEPS, MAX_KEYFRAMES, MAX_KEYFRAME_OBJECTS } from '../../src/state';
import type { Store, StoreDeps } from '../../src/state';
import { Timeline } from '../../src/state/timeline';
import { HOME, at, harness } from './helpers';

const STEP = 0.05;

/** A quick-start game, started. Its seed and place are fixed, so it always goes the same way. */
async function battle(deps: Pick<Partial<StoreDeps>, 'now'> = {}, difficulty: 'easy' | 'medium' = 'easy') {
  const h = harness(deps);
  expect(await h.store.quickStart(HOME, difficulty, 4)).toBe(true);
  expect(await h.store.startRun()).toBe(true);
  return h;
}

const simOf = (store: Store): Simulation => store.sim.value!;
const stepOf = (store: Store): number => Math.round(simOf(store).time / STEP);

/** What a player can see of the run, as plain data. */
function look(sim: Simulation): unknown {
  const stands = (all: Simulation['defences'][number]['stands']): unknown => all.map((s) => [s.pos, s.ammo, s.reload]);
  const fly = (o: { id: number; pos: unknown; headingDeg: number; pitchDeg: number; speed: number }): unknown =>
    [o.id, o.pos, o.headingDeg, o.pitchDeg, o.speed];
  return {
    time: sim.time,
    finished: sim.finished,
    threats: sim.threats.map((t) => [fly(t), t.seen, t.assigned, t.priority, t.timeToImpact]),
    interceptors: sim.interceptors.map((i) => [fly(i), i.threatId, i.defenceId]),
    debris: sim.debris.map(fly),
    sites: sim.sites.map((s) => [s.id, s.hp, s.alive]),
    defences: sim.defences.map((d) => [d.id, d.hp, d.alive, d.mode, d.ammo, d.reload, d.busyChannels, d.fan, d.switching, stands(d.stands)]),
    launchers: sim.launchers.map((l) => [l.id, l.launched, l.remaining]),
    next: sim.nextScheduledLaunch(),
    report: sim.report(),
  };
}

/** Plays to the report, recording what listeners are told. */
function toReport(store: Store): SimEvent[] {
  const seen: SimEvent[] = [];
  const stop = store.onEvents((batch) => seen.push(...batch));
  for (let i = 0; i < 10_000 && store.phase.value === 'run'; i++) store.advance(10);
  stop();
  expect(store.phase.value).toBe('report');
  return seen;
}

describe('reached and jumped', () => {
  it('follow the run and are cleared with it', async () => {
    const { store } = harness();
    expect([store.reached.value, store.jumped.value, store.skipping.value]).toEqual([0, 0, false]);
    await store.quickStart(HOME, 'easy', 4);
    await store.startRun();
    store.advance(42);
    expect(store.reached.value).toBe(simOf(store).time);
    store.tick(0.5);
    expect(store.reached.value).toBeCloseTo(42.5, 9);
    store.seek(10);
    expect([store.reached.value, simOf(store).time, store.jumped.value]).toEqual([42.5, 10, 1]);
    store.endRun();
    expect([store.reached.value, store.jumped.value]).toEqual([0, 1]);
    await store.startRun();
    expect(store.reached.value).toBe(0);
    store.seek(100); // the old history is gone
    expect(simOf(store).time).toBe(0);
    expect(store.jumped.value).toBe(1);
  });
});

describe('seek', () => {
  it('goes back and plays the same events at the same times again', async () => {
    const { store } = await battle();
    const first = toReport(store);
    const end = simOf(store).time;
    const report = store.report.value;
    const final = look(simOf(store));
    expect(first.length).toBeGreaterThan(50);

    for (const back of [0, 1, 60.3, 123.45, end / 2, end - 1]) {
      store.seek(back);
      expect(store.phase.value).toBe('run');
      expect(store.report.value).toBeNull();
      expect(store.timeScale.value).toBe(0);
      const from = simOf(store).time;
      expect(from).toBeCloseTo(back, 1);
      expect(from).toBeLessThanOrEqual(back + 1e-9);
      const again = toReport(store);
      // Wreckage still falls under the report, so this play may stop a few seconds later than the first, or sooner.
      const both = Math.min(end, simOf(store).time);
      const played = first.filter((e) => (from === 0 || e.time > from) && e.time <= both);
      expect(again.filter((e) => e.time <= both)).toEqual(played);
      expect(store.report.value).toEqual(report);
      // At the time the first play ended, the state and the events are the same.
      store.seek(end);
      expect(look(simOf(store))).toEqual(final);
      expect(store.events.value).toEqual(first.slice(-EVENT_LIMIT));
    }
  });

  it('shows the state of that time, with the same arrays', async () => {
    const { store } = await battle();
    const sim = simOf(store);
    const arrays = [sim.threats, sim.interceptors, sim.debris, sim.sites, sim.defences];
    const looks = new Map<number, unknown>();
    for (let t = 0; t <= 400; t += 7.5) {
      store.advance(t - sim.time);
      looks.set(sim.time, look(sim));
    }
    // Backwards, forwards and jumping about.
    const times = [...looks.keys()];
    const rng = mulberry32(1);
    const order = [...[...times].reverse(), ...times, ...times.map(() => times[Math.floor(rng() * times.length)]!)];
    for (const t of order) {
      const frame = store.frame.value;
      const jumped = store.jumped.value;
      const moved = t !== sim.time;
      store.seek(t);
      expect(look(sim)).toEqual(looks.get(t));
      expect(store.sim.value).toBe(sim);
      expect(store.frame.value).toBe(frame + 1);
      expect(store.jumped.value).toBe(jumped + (moved ? 1 : 0));
    }
    [sim.threats, sim.interceptors, sim.debris, sim.sites, sim.defences].forEach((a, i) => expect(a).toBe(arrays[i]));
  });

  it('leaves in `events` the latest events up to that time only', async () => {
    const { store } = await battle();
    const all = toReport(store);
    const end = simOf(store).time;
    for (const t of [end, 200, 30, 0.05, 0, 300]) {
      store.seek(t);
      const now = simOf(store).time;
      const until = now === 0 ? [] : all.filter((e) => e.time <= now + 1e-9);
      expect(store.events.value).toEqual(until.slice(-EVENT_LIMIT));
    }
  });

  it('keeps listeners quiet, and tells them again when it is played again', async () => {
    const { store } = await battle();
    store.advance(200);
    let calls: SimEvent[] = [];
    store.onEvents((batch) => calls.push(...batch));
    store.seek(20);
    store.seek(150);
    store.seek(0);
    store.rewind(-60);
    store.rewind(30);
    expect(calls).toEqual([]);
    const from = simOf(store).time;
    store.advance(100);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((e) => e.time > from || from === 0)).toBe(true);
    const once = calls;
    calls = [];
    store.seek(from);
    store.advance(100);
    expect(calls).toEqual(once);
  });

  it('never goes past what was reached, and clamps the other end', async () => {
    const { store } = await battle();
    store.advance(80);
    for (const t of [81, 1e9, Infinity]) {
      store.seek(20);
      store.seek(t);
      expect(simOf(store).time).toBe(80);
      expect(store.reached.value).toBe(80);
    }
    for (const t of [-5, -Infinity]) {
      store.seek(40);
      store.seek(t);
      expect(simOf(store).time).toBe(0);
    }
    store.seek(40);
    store.seek(Number.NaN);
    store.rewind(Number.NaN);
    expect(simOf(store).time).toBe(40);
  });

  it('rewinds by seconds from where the run is', async () => {
    const { store } = await battle();
    store.advance(100);
    store.rewind(30);
    expect(simOf(store).time).toBe(70);
    store.rewind(30);
    expect(simOf(store).time).toBe(40);
    store.rewind(1000);
    expect(simOf(store).time).toBe(0);
  });

  it('to the time it is at only pauses', async () => {
    const { store } = await battle();
    store.advance(50);
    const [frame, events] = [store.frame.value, store.events.value];
    store.seek(50);
    expect(store.timeScale.value).toBe(0);
    expect(store.jumped.value).toBe(0);
    expect(store.frame.value).toBe(frame + 1);
    expect(store.events.value).toBe(events);
  });

  it('does nothing while planning', async () => {
    const { store } = harness();
    store.seek(5);
    store.rewind(5);
    expect([store.phase.value, store.frame.value, store.jumped.value, store.timeScale.value]).toEqual(['plan', 0, 0, 1]);
  });

  it('pauses: ticking does not move until a speed is chosen', async () => {
    const { store } = await battle({ now: () => 0 });
    store.setTimeScale(16);
    store.tick(10);
    store.seek(20);
    store.tick(10);
    expect(simOf(store).time).toBe(20);
    store.setTimeScale(1);
    store.tick(0.5);
    expect(simOf(store).time).toBeCloseTo(20.5, 9);
  });

  it('from the report goes back into the run, and the report comes up again', async () => {
    const { store } = await battle();
    toReport(store);
    const report = store.report.value!;
    const end = simOf(store).time;

    // Even to the very end: the run is shown, and playing it brings the report back.
    store.seek(end);
    expect([store.phase.value, store.report.value]).toEqual(['run', null]);
    store.setTimeScale(1);
    store.tick(0.1);
    expect(store.phase.value).toBe('report');
    expect(store.report.value).toEqual(report);

    store.rewind(20);
    expect(store.phase.value).toBe('run');
    store.advance(20);
    expect(store.phase.value).toBe('report');
    expect(store.report.value).toEqual(report);
  });

  it('works while wreckage is still falling under the report', async () => {
    const { store } = harness();
    const city = store.place('site', 'city', HOME)!;
    store.place('defence', 'gun', at(1));
    const red = store.place('launcher', 'drone', at(20))!;
    store.addOrder(red, city);
    store.importCatalog(JSON.stringify({ defences: { gun: { weapon: { hitChance: { drone: 1 } } } } }));
    await store.startRun();
    toReport(store);
    const end = simOf(store).time;
    expect(simOf(store).debris.length).toBeGreaterThan(0);
    store.tick(1);
    expect(store.reached.value).toBeGreaterThan(end);
    const falling = look(simOf(store));
    const later = simOf(store).time;
    store.seek(end - 1);
    expect(store.phase.value).toBe('run');
    store.seek(later); // after the end, before it has all landed
    expect(look(simOf(store))).toEqual(falling);
    expect([store.phase.value, store.report.value]).toEqual(['run', null]);
    store.setTimeScale(1);
    store.tick(0.1);
    expect(store.phase.value).toBe('report');
    expect(simOf(store).time).toBeCloseTo(later + 0.1, 9);
  });
});

/** A city defended by two batteries, against enough drones and cruise missiles to leave choices to make. */
async function defended() {
  const h = harness({ now: () => 0 });
  const city = h.store.place('site', 'city', HOME)!;
  const near = h.store.place('defence', 'mediumRange', at(2, 180))!;
  const close = h.store.place('defence', 'shortRange', at(1, 90))!;
  const red = h.store.place('launcher', 'drone', at(25))!;
  const order = h.store.addOrder(red, city)!;
  // The last one is launched after five minutes, so the run outlasts every time used here.
  h.store.updateOrder(red, order, { count: 12, interval: 30 });
  expect(await h.store.startRun()).toBe(true);
  return { ...h, city, near, close };
}

const mode = (store: Store, id: string): DefenceMode => simOf(store).defences.find((d) => d.id === id)!.mode;

describe('inputs during a run', () => {
  it('are given again when their time is played again', async () => {
    const { store, near } = await defended();
    store.advance(10);
    store.setDefenceMode(near, 'hold');
    store.advance(100);
    const threat = simOf(store).threats.at(-1)!.id;
    store.setPriority(threat, true);
    const marked = simOf(store).time;
    store.advance(40);
    store.setDefenceMode(near, 'auto');
    store.advance(100);
    const end = look(simOf(store));
    const events = [...store.events.value];

    store.seek(5);
    expect(mode(store, near)).toBe('auto');
    store.seek(10);
    expect(mode(store, near)).toBe('hold');
    store.seek(marked);
    expect(simOf(store).threats.find((t) => t.id === threat)!.priority).toBe(true);
    store.seek(marked - STEP);
    expect(simOf(store).threats.find((t) => t.id === threat)?.priority ?? false).toBe(false);
    store.seek(0);
    store.advance(250);
    expect(look(simOf(store))).toEqual(end);
    expect(store.events.value).toEqual(events);
    expect(store.reached.value).toBe(250);
  });

  it('given at a past time cut off the future', async () => {
    const { store, near, close } = await defended();
    store.advance(100);
    store.setDefenceMode(close, 'hold');
    store.advance(100);
    store.seek(50);
    expect(store.reached.value).toBe(200);
    const frame = store.frame.value;
    store.setDefenceMode(near, 'hold');
    expect(store.reached.value).toBe(50);
    expect(store.frame.value).toBeGreaterThan(frame);
    expect(store.jumped.value).toBe(1);
    store.seek(150);
    expect(simOf(store).time).toBe(50);
    // The later hold of the other battery is forgotten with the rest of that future.
    store.advance(150);
    expect(mode(store, close)).toBe('auto');
    expect(mode(store, near)).toBe('hold');
    expect(store.reached.value).toBe(200);
    const events = [...store.events.value];
    store.seek(0);
    store.advance(200);
    expect(store.events.value).toEqual(events);
    expect(mode(store, close)).toBe('auto');
  });

  it('that change nothing cut off nothing', async () => {
    const { store, near } = await defended();
    store.advance(100);
    store.seek(50);
    store.setDefenceMode(near, 'auto');
    store.setDefenceMode('nobody', 'hold');
    store.setPriority(99_999, true);
    store.setPriority(simOf(store).threats[0]!.id, false);
    expect(store.reached.value).toBe(100);
  });

  it('at the very start are kept', async () => {
    const { store, near } = await defended();
    store.setDefenceMode(near, 'hold');
    store.advance(30);
    store.seek(0);
    expect(mode(store, near)).toBe('hold');
    expect(store.events.value).toEqual([]);
  });
});

/** The same run made afresh: the given inputs at their steps, up to `step`. */
function afresh(store: Store, inputs: readonly Input[], step: number): { sim: Simulation; events: SimEvent[] } {
  const sim = createSimulation(store.scenario.value, flatTerrain(10), store.catalog.value);
  const events: SimEvent[] = [];
  const goTo = (to: number): void => {
    for (let left = to - Math.round(sim.time / STEP); left > 0; left -= 200) {
      events.push(...sim.advance(Math.min(left, 200) * STEP));
    }
  };
  for (const input of inputs) {
    if (input.step > step) break;
    goTo(input.step);
    if (input.type === 'mode') sim.setDefenceMode(input.id, input.mode);
    else if (input.type === 'fan') sim.switchFan(input.id, input.fan);
    else sim.setPriority(input.threatId, input.on);
  }
  goTo(step);
  return { sim, events };
}

type Input = { step: number } & (
  | { type: 'mode'; id: string; mode: DefenceMode }
  | { type: 'fan'; id: string; fan: FanNumber }
  | { type: 'priority'; threatId: number; on: boolean }
);

/** Ballistic missiles from all sides at two sites and at the batteries that stop them, so that batteries are lost. */
async function barrage() {
  const h = harness({ now: () => 0 });
  const sites = [h.store.place('site', 'city', HOME)!, h.store.place('site', 'airfield', at(6))!];
  const batteries = (['longRange', 'highAltitude', 'longRange', 'highAltitude', 'mediumRange'] as const).map(
    (kind, i) => h.store.place('defence', kind, at(3 + i, i * 72))!,
  );
  [...sites, ...batteries].forEach((target, i) => {
    const red = h.store.place('launcher', 'ballistic', at(200 + 20 * i, i * 100))!;
    h.store.updateOrder(red, h.store.addOrder(red, target)!, { count: 5, interval: 25, startTime: 10 * i });
  });
  expect(await h.store.startRun()).toBe(true);
  return h;
}

/** Plays, seeks and gives orders at random, comparing with `afresh` as it goes. */
function playAtRandom(store: Store, seed: number, turns: number): void {
  const rng = mulberry32(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  let inputs: Input[] = [];
  let reached = 0;
  const order = (): void => {
    const step = stepOf(store);
    const sim = simOf(store);
    const what = rng();
    const fans = sim.defences.filter((d) => d.alive && d.fan !== null);
    let input: Input;
    if (what < 0.4) {
      const d = pick(sim.defences);
      input = { step, type: 'mode', id: d.id, mode: d.mode === 'auto' ? 'hold' : 'auto' };
      store.setDefenceMode(d.id, input.mode);
    } else if (what < 0.7 && fans.length > 0) {
      const d = pick(fans);
      input = { step, type: 'fan', id: d.id, fan: d.fan === 1 ? 2 : 1 };
      store.setFan(d.id, input.fan);
    } else if (sim.threats.length > 0) {
      const t = pick(sim.threats);
      input = { step, type: 'priority', threatId: t.id, on: !t.priority };
      store.setPriority(t.id, input.on);
    } else return;
    inputs = [...inputs.filter((i) => i.step <= step), input];
    reached = step * STEP;
  };
  for (let turn = 0; turn < turns; turn++) {
    const what = rng();
    if (what < 0.25) store.advance(rng() < 0.7 ? rng() * 30 : rng() * 300);
    else if (what < 0.35) {
      store.setTimeScale(pick([1, 4, 16, 60, 240] as const));
      store.tick(rng() * 0.3);
    } else if (what < 0.5) store.seek(rng() * reached * 1.1);
    // Where a keyframe is, which was taken before any order given on that step.
    else if (what < 0.58) store.seek(Math.round((rng() * reached) / 5) * 5);
    else if (what < 0.68) store.rewind(rng() * 40);
    // Up to three orders in the same step.
    else if (store.phase.value === 'run') for (let n = 1 + Math.floor(rng() * 3); n > 0; n--) order();
    reached = Math.max(reached, simOf(store).time);
    expect(store.reached.value).toBeCloseTo(reached, 9);
    if (turn % 4 === 3) {
      const want = afresh(store, inputs, stepOf(store));
      expect(look(simOf(store))).toEqual(look(want.sim));
      expect(store.events.value).toEqual(want.events.slice(-EVENT_LIMIT));
    }
  }
}

describe('any mix of playing, seeking and inputs', () => {
  it.each([1, 2, 3, 4, 5, 6])('matches the run made afresh (seed %d)', async (seed) => {
    const { store } = await battle({ now: () => 0 }, seed % 2 === 0 ? 'medium' : 'easy');
    playAtRandom(store, seed, 120);
  }, 120_000);

  it.each([1, 2, 3])('matches it with fans changed at any moment, also of batteries that are lost (seed %d)', async (seed) => {
    const { store } = await barrage();
    playAtRandom(store, seed, 160);
  }, 120_000);
});

describe('memory', () => {
  it('stays bounded over a long run, and any time of it is still exact', () => {
    // Sixteen slow drones over 990 km: five hours in the air.
    const scenario = {
      version: 1 as const,
      name: 'long',
      seed: 3,
      sites: [{ id: 's', kind: 'city' as const, pos: HOME }],
      defences: [{ id: 'g', kind: 'gun' as const, pos: at(1), mode: 'auto' as const }],
      launchers: [
        {
          id: 'l',
          kind: 'drone' as const,
          pos: at(990),
          orders: [{ id: 'o', targetId: 's', count: 16, startTime: 0, interval: 20 }],
        },
      ],
    };
    const slow = sanitizeCatalog({ launchers: { drone: { speed: 55 } } }).catalog;
    const run = createSimulation(scenario, flatTerrain(), slow);
    const history = new Timeline(run);
    const halfway = (): unknown => look(run);
    history.advance(9000.05);
    const then = halfway();
    let guard = 0;
    while (!run.finished && guard++ < 1000) {
      history.advance(100);
      expect(history.keyframeCount).toBeLessThanOrEqual(MAX_KEYFRAMES);
      expect(history.keyframeObjects).toBeLessThanOrEqual(MAX_KEYFRAME_OBJECTS);
    }
    expect(run.finished).toBe(true);
    expect(history.reached).toBeGreaterThan(17_000);
    // Far more than fit at the first spacing, so it has been thinned out.
    expect(history.reached / STEP / KEYFRAME_STEPS).toBeGreaterThan(MAX_KEYFRAMES);
    expect(history.keyframeSpacing).toBeGreaterThan(KEYFRAME_STEPS);
    expect(history.keyframeCount).toBeGreaterThan(MAX_KEYFRAMES / 4);
    history.seek(Math.round(9000.05 / STEP));
    expect(look(run)).toEqual(then);
  }, 60_000);

  it('is bounded by the number of objects too', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `l${i}`,
      kind: 'drone' as const,
      pos: at(300, i * 9),
      orders: [{ id: `o${i}`, targetId: 's', count: 16, startTime: 0, interval: 0 }],
    }));
    const run = createSimulation(
      { version: 1, name: 'many', seed: 1, sites: [{ id: 's', kind: 'city', pos: HOME }], defences: [], launchers: many },
      flatTerrain(),
    );
    const history = new Timeline(run);
    history.advance(600); // 640 drones: 121 keyframes of them would be 78 000 objects
    expect(run.threats).toHaveLength(640);
    expect(history.keyframeObjects).toBeLessThanOrEqual(MAX_KEYFRAME_OBJECTS);
    expect(history.keyframeSpacing).toBeGreaterThan(KEYFRAME_STEPS);
  }, 60_000);
});
