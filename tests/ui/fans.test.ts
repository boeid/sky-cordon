import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, createSimulation, flatTerrain, withCatalogValue } from '../../src/game';
import type { Scenario } from '../../src/game';
import { compassPoint, fanStatus, fanUnits, secondsLeft } from '../../src/ui/fans';

const pos = { lon: 10, lat: 45 };
const scenario: Scenario = {
  version: 1,
  name: 'test',
  seed: 1,
  sites: [{ id: 's1', kind: 'city', pos }],
  defences: [
    { id: 'd1', kind: 'longRange', pos, mode: 'auto', facingDeg: 312, facing2Deg: 95 },
    { id: 'd2', kind: 'mediumRange', pos, mode: 'auto' },
    { id: 'd3', kind: 'longRange', pos, mode: 'auto', fan: 2 },
    { id: 'd4', kind: 'highAltitude', pos, mode: 'auto' },
  ],
  launchers: [],
};
const start = () => createSimulation(scenario, flatTerrain(), DEFAULT_CATALOG);
const units = (sim: ReturnType<typeof start>) => fanUnits(scenario, DEFAULT_CATALOG, sim.defences);

describe('the countdown of a fan change', () => {
  it('counts whole seconds down as a timer does', () => {
    expect([10, 9.95, 9, 7.05, 0.05, 0].map(secondsLeft)).toEqual([10, 10, 9, 8, 1, 0]);
  });

  it('says in the panel which fan is on, or which is coming and when', () => {
    expect(fanStatus(1, 0, 10)).toBe('Fan 1 is on. Changing takes 10 s.');
    expect(fanStatus(2, 6.4, 10)).toBe('Switching: 7 s. Fan 2 is coming.');
  });
});

describe('the quick fan buttons', () => {
  it('are one for each unit with fans, numbered where the map numbers them', () => {
    expect(units(start()).map((u) => [u.id, u.number, u.fan, u.other, u.left])).toEqual([
      ['d1', 1, 1, 2, 0],
      ['d3', 2, 2, 1, 0],
      ['d4', null, 1, 2, 0],
    ]);
  });

  it('name the unit, the fan that is on, where it looks and what a tap does', () => {
    const [first, second] = units(start());
    expect(first!.label).toBe('Long-range battery 1: fan 1, facing north-west, is on. Tap to change to fan 2, facing east');
    expect([first!.looks, second!.looks]).toEqual(['NW', 'S']);
  });

  it('round the direction to one of eight compass points', () => {
    expect([0, 22, 23, 90, 180.4, 225, 337, 338, 359.9, -45].map((deg) => compassPoint(deg).short)).toEqual([
      'N', 'N', 'NE', 'E', 'S', 'SW', 'NW', 'N', 'N', 'NW',
    ]);
  });

  it('count down while the unit changes, and then show the new fan', () => {
    const sim = start();
    sim.switchFan('d1', 2);
    sim.advance(3);
    const changing = units(sim)[0]!;
    expect([changing.fan, changing.other, changing.left]).toEqual([2, 1, 7]);
    expect(changing.share).toBeCloseTo(0.7, 6);
    expect(changing.label).toBe(
      'Long-range battery 1: changing to fan 2, facing east, 7 s left. Tap to change back to fan 1, facing north-west',
    );
    sim.advance(7);
    expect([units(sim)[0]!.fan, units(sim)[0]!.left, units(sim)[0]!.share]).toEqual([2, 0, 0]);
  });

  it('go by the time the run started with, not by a number edited since', () => {
    const slow = withCatalogValue(DEFAULT_CATALOG, CATALOG_FIELDS.find((f) => f.kind === 'longRange' && f.key === 'fanSwitchS')!, 40);
    const sim = createSimulation(scenario, flatTerrain(), slow);
    sim.switchFan('d1', 2);
    sim.advance(10);
    expect(units(sim)[0]).toMatchObject({ left: 30, share: 0.75 });
  });

  it('leave out a destroyed unit', () => {
    const [first, ...rest] = start().defences;
    const down = [{ ...first!, id: 'd1', alive: false }, ...rest];
    expect(fanUnits(scenario, DEFAULT_CATALOG, down).map((u) => u.id)).toEqual(['d3', 'd4']);
  });
});
