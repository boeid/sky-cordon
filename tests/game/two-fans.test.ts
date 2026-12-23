import { describe, expect, it } from 'vitest';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  createSimulation,
  facingOf,
  flatTerrain,
  sectorOf,
  withCatalogValue,
} from '../../src/game';
import type { DefenceKind, FanNumber, ScenarioDefence, SimEvent, Simulation } from '../../src/game';
import { at, defence, launcher, ofType, runToEnd, scenario, site } from './helpers';

const field = (kind: string, key: string) => CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;

/** Fan 1 looks east and fan 2 west. */
const twoWays = (kind: DefenceKind = 'highAltitude', fan?: FanNumber): ScenarioDefence => ({
  ...defence('d', kind),
  facingDeg: 90,
  facing2Deg: 270,
  ...(fan && { fan }),
});

/** Ballistic missiles from the west, at a unit whose fan 1 looks east. */
function fromTheWest(unit: ScenarioDefence, count = 1): Simulation {
  const s = scenario({
    sites: [site('s')],
    defences: [unit],
    launchers: [launcher('l', 'ballistic', at(300, 270), 's', { count, interval: 10 })],
  });
  return createSimulation(s, flatTerrain());
}

const shots = (events: readonly SimEvent[]): number => ofType(events, 'interceptorLaunched').length;
const live = (sim: Simulation) => sim.defences[0]!;

describe('the two fans of a unit', () => {
  it('belong to the long-range and high-altitude batteries, with 10 s to change', () => {
    for (const kind of ['longRange', 'highAltitude'] as const) {
      const spec = DEFAULT_CATALOG.defences[kind];
      expect(sectorOf(spec, twoWays(kind))).toEqual({ facingDeg: 90, sectorDeg: 120 });
      expect(sectorOf(spec, twoWays(kind, 2))).toEqual({ facingDeg: 270, sectorDeg: 120 });
      expect(spec.fanSwitchS).toBe(10);
    }
    for (const kind of ['radar', 'mediumRange', 'shortRange', 'gun'] as const) {
      expect(sectorOf(DEFAULT_CATALOG.defences[kind], twoWays(kind))).toBeNull();
    }
  });

  it('look opposite ways when only the first has been pointed', () => {
    expect(facingOf({ facingDeg: 30 }, 2)).toBe(210);
    expect(facingOf({ facingDeg: 200 }, 2)).toBe(20);
    expect(facingOf({}, 1)).toBe(0);
    expect(facingOf({}, 2)).toBe(180);
    expect(facingOf({ facingDeg: 30, facing2Deg: 40 }, 2)).toBe(40);
  });

  it('are used one at a time: the wrong one sees nothing and lets everything through', () => {
    const wrong = runToEnd(fromTheWest(twoWays(), 3));
    expect(ofType(wrong, 'detected')).toHaveLength(0);
    expect(shots(wrong)).toBe(0);
    expect(ofType(wrong, 'impact')).toHaveLength(3);
    const right = runToEnd(fromTheWest(twoWays('highAltitude', 2), 3));
    expect(ofType(right, 'detected')).toHaveLength(3);
    expect(shots(right)).toBeGreaterThan(0);
  });
});

describe('changing fans during a run', () => {
  it('takes ten seconds, in which the unit neither sees nor shoots', () => {
    const sim = fromTheWest(twoWays());
    // In the air and high enough to be seen by the other fan at once.
    sim.advance(60);
    expect(sim.threats[0]!.seen).toBe(false);
    sim.switchFan('d', 2);
    expect(live(sim)).toMatchObject({ fan: 2, switching: 10 });
    const during = sim.advance(9.95);
    expect(live(sim).switching).toBeCloseTo(0.05, 9);
    expect(during).toEqual([]);
    const after = sim.advance(2);
    expect(live(sim).switching).toBe(0);
    expect(ofType(after, 'detected')).toHaveLength(1);
    expect(shots([...after, ...runToEnd(sim)])).toBeGreaterThan(0);
  });

  it('blinds the fan that was on as well', () => {
    const sim = fromTheWest(twoWays('highAltitude', 2));
    sim.advance(60);
    expect(sim.threats[0]!.seen).toBe(true);
    sim.switchFan('d', 1);
    // A track is kept for 3 s without being seen.
    expect(ofType(sim.advance(5), 'trackLost')).toHaveLength(1);
  });

  it('takes as long as the unit editor says', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [twoWays()],
      launchers: [launcher('l', 'drone', at(300), 's')],
    });
    for (const seconds of [0, 25]) {
      const catalog = withCatalogValue(DEFAULT_CATALOG, field('highAltitude', 'fanSwitchS'), seconds);
      const sim = createSimulation(s, flatTerrain(), catalog);
      sim.advance(1);
      sim.switchFan('d', 2);
      expect(live(sim).switching).toBe(seconds);
    }
  });

  it('costs nothing when taken back at the same moment, and starts anew when taken back later', () => {
    const sim = fromTheWest(twoWays());
    sim.advance(5);
    sim.switchFan('d', 2);
    sim.switchFan('d', 1);
    expect(live(sim)).toMatchObject({ fan: 1, switching: 0 });
    sim.switchFan('d', 2);
    sim.advance(4);
    sim.switchFan('d', 2);
    expect(live(sim)).toMatchObject({ fan: 2, switching: 6 });
    sim.switchFan('d', 1);
    expect(live(sim)).toMatchObject({ fan: 1, switching: 10 });
    // Back to the switch that was already four seconds old.
    sim.switchFan('d', 2);
    expect(live(sim)).toMatchObject({ fan: 2, switching: 6 });
  });

  it('means nothing to a unit that sees all round or is not there', () => {
    const s = scenario({ sites: [site('s')], defences: [defence('r', 'radar')], launchers: [launcher('l', 'drone', at(40), 's')] });
    const sim = createSimulation(s, flatTerrain());
    sim.advance(1);
    sim.switchFan('r', 2);
    sim.switchFan('nobody', 2);
    sim.advance(1);
    expect(live(sim)).toMatchObject({ fan: null, switching: 0 });
    expect(sim.threats[0]!.seen).toBe(true);
  });

  it('is saved and restored in the middle of a change', () => {
    const sim = fromTheWest(twoWays(), 4);
    sim.advance(50);
    sim.switchFan('d', 2);
    sim.advance(4);
    const saved = sim.snapshot();
    const first = runToEnd(sim);
    expect(shots(first)).toBeGreaterThan(0);
    sim.restore(saved);
    expect(live(sim)).toMatchObject({ fan: 2, switching: 6 });
    expect(runToEnd(sim)).toEqual(first);
    sim.restore(saved);
    sim.switchFan('d', 1);
    expect(live(sim)).toMatchObject({ fan: 1, switching: 10 });
  });

  it('can still be taken back for nothing after a restore to the moment of the order', () => {
    const sim = fromTheWest(twoWays());
    sim.advance(5);
    sim.switchFan('d', 2);
    const saved = sim.snapshot();
    sim.advance(3);
    sim.switchFan('d', 1);
    sim.restore(saved);
    sim.switchFan('d', 1);
    expect(live(sim)).toMatchObject({ fan: 1, switching: 0 });
  });
});
