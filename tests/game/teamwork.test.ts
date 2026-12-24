import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, createSimulation, flatTerrain, withCatalogValue } from '../../src/game';
import type { Scenario, SimEvent } from '../../src/game';
import { at, defence, launcher, ofType, run, scenario, site, withHitChance } from './helpers';

const facing = (id: string, km: number, bearingDeg: number, facingDeg: number) => ({
  ...defence(id, 'longRange', at(km, bearingDeg)),
  facingDeg,
});
const launches = (events: readonly SimEvent[]) => ofType(events, 'interceptorLaunched');

describe('batteries that share out the threats', () => {
  it('send the nearest one that can shoot', () => {
    // The far battery comes first in the list, and is first to look.
    const s = scenario({
      sites: [site('s')],
      defences: [defence('far', 'mediumRange', at(12, 270)), defence('near', 'mediumRange', at(12, 90))],
      launchers: [launcher('l', 'drone', at(60, 90), 's')],
    });
    const [first] = launches(run(s).events);
    expect(first!.defenceId).toBe('near');
    expect(first!.helps).toBeNull();
  });

  it('take one threat each', () => {
    // Two drones side by side, each nearer to another battery.
    const s = scenario({
      sites: [site('s')],
      defences: [defence('north', 'mediumRange', at(8, 0)), defence('south', 'mediumRange', at(8, 180))],
      launchers: [
        launcher('a', 'drone', at(60, 80), 's'),
        launcher('b', 'drone', at(60, 100), 's'),
      ],
    });
    const { events } = run(s, withHitChance(1));
    const from = new Map(ofType(events, 'launch').map((e) => [e.threatId, e.launcherId]));
    const taken = launches(events).map((e) => [from.get(e.threatId), e.defenceId]);
    expect(taken.sort()).toEqual([['a', 'north'], ['b', 'south']]);
  });

  it('never have two of them after the same threat', () => {
    const s = crowd(16);
    const sim = createSimulation(s, flatTerrain());
    while (!sim.finished) {
      sim.advance(0.25);
      const after = sim.interceptors.map((i) => i.threatId);
      expect(new Set(after).size).toBe(after.length);
    }
  });

  it('leave a threat to the kind that is much better against it, and to the nearer one of kinds alike', () => {
    // Against a ballistic missile a long-range battery hits far more often than a medium-range one standing nearer.
    const s = scenario({
      sites: [site('s')],
      defences: [defence('medium', 'mediumRange', at(3, 90)), facing('long', 3, 270, 90)],
      launchers: [launcher('l', 'ballistic', at(300, 90), 's')],
    });
    expect(launches(run(s).events)[0]!.defenceId).toBe('long');
    // Against a drone the two kinds are about as good, so the nearer one takes it although it hits a little less often.
    const drone = scenario({
      sites: [site('s')],
      defences: [defence('short', 'shortRange', at(4, 270)), defence('medium', 'mediumRange', at(1, 90))],
      launchers: [launcher('l', 'drone', at(60, 90), 's')],
    });
    expect(launches(run(drone).events)[0]!.defenceId).toBe('medium');
  });

  it('do not wait for a more urgent threat that nobody can reach', () => {
    // The first drone comes down on a site beyond the battery's range, but is seen by a radar there.
    const s = scenario({
      sites: [site('s'), site('far', at(70, 270))],
      defences: [defence('battery', 'mediumRange', at(1)), defence('radar', 'radar', at(70, 270))],
      launchers: [launcher('a', 'drone', at(100, 270), 'far'), launcher('b', 'drone', at(45, 90), 's')],
    });
    const sim = createSimulation(s, flatTerrain());
    sim.advance(80);
    expect(sim.threats.map((t) => t.seen)).toEqual([true, true]);
    expect(sim.threats[0]!.timeToImpact).toBeLessThan(sim.threats[1]!.timeToImpact);
    expect(sim.interceptors.map((i) => i.threatId)).toEqual([sim.threats[1]!.id]);
  });
});

/** Ballistic missiles from the east at a city with one long-range battery beside it and another 20 km further back. */
function crowd(count: number, secondFacing = 90): Scenario {
  return scenario({
    sites: [site('s')],
    defences: [facing('front', 3, 90, 90), facing('back', 20, 270, secondFacing)],
    // One launcher sends eight at most.
    launchers: Array.from({ length: Math.ceil(count / 8) }, (_, i) =>
      launcher(`l${i}`, 'ballistic', at(300 + i, 90), 's', { count: Math.min(8, count - 8 * i), interval: 0 }),
    ),
  });
}

describe('a battery that has its hands full', () => {
  it('is helped by another that can reach the rest', () => {
    const shots = launches(run(crowd(16)).events);
    const helped = shots.filter((e) => e.helps !== null);
    expect(shots.some((e) => e.defenceId === 'front')).toBe(true);
    expect(helped.length).toBeGreaterThan(0);
    for (const e of helped) expect([e.defenceId, e.helps]).toEqual(['back', 'front']);
  });

  it('lets fewer through with help than alone', () => {
    const through = (s: Scenario): number => {
      let impacts = 0;
      for (let seed = 1; seed <= 30; seed++) impacts += ofType(run({ ...s, seed }).events, 'impact').length;
      return impacts;
    };
    const both = crowd(16);
    const alone = { ...both, defences: both.defences.slice(0, 1) };
    expect(through(both)).toBeLessThan(through(alone) * 0.9);
  }, 60_000);

  it('gets no help from one whose fan looks away, or that is told to hold fire', () => {
    const away = launches(run(crowd(16, 270)).events);
    expect(new Set(away.map((e) => e.defenceId))).toEqual(new Set(['front']));
    const s = crowd(16);
    s.defences[1]!.mode = 'hold';
    expect(new Set(launches(run(s).events).map((e) => e.defenceId))).toEqual(new Set(['front']));
  });

  it('is not said to be helped when it was never busy', () => {
    expect(launches(run(crowd(1)).events).every((e) => e.helps === null)).toBe(true);
    // Reloading is not having its hands full: this one could always take on more in a moment.
    const field = CATALOG_FIELDS.find((f) => f.kind === 'longRange' && f.key === 'weapon.channels')!;
    const shots = launches(run(crowd(16), withCatalogValue(DEFAULT_CATALOG, field, 50)).events);
    expect(new Set(shots.map((e) => e.defenceId)).size).toBe(2);
    expect(shots.every((e) => e.helps === null)).toBe(true);
  });
});

describe('a threat the player gives priority', () => {
  it('gets two interceptors at a time, from two batteries when there are two', () => {
    const sim = createSimulation(crowd(1), flatTerrain());
    while (sim.threats.length === 0) sim.advance(0.05);
    sim.setPriority(sim.threats[0]!.id, true);
    while (sim.interceptors.length === 0 && !sim.finished) sim.advance(0.05);
    sim.advance(0.5);
    expect(sim.interceptors.map((i) => i.defenceId).sort()).toEqual(['back', 'front']);
  });

  it('counts the one that is on its way when the priority comes late', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [1, 2, 3].map((km) => defence(`m${km}`, 'mediumRange', at(km, 270))),
      launchers: [launcher('l', 'cruise', at(60, 270), 's')],
    });
    const sim = createSimulation(s, flatTerrain());
    while (sim.interceptors.length === 0) sim.advance(0.25);
    // Until the other two batteries can reach it as well.
    sim.advance(12);
    expect(sim.threats[0]!.assigned).toBe(1);
    sim.setPriority(sim.threats[0]!.id, true);
    sim.advance(0.5);
    expect(sim.threats[0]!.assigned).toBe(2);
    expect(sim.interceptors).toHaveLength(2);
  });
});
