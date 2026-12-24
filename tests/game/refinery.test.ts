import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, flatTerrain, generateAttack, quickStart } from '../../src/game';
import { at, launcher, ofType, run, scenario, site, HOME } from './helpers';

const flat = flatTerrain(10);

describe('the oil refinery', () => {
  it('is the fifth site, after the harbour, with 90 hit points', () => {
    expect(Object.keys(DEFAULT_CATALOG.sites)).toEqual(['city', 'airfield', 'power', 'harbour', 'refinery']);
    expect(DEFAULT_CATALOG.sites.refinery).toEqual({ name: 'Oil refinery', hp: 90 });
    const fields = CATALOG_FIELDS.filter((f) => f.kind === 'refinery');
    expect(fields.map((f) => [f.group, f.key])).toEqual([['site', 'hp']]);
  });

  it('is damaged and destroyed like any other site', () => {
    const s = scenario({
      sites: [site('s', HOME, 'refinery')],
      launchers: [launcher('l', 'cruise', at(40), 's', { count: 2, interval: 5 })],
    });
    const { sim, events } = run(s);
    expect(ofType(events, 'impact').map((e) => e.damage[0]?.hp)).toEqual([45, 0]);
    expect(ofType(events, 'siteDestroyed').map((e) => e.kind)).toEqual(['refinery']);
    expect(sim.report().sites).toEqual([{ id: 's', kind: 'refinery', hp: 0, maxHp: 90 }]);
    expect(sim.report().stars).toBe(0);
  });

  it('is attacked by a generated attack', () => {
    const s = scenario({ sites: [site('s', HOME, 'refinery')] });
    const orders = generateAttack(s, 'medium', flat).launchers.flatMap((l) => l.orders);
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every((o) => o.targetId === 's')).toBe(true);
  });

  it('is not part of a quick start, which keeps its three sites', () => {
    const made = quickStart({ lon: 10, lat: 46 }, 'medium', 3, flat);
    expect(made.sites.map((x) => x.kind)).toEqual(['city', 'airfield', 'power']);
  });
});
