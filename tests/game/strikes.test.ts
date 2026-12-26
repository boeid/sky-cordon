/** A launcher with several strikes sends its missiles one after another. */
import { describe, expect, it } from 'vitest';
import { createSimulation, flatTerrain } from '../../src/game';
import type { Scenario, ScenarioLauncher, SimEvent, Simulation, StrikeOrder } from '../../src/game';
import { between, seededRandom } from '../helpers/random';
import { at, launcher, ofType, run, runToEnd, scenario, site } from './helpers';

type Strike = Partial<Omit<StrikeOrder, 'id'>>;

/** A launcher with strikes `<id>1`, `<id>2` and so on, all on the same site. */
function battery(id: string, strikes: readonly Strike[], km = 200, bearing = 0): ScenarioLauncher {
  const made = launcher(id, 'ballistic', at(km, bearing), 's');
  made.orders = strikes.map((s, i) => ({ id: `${id}${i + 1}`, targetId: 's', count: 2, startTime: 0, interval: 5, ...s }));
  return made;
}

const sent = (...launchers: ScenarioLauncher[]): Scenario => scenario({ sites: [site('s')], launchers });

/** Each launch as "time strike". */
const launches = (events: readonly SimEvent[]): string[] => ofType(events, 'launch').map((e) => `${e.time} ${e.orderId}`);
const played = (...launchers: ScenarioLauncher[]): string[] => launches(run(sent(...launchers)).events);

describe('several strikes from one launcher', () => {
  it('take turns, a second apart', () => {
    expect(played(battery('a', [{}, {}, {}, {}]))).toEqual([
      '0 a1', '1 a2', '2 a3', '3 a4', '5 a1', '6 a2', '7 a3', '8 a4',
    ]);
  });

  it('send first what has waited longest, then what has sent less, then by the list', () => {
    // At 5 s all three are due: the second since 2 s, then the third, which has sent nothing, before the first.
    const events = played(
      battery('a', [{ interval: 5 }, { startTime: 2, count: 1 }, { startTime: 5, count: 1 }]),
      battery('b', [{ count: 1 }, { count: 1 }]),
    );
    expect(events).toEqual(['0 a1', '0 b1', '1 b2', '2 a2', '5 a3', '6 a1']);
    // At 2 s the second has been due since 0.5 s, so it goes before the first, due since 0.7 s with nothing sent.
    const waited = battery('a', [{ startTime: 0.7, count: 1 }, { count: 2, interval: 0.5 }, { count: 1 }]);
    expect(played(waited)).toEqual(['0 a2', '1 a3', '2 a2', '3 a1']);
  });

  it('keep the interval after a wait, without catching up', () => {
    const events = played(battery('a', [{ count: 1 }, { count: 3, interval: 1.5 }]));
    expect(events).toEqual(['0 a1', '1 a2', '2.5 a2', '4 a2']);
  });

  it('let the rounds of one strike keep their own interval, also 0', () => {
    expect(played(battery('a', [{ count: 5, interval: 0 }]))).toEqual(Array<string>(5).fill('0 a1'));
    expect(played(battery('a', [{ count: 3, interval: 0 }, { count: 1, startTime: 30 }]))).toEqual([
      '0 a1', '0 a1', '0 a1', '30 a2',
    ]);
    expect(played(battery('a', [{ count: 3, interval: 0.25 }]))).toEqual(['0 a1', '0.25 a1', '0.5 a1']);
    // Two that are both due all the time take turns.
    expect(played(battery('a', [{ count: 3, interval: 0 }, { count: 3, interval: 0 }]))).toEqual([
      '0 a1', '1 a2', '2 a1', '3 a2', '4 a1', '5 a2',
    ]);
  });

  it('leave at their own times when those are far enough apart', () => {
    const strikes: Strike[] = [{ interval: 10 }, { startTime: 3, interval: 10 }, { startTime: 6, interval: 10 }];
    expect(played(battery('a', strikes))).toEqual(['0 a1', '3 a2', '6 a3', '10 a1', '13 a2', '16 a3']);
  });

  it('do not hold up other launchers', () => {
    const events = played(...['a', 'b', 'c'].map((id, i) => battery(id, [{}, {}], 200, 40 * i)));
    expect(events.slice(0, 6)).toEqual(['0 a1', '0 b1', '0 c1', '1 a2', '1 b2', '1 c2']);
    expect(events).toHaveLength(12);
  });

  it('are never closer than a second, whatever the times', () => {
    const random = seededRandom(5);
    for (let game = 0; game < 20; game++) {
      const strikes = Array.from({ length: 2 + Math.floor(random() * 6) }, () => ({
        count: 1 + Math.floor(random() * 3),
        startTime: Math.floor(random() * 8) / 2,
        interval: [0, 0.3, 1, 2.03, 7][Math.floor(random() * 5)]!,
      }));
      const events = ofType(run(sent(battery('a', strikes, between(random, 100, 500)))).events, 'launch');
      expect(events).toHaveLength(strikes.reduce((n, s) => n + s.count, 0));
      events.slice(1).forEach((e, i) => {
        const before = events[i]!;
        if (e.orderId !== before.orderId) expect(e.time - before.time).toBeGreaterThanOrEqual(1 - 1e-9);
      });
      // No round leaves before its time, nor sooner after the last of its strike than the interval.
      strikes.forEach((s, k) => {
        const times = events.filter((e) => e.orderId === `a${k + 1}`).map((e) => e.time);
        expect(times).toHaveLength(s.count);
        expect(times[0]).toBeGreaterThanOrEqual(s.startTime);
        times.slice(1).forEach((t, i) => expect(t - times[i]!).toBeGreaterThanOrEqual(Math.floor(s.interval * 20) / 20 - 1e-9));
      });
    }
  });
});

/** Waits, pauses, rounds that leave together, and a launcher that starts late. */
const busy = (): Scenario =>
  sent(
    battery('a', [{}, { count: 3, interval: 0 }, { count: 2, interval: 0.7 }, { startTime: 90 }]),
    battery('b', [{ startTime: 400, count: 3, interval: 0 }, { startTime: 400 }], 300, 90),
  );

/** Every step on its own, so that none can be passed over. */
function stepByStep(sim: Simulation): SimEvent[] {
  const events: SimEvent[] = [];
  while (!sim.finished) events.push(...sim.advance(0.05));
  return events;
}

describe('the next launch of a launcher that has to wait', () => {
  it('is told as it will be', () => {
    const sim = createSimulation(busy(), flatTerrain());
    const told: number[] = [];
    const seen: number[] = [];
    for (let next = sim.nextScheduledLaunch(); next !== null; next = sim.nextScheduledLaunch()) {
      told.push(next + 0); // -0 at the very start
      // Just before it nothing happens, and then it does.
      expect(ofType(sim.advance(next - sim.time - 0.05), 'launch')).toEqual([]);
      // What is due at the very start leaves with the first step.
      seen.push(...new Set(ofType(sim.advance(Math.max(next - sim.time, 0.05)), 'launch').map((e) => e.time)));
    }
    expect(seen).toEqual(told);
  });

  it('is found by passing over idle time as by stepping through it', () => {
    const jumped = createSimulation(busy(), flatTerrain());
    expect(runToEnd(jumped, 20_000, 10_000)).toEqual(stepByStep(createSimulation(busy(), flatTerrain())));
  });

  it('is the same after going back', () => {
    const sim = createSimulation(busy(), flatTerrain());
    const all = runToEnd(createSimulation(busy(), flatTerrain()), 20_000, 0.05);
    for (const at of [0.05, 0.5, 1, 1.5, 4.95, 6]) {
      sim.advance(at - sim.time);
      const saved = sim.snapshot();
      const next = sim.nextScheduledLaunch();
      const first = runToEnd(sim, 20_000, 0.05);
      expect(launches(first)).toEqual(launches(all).filter((l) => Number(l.split(' ')[0]) > at));
      sim.restore(saved);
      expect(sim.nextScheduledLaunch()).toBe(next);
      expect(runToEnd(sim, 20_000, 0.05)).toEqual(first);
      sim.restore(saved);
    }
  });
});
