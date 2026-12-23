import { describe, expect, it } from 'vitest';

import { createSimulation, flatTerrain, mulberry32, quickStart } from '../../src/game';
import type { Difficulty, HeightField, LonLat, Report, Scenario, SimEvent, Simulation } from '../../src/game';
import { HOME, at, defence, launcher, scenario, site } from './helpers';

const STEP = 0.05;

/** Hills of a few hundred metres with smaller bumps on them, above sea level nearly everywhere. */
const bumpy: HeightField = {
  heightAt: (lon, lat) =>
    120 + 110 * Math.sin(lon * 60) * Math.cos(lat * 50) + 60 * Math.sin(lon * 331 + lat * 277),
};

/** Keeps the text of a state short: what never changes is left out, and units are named by their ids. */
function brief(key: string, value: unknown): unknown {
  if (key === 'spec' || key === 'weapon' || key === 'route') return undefined;
  if (key === 'battery' || key === 'lastSensor') return value && (value as { id: string }).id;
  // The owed fraction of a step is float noise in these tests.
  if (key === 'pending') return Math.round((value as number) * 1e6);
  return value;
}

/** The whole state as text. */
function digest(sim: Simulation): string {
  return JSON.stringify(sim.snapshot(), brief);
}

/** Advances by whole steps in calls of up to `most` steps; returns the events. */
function advanceSteps(sim: Simulation, steps: number, most = 100): SimEvent[] {
  const events: SimEvent[] = [];
  for (let left = steps; left > 0; left -= most) events.push(...sim.advance(Math.min(left, most) * STEP));
  return events;
}

const stepOf = (sim: Simulation): number => Math.round(sim.time / STEP);

/** Every kind of threat, a gun, and several shots in the air at once. */
function raid(): Scenario {
  return scenario({
    seed: 4242,
    sites: [site('s'), site('t', at(8, 0), 'power')],
    defences: [
      defence('r', 'radar'),
      defence('a', 'mediumRange', at(2, 0)),
      defence('l', 'longRange', at(3, 90)),
      defence('b', 'shortRange', at(1)),
      defence('c', 'gun', at(0.5)),
    ],
    launchers: [
      launcher('v', 'rocket', at(30, 45), 's', { count: 12, interval: 2.03, startTime: 1.234 }),
      launcher('w', 'cruise', at(90, 180), 't', { count: 4, interval: 6 }),
      launcher('x', 'drone', at(15, 300), 's', { count: 8, interval: 3, startTime: 30 }),
      launcher('y', 'ballistic', at(250, 10), 'b', { count: 3, interval: 0, startTime: 60 }),
    ],
  });
}

describe('mulberry32 state', () => {
  it('gives the same numbers as ever and can be put back', () => {
    const rng = mulberry32(42);
    expect([rng(), rng()]).toEqual([0.6011037519201636, 0.44829055899754167]);
    const state = rng.getState();
    const next = [rng(), rng(), rng()];
    expect(next.slice(0, 2)).toEqual([0.8524657934904099, 0.6697340414393693]);
    rng.setState(state);
    expect([rng(), rng(), rng()]).toEqual(next);
  });
});

describe('snapshot and restore', () => {
  it.each([0, 1, 700, 1500, 3000])('plays the same from step %d, again and again', (start) => {
    const sim = createSimulation(raid(), bumpy);
    advanceSteps(sim, start);
    const saved = sim.snapshot();
    const atSave = digest(sim);

    const play = (): { events: SimEvent[]; end: string; report: Report } => {
      const events = advanceSteps(sim, 2000, 7);
      return { events, end: digest(sim), report: sim.report() };
    };
    const first = play();
    expect(first.events.length).toBeGreaterThan(5);
    for (let again = 0; again < 2; again++) {
      sim.restore(saved);
      expect(digest(sim)).toBe(atSave);
      expect(play()).toEqual(first);
    }
  });

  it('keeps the arrays and the units, and re-links what refers to what', () => {
    const sim = createSimulation(raid(), flatTerrain());
    const events: SimEvent[] = [];
    // Stop at a moment when shots are in the air.
    while (sim.interceptors.length < 2 && !sim.finished) events.push(...sim.advance(STEP));
    expect(sim.interceptors.length).toBeGreaterThanOrEqual(2);

    const arrays = [sim.threats, sim.interceptors, sim.debris, sim.sites, sim.defences, sim.launchers];
    const units = [...sim.sites, ...sim.defences, ...sim.launchers];
    const flying = [...sim.threats];
    const reloads = sim.defences.map((d) => d.reload);
    const saved = sim.snapshot();
    advanceSteps(sim, 4000);
    sim.restore(saved);

    expect([sim.threats, sim.interceptors, sim.debris, sim.sites, sim.defences, sim.launchers]).toEqual(arrays);
    [sim.threats, sim.interceptors, sim.debris, sim.sites, sim.defences, sim.launchers].forEach((a, i) =>
      expect(a).toBe(arrays[i]),
    );
    [...sim.sites, ...sim.defences, ...sim.launchers].forEach((u, i) => expect(u).toBe(units[i]));
    expect(sim.threats.map((t) => t.id)).toEqual(flying.map((t) => t.id));
    expect(sim.defences.map((d) => d.reload)).toEqual(reloads);

    // The counts that interceptors keep up to date stay right after the restore, which
    // they only do if each one holds the restored threat and its battery.
    while (!sim.finished) {
      sim.advance(STEP);
      for (const t of sim.threats) {
        expect(t.assigned).toBe(sim.interceptors.filter((i) => i.threatId === t.id).length);
      }
      for (const d of sim.defences) {
        expect(d.busyChannels).toBe(sim.interceptors.filter((i) => i.defenceId === d.id).length);
      }
    }
  });

  it('does not let later play reach into a snapshot', () => {
    const sim = createSimulation(raid(), bumpy);
    advanceSteps(sim, 1200);
    const saved = sim.snapshot();
    const same = (): string => JSON.stringify(saved, brief);
    const text = same();
    advanceSteps(sim, 3000);
    expect(same()).toBe(text);
    sim.restore(saved);
    advanceSteps(sim, 3000);
    expect(same()).toBe(text);
  });

  it('carries a target that is gone while a shot at it is still in the air', () => {
    const sim = createSimulation(raid(), flatTerrain());
    const orphaned = (): boolean => sim.interceptors.some((i) => !sim.threats.some((t) => t.id === i.threatId));
    // Priority puts two shots on a threat, so that one can outlive it by a step.
    while (!orphaned() && !sim.finished) {
      sim.advance(STEP);
      for (const t of sim.threats) sim.setPriority(t.id, true);
    }
    expect(orphaned()).toBe(true);
    const saved = sim.snapshot();
    const play = (): { events: SimEvent[]; end: string } => ({
      events: advanceSteps(sim, 400, 1),
      end: digest(sim),
    });
    const first = play();
    expect(first.events.some((e) => e.type === 'selfDestruct' && e.reason === 'threatGone')).toBe(true);
    sim.restore(saved);
    expect(play()).toEqual(first);
  });

  it('only takes back its own snapshots', () => {
    const a = createSimulation(raid(), flatTerrain());
    const b = createSimulation(raid(), flatTerrain());
    expect(() => b.restore(a.snapshot())).toThrow('not made by this simulation');
  });
});

const PLACES: readonly LonLat[] = [HOME, { lon: -0.1, lat: 51.5 }, { lon: 139.7, lat: 35.7 }, { lon: 179.99, lat: -20 }];

interface Point {
  step: number;
  events: number;
  digest: string;
  report: Report;
}

/** What the random games happened to include, so that the test says so if it stops covering it. */
const seen = { debris: 0, lowFlight: 0, restores: 0, finished: 0 };

function note(sim: Simulation): void {
  if (sim.debris.length > 0) seen.debris++;
  if (sim.threats.some((t) => t.kind === 'cruise' || t.kind === 'drone')) seen.lowFlight++;
  if (sim.finished) seen.finished++;
}

/** Batteries told to hold and threats given priority, by the compare point they happen at. */
function playerInput(sim: Simulation, point: number, seed: number): void {
  const pick = mulberry32(seed * 1000 + point);
  if (pick() < 0.4) {
    const d = sim.defences[Math.floor(pick() * sim.defences.length)]!;
    sim.setDefenceMode(d.id, pick() < 0.4 ? 'hold' : 'auto');
  }
  const threat = sim.threats[Math.floor(pick() * sim.threats.length)];
  if (threat && pick() < 0.6) sim.setPriority(threat.id, pick() < 0.8);
}

/**
 * Plays a quick-start game straight through, then again with snapshots taken and
 * gone back to at random, and compares the two at every point.
 */
function compare(seed: number, difficulty: Difficulty, terrain: HeightField, inputs: boolean): void {
  const rng = mulberry32(seed ^ 0xabcd);
  const place = PLACES[seed % PLACES.length]!;
  const game = quickStart(place, difficulty, seed, terrain);

  // Compare points, in steps: some close together (within one fight), some far apart.
  const points: number[] = [0];
  for (let step = 0; step < 60_000 && points.length < 70; ) {
    step += 1 + Math.floor(rng() < 0.5 ? rng() * 60 : rng() * 1800);
    points.push(step);
  }

  const straight = createSimulation(game, terrain);
  const events: SimEvent[] = [];
  const expected: Point[] = points.map((step, i) => {
    events.push(...advanceSteps(straight, step - stepOf(straight)));
    if (inputs) playerInput(straight, i, seed);
    return { step, events: events.length, digest: digest(straight), report: straight.report() };
  });

  const sim = createSimulation(game, terrain);
  const got: SimEvent[] = [];
  const saved = new Map<number, ReturnType<Simulation['snapshot']>>();
  let restores = 0;
  for (let i = 0; i < points.length; i++) {
    const want = expected[i]!;
    got.push(...advanceSteps(sim, want.step - stepOf(sim), 1 + Math.floor(rng() * 200)));
    if (inputs) playerInput(sim, i, seed);
    expect(got.length).toBe(want.events);
    expect(digest(sim)).toBe(want.digest);
    expect(sim.report()).toEqual(want.report);
    note(sim);
    // A snapshot here holds this point's inputs already.
    if (rng() < 0.5) saved.set(i, sim.snapshot());
    if (restores < 16 && saved.size > 0 && rng() < 0.25) {
      const keys = [...saved.keys()];
      const back = keys[Math.floor(rng() * keys.length)]!;
      sim.restore(saved.get(back)!); // usually older; after an earlier jump back, maybe later
      got.splice(0, Infinity, ...events.slice(0, expected[back]!.events));
      expect(digest(sim)).toBe(expected[back]!.digest);
      expect(stepOf(sim)).toBe(expected[back]!.step);
      i = back;
      restores++;
      seen.restores++;
    }
  }
  expect(got).toEqual(events);
  expect(events.length).toBeGreaterThan(0);
}

describe('interrupted runs', () => {
  const cases = (['easy', 'medium', 'hard'] as const).flatMap((difficulty) =>
    (['flat', 'bumpy'] as const).flatMap((ground) =>
      [1, 2, 3].map((n) => ({ difficulty, ground, seed: n * 7 + (difficulty === 'hard' ? 2 : 0) + n })),
    ),
  );

  it.each(cases)('$difficulty on $ground ground, seed $seed', ({ difficulty, ground, seed }) => {
    compare(seed, difficulty, ground === 'flat' ? flatTerrain(10) : bumpy, seed % 2 === 0);
  }, 120_000);

  it.each([101, 202, 303])('with player inputs at the same times (seed %d)', (seed) => {
    compare(seed, 'hard', bumpy, true);
  }, 120_000);

  it('has been through debris, low flights, restores and the end', () => {
    for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThan(0);
  });
});
