import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  CATALOG_FIELDS,
  flatTerrain,
  generateAttack,
  groundDistance,
  previewPath,
  ridgeTerrain,
  validateScenario,
  withCatalogValue,
} from '../../src/game';
import type { Difficulty, HeightField, Scenario, ThreatKind } from '../../src/game';
import { HOME, at, defence, launcher, ofType, run, scenario, site } from './helpers';

const flat = flatTerrain();

const base = (): Scenario =>
  scenario({
    seed: 11,
    sites: [site('s'), site('t', at(10, 0), 'harbour')],
    defences: [defence('d', 'radar', at(3))],
  });

describe('validateScenario', () => {
  it('accepts a good scenario', () => {
    const s = base();
    s.launchers.push(launcher('l', 'cruise', at(200), 's', { count: 8 }), launcher('m', 'drone', at(50), 'd'));
    expect(validateScenario(s)).toEqual([]);
  });

  it('lists every kind of problem', () => {
    const s = base();
    s.launchers.push(
      launcher('s', 'drone', at(50), 'nothing'),
      launcher('far', 'rocket', at(200), 's', { count: 25 }),
      launcher('bad', 'drone', at(50), 's', { count: 0 }),
    );
    expect(validateScenario(s).map((p) => [p.code, p.id])).toEqual([
      ['duplicateId', 's'],
      ['missingTarget', 's-o'],
      ['outOfReach', 'far-o'],
      ['overMaximum', 'far-o'],
      ['badValue', 'bad-o'],
    ]);
  });

  it('counts waypoints towards reach', () => {
    const s = base();
    s.launchers.push(launcher('l', 'drone', at(600), 's', { waypoints: [at(600, 270)] }));
    expect(validateScenario(s).map((p) => p.code)).toEqual(['outOfReach']);
  });
});

describe('previewPath', () => {
  it('draws an arc from end to end', () => {
    const path = previewPath('ballistic', at(300), HOME, [], flat, 41);
    expect(path).toHaveLength(41);
    expect(groundDistance(path[0]!, at(300))).toBeLessThan(0.01);
    expect(groundDistance(path.at(-1)!, HOME)).toBeLessThan(0.01);
    expect(path[20]!.h).toBeCloseTo(66_000, 0);
  });

  it('draws a low route that climbs over hills and follows waypoints', () => {
    const ridge = ridgeTerrain({ lon: HOME.lon, heightM: 800, halfWidthM: 10_000 });
    const corner = at(20, 0);
    const path = previewPath('cruise', at(40, 270), at(40), [corner], ridge);
    expect(path).toHaveLength(128);
    expect(Math.min(...path.map((p) => groundDistance(p, corner)))).toBeLessThan(500);
    expect(Math.max(...path.map((p) => p.h))).toBeGreaterThan(800);
    expect(path.at(-1)!.h).toBe(0);
  });

  it('ends where the threat would crash', () => {
    const wall = ridgeTerrain({ lon: HOME.lon, heightM: 4000, halfWidthM: 3_000 });
    const path = previewPath('cruise', at(40, 270), at(40), [], wall);
    expect(groundDistance(path.at(-1)!, HOME)).toBeLessThan(3_000);
  });
});

/** Launch distances in kilometres with the default catalogue. */
const BANDS: Record<ThreatKind, [number, number]> = {
  drone: [40, 120],
  cruise: [80, 300],
  ballistic: [150, 600],
  rocket: [20, 50],
};

describe('generateAttack', () => {
  const count = (s: Scenario, kind: ThreatKind): number[] =>
    s.launchers.filter((l) => l.kind === kind).map((l) => l.orders[0]!.count);

  it.each<[Difficulty, number[], number[], number[], number[]]>([
    ['easy', [6, 6], [2], [], []],
    ['medium', [6, 6, 6], [3, 3, 3], [3], [10, 10]],
    ['hard', [6, 6, 6, 6], [3, 3, 3, 3], [3, 3], [10, 10, 10, 6]],
  ])('builds the %s attack', (difficulty, drone, cruise, ballistic, rocket) => {
    const s = base();
    const made = generateAttack(s, difficulty, flat);
    expect(s.launchers).toHaveLength(0);
    expect(count(made, 'drone')).toEqual(drone);
    expect(count(made, 'cruise')).toEqual(cruise);
    expect(count(made, 'ballistic')).toEqual(ballistic);
    expect(count(made, 'rocket')).toEqual(rocket);
    expect(validateScenario(made)).toEqual([]);
    for (const l of made.launchers) {
      const target = made.sites.find((x) => x.id === l.orders[0]!.targetId)!;
      const km = groundDistance(l.pos, target.pos) / 1000;
      const [lo, hi] = BANDS[l.kind];
      expect(km).toBeGreaterThanOrEqual(lo - 0.001);
      expect(km).toBeLessThanOrEqual(hi + 0.001);
    }
    expect(generateAttack(s, difficulty, flat)).toEqual(made);
    expect(generateAttack({ ...s, seed: 12 }, difficulty, flat)).not.toEqual(made);
  });

  it.each<[Difficulty, number]>([
    ['medium', 18 + 9 + 3 + 20],
    ['hard', 24 + 12 + 6 + 36],
  ])('lands every part of a %s attack within two minutes', (difficulty, rounds) => {
    const made = generateAttack({ ...base(), defences: [] }, difficulty, flat);
    const { sim, events } = run(made);
    expect(sim.finished).toBe(true);
    const times = ofType(events, 'impact').map((e) => e.time);
    // With no defence, every round ends in one impact.
    expect(times).toHaveLength(rounds);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(120);
  }, 60_000);

  it('prefers to launch from land', () => {
    const eastIsLand = { heightAt: (lon: number) => (lon > HOME.lon ? 5 : -100) };
    const made = generateAttack(base(), 'hard', eastIsLand);
    for (const l of made.launchers) expect(l.pos.lon).toBeGreaterThan(HOME.lon);
  });

  it('clamps each launch band into an edited reach', () => {
    let catalog = CATALOG;
    const set = (kind: ThreatKind, key: string, value: number): void => {
      const field = CATALOG_FIELDS.find((f) => f.group === 'launcher' && f.kind === kind && f.key === key)!;
      catalog = withCatalogValue(catalog, field, value);
    };
    set('drone', 'maxReachKm', 30); // wholly below the band
    set('cruise', 'minReachKm', 500); // wholly above the band
    set('ballistic', 'maxReachKm', 200); // the band cut short
    const made = generateAttack(base(), 'medium', flat, catalog);
    expect(validateScenario(made, catalog)).toEqual([]);
    for (const l of made.launchers) {
      const target = made.sites.find((x) => x.id === l.orders[0]!.targetId)!;
      const km = groundDistance(l.pos, target.pos) / 1000;
      if (l.kind === 'drone') expect(km).toBeCloseTo(30, 3);
      if (l.kind === 'cruise') expect(km).toBeCloseTo(500, 3);
      if (l.kind === 'ballistic') {
        expect(km).toBeGreaterThanOrEqual(150 - 0.001);
        expect(km).toBeLessThanOrEqual(200 + 0.001);
      }
    }
  });

  it('draws another launch point when the flight would end early', () => {
    // A wall too steep to climb, 20 km west of the sites: everything low from beyond it is lost.
    const wall = ridgeTerrain({ lon: at(20, 270).lon, heightM: 6000, halfWidthM: 2_000 });
    const land: HeightField = { heightAt: (lon, lat) => Math.max(1, wall.heightAt(lon, lat)) };
    for (let seed = 0; seed < 8; seed++) {
      const made = generateAttack({ ...base(), seed }, 'easy', land);
      for (const l of made.launchers) {
        const target = made.sites.find((x) => x.id === l.orders[0]!.targetId)!;
        const end = previewPath(l.kind, l.pos, target.pos, [], land).at(-1)!;
        expect(groundDistance(end, target.pos)).toBeLessThan(1);
      }
    }
  });

  it('still returns an attack when no launch point gets through', () => {
    // The sites sit in a pit that nothing low can leave room to enter.
    const pit: HeightField = { heightAt: (lon, lat) => (groundDistance({ lon, lat }, HOME) < 25_000 ? 1 : 9000) };
    const made = generateAttack(base(), 'easy', pit);
    expect(made.launchers).toHaveLength(3);
    expect(validateScenario(made)).toEqual([]);
  });

  it('keeps ids unique next to existing launchers', () => {
    const s = base();
    s.launchers.push(launcher('red-drone-1', 'drone', at(50), 's'));
    const made = generateAttack(s, 'medium', flat);
    expect(made.launchers).toHaveLength(10);
    expect(validateScenario(made)).toEqual([]);
  });

  it('leaves a scenario without sites alone', () => {
    const s = scenario();
    expect(generateAttack(s, 'hard', flat)).toBe(s);
  });
});
