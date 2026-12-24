import { describe, expect, it } from 'vitest';

import { DEFAULT_CATALOG, createSimulation, flatTerrain, toVec } from '../../src/game';
import type { SimEvent, Simulation, Vec3 } from '../../src/game';
import { timeToTarget } from '../../src/game/guidance';
import { MIN_CLOSING_SPEED } from '../../src/game/rules';
import { at, defence, launcher, scenario, site } from './helpers';

/** A ballistic missile and drones against two batteries. */
const raid = () =>
  scenario({
    sites: [site('s')],
    defences: [defence('a', 'mediumRange', at(2, 0)), defence('h', 'highAltitude', at(3, 180))],
    launchers: [
      launcher('v', 'ballistic', at(250, 90), 's'),
      launcher('w', 'drone', at(30, 90), 's', { count: 4, interval: 3 }),
    ],
  });

/** Steps until something flies for Blue. */
function firstShot(sim: Simulation): void {
  while (sim.interceptors.length === 0 && !sim.finished) sim.advance(0.05);
}

describe('time to go of an interceptor', () => {
  it('is the distance over the closing speed, at full speed and straight at the threat', () => {
    const from: Vec3 = [0, 0, 0];
    // Coming towards at 200, going away at 300, sideways.
    expect(timeToTarget(from, 800, [10_000, 0, 0], [-200, 0, 0])).toBeCloseTo(10, 9);
    expect(timeToTarget(from, 800, [10_000, 0, 0], [300, 0, 0])).toBeCloseTo(20, 9);
    expect(timeToTarget(from, 800, [10_000, 0, 0], [0, 500, 0])).toBeCloseTo(12.5, 9);
  });

  it('closes at no less than the floor, also on a threat that gets away', () => {
    expect(timeToTarget([0, 0, 0], 800, [10_000, 0, 0], [2000, 0, 0])).toBeCloseTo(10_000 / MIN_CLOSING_SPEED, 9);
  });

  it('counts full speed from the launch on, though the interceptor is still slow', () => {
    const sim = createSimulation(raid(), flatTerrain());
    firstShot(sim);
    const it0 = sim.interceptors[0]!;
    const threat = sim.threats.find((t) => t.id === it0.threatId)!;
    const speed = DEFAULT_CATALOG.defences[it0.kind].weapon as { speed: number };
    expect(it0.speed).toBeLessThan(speed.speed / 2);
    const [a, b] = [it0.pos, threat.pos].map((p) => toVec(p.lon, p.lat, p.h)) as [Vec3, Vec3];
    const range = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    // Within the threat's own speed of the plain figure, whatever its course.
    expect(it0.timeToTarget).toBeGreaterThan(range / (speed.speed + threat.speed) - 1e-6);
    expect(it0.timeToTarget).toBeLessThan(range / (speed.speed - threat.speed) + 1e-6);
    expect([it0.threatKind, it0.hitChance]).toEqual([
      threat.kind,
      DEFAULT_CATALOG.defences[it0.kind].weapon!.hitChance[threat.kind],
    ]);
  });

  it('counts down steadily to the meeting', () => {
    const sim = createSimulation(raid(), flatTerrain());
    firstShot(sim);
    const id = sim.interceptors[0]!.id;
    const start = sim.time;
    const seen: [number, number][] = [];
    let it0 = sim.interceptors.find((i) => i.id === id);
    while (it0) {
      seen.push([sim.time, it0.timeToTarget]);
      sim.advance(0.5);
      it0 = sim.interceptors.find((i) => i.id === id);
    }
    const flight = sim.time - start;
    // The first figure is already about right: the ramp and the climb cost a few seconds.
    expect(Math.abs(seen[0]![1] - flight)).toBeLessThan(6);
    for (let i = 1; i < seen.length; i++) expect(seen[i]![1]).toBeLessThan(seen[i - 1]![1]);
    expect(seen.at(-1)![1]).toBeLessThan(1.5);
  });

  it('decides nothing: a run plays the same with the number spoilt', () => {
    const play = (spoil: boolean): SimEvent[] => {
      const sim = createSimulation(raid(), flatTerrain());
      const events: SimEvent[] = [];
      while (!sim.finished && sim.time < 2000) {
        events.push(...sim.advance(0.05));
        if (spoil) for (const i of sim.interceptors) (i as { timeToTarget: number }).timeToTarget = Number.NaN;
      }
      return events;
    };
    const events = play(false);
    expect(events.some((e) => e.type === 'interceptorLaunched')).toBe(true);
    expect(play(true)).toEqual(events);
  });
});
