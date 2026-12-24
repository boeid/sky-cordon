import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  ENEMY_KINDS,
  LIMITED_ATTACK,
  bearing,
  createSimulation,
  destination,
  enemyKinds,
  flatTerrain,
  generateAttack,
  groundDistance,
  quickStart,
  validateScenario,
} from '../../src/game';
import type { Catalog, Difficulty, HeightField, LonLat, Scenario, ScenarioLauncher, ThreatKind } from '../../src/game';
import { middleOf } from '../../src/game/facing';
import { DIFFICULTIES, TERRAINS, attackDigests } from './attackDigest';
import type { Digests } from './attackDigest';
import { HOME, at, runToEnd, scenario, site } from './helpers';

const flat = flatTerrain(10);
const SEEDS = Array.from({ length: 30 }, (_, i) => i);

/** Every choice of weapons but all four of them. */
const LIMITS: ThreatKind[][] = Array.from({ length: 14 }, (_, i) => ENEMY_KINDS.filter((_, k) => (i + 1) & (1 << k)));
const WITH_BALLISTIC = LIMITS.filter((kinds) => kinds.includes('ballistic'));

const sites = [site('a'), site('b', at(6, 90), 'airfield'), site('c', at(5, 315), 'power')];
const attack = (difficulty: Difficulty, seed: number, kinds?: readonly ThreatKind[], terrain: HeightField = flat) =>
  generateAttack(scenario({ seed, sites }), difficulty, terrain, undefined, kinds);

/** What the waves of an attack weigh, by the table. */
function weight(s: Scenario): number {
  return s.launchers.reduce((sum, l) => {
    const wave = LIMITED_ATTACK.waves[l.kind];
    return sum + (wave.weight * l.orders[0]!.count) / wave.count;
  }, 0);
}

/** Seconds after the start at which each round of an attack lands, as the rules fly it. */
function landings(s: Scenario): number[] {
  const sim = createSimulation(s, flat);
  return runToEnd(sim).flatMap((e) => (e.type === 'impact' || e.type === 'crashed' ? [e.time] : []));
}

describe('the kinds of weapon', () => {
  it('are read from a list, all of them when it names none', () => {
    expect(enemyKinds(['rocket', 'ballistic', 'rocket', 'laser', 3])).toEqual(['ballistic', 'rocket']);
    for (const bad of [undefined, null, 'ballistic', {}, [], ['laser']]) expect(enemyKinds(bad)).toEqual(ENEMY_KINDS);
  });
});

describe('an attack with every kind', () => {
  const before = JSON.parse(readFileSync(new URL('./fixtures/attacks-bdc014f.json', import.meta.url), 'utf8')) as Digests;

  // The fixture holds the attacks of commit bdc014f, the last one without a choice.
  it.each([
    ['nothing said', undefined],
    ['all four named', ENEMY_KINDS],
  ])(
    'is what it was before there was a choice (%s)',
    (_name, kinds) => {
      expect(Object.keys(before)).toHaveLength(Object.keys(TERRAINS).length * DIFFICULTIES.length);
      expect(attackDigests(kinds)).toEqual(before);
    },
    60_000,
  );

  it('is the same however the four are named, and when a list names none', () => {
    for (const difficulty of DIFFICULTIES) {
      for (const seed of SEEDS) {
        const plain = attack(difficulty, seed);
        for (const kinds of [['rocket', 'drone', 'cruise', 'ballistic'], []] as ThreatKind[][]) {
          expect(attack(difficulty, seed, kinds)).toEqual(plain);
        }
      }
    }
  }, 60_000);
});

describe('an attack limited to some kinds', () => {
  it('sends only those, and every one of them on medium and hard', () => {
    for (const kinds of LIMITS) {
      for (const difficulty of DIFFICULTIES) {
        const made = attack(difficulty, 3, kinds);
        const sent = new Set(made.launchers.map((l) => l.kind));
        expect([...sent].filter((k) => !kinds.includes(k))).toEqual([]);
        expect(made.launchers.length).toBeGreaterThan(0);
        expect(validateScenario(made)).toEqual([]);
        if (difficulty !== 'easy') expect(sent.size).toBe(kinds.length);
      }
    }
  });

  it('is about as heavy as the full one', () => {
    for (const difficulty of DIFFICULTIES) {
      const full = weight(attack(difficulty, 3));
      for (const kinds of LIMITS) {
        // To half a round of the heaviest kind.
        expect(Math.abs(weight(attack(difficulty, 3, kinds)) - full)).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it('keeps the waves of the allowed kinds and makes up the others', () => {
    const sent = (s: Scenario): string => s.launchers.map((l) => `${l.kind} ${l.orders[0]!.count}`).join(', ');
    expect(sent(attack('medium', 1, ['ballistic']))).toBe('ballistic 3, ballistic 3, ballistic 3, ballistic 3, ballistic 2');
    expect(sent(attack('easy', 1, ['ballistic']))).toBe('ballistic 3');
    expect(sent(attack('easy', 1, ['drone', 'rocket']))).toBe('drone 6, drone 6, rocket 10, drone 2');
    expect(sent(attack('medium', 1, ['ballistic', 'cruise']))).toBe(
      'cruise 3, ballistic 3, cruise 3, ballistic 3, cruise 3, cruise 3',
    );
  });

  it('lands within the time window of the difficulty', () => {
    for (const kinds of LIMITS) {
      for (const l of attack('easy', 5, kinds).launchers) {
        expect(l.orders[0]!.startTime).toBeGreaterThanOrEqual(0);
        expect(l.orders[0]!.startTime).toBeLessThanOrEqual(120);
      }
    }
    for (const kinds of [['ballistic'], ['rocket'], ['drone'], ['ballistic', 'cruise']] as const) {
      for (const difficulty of ['medium', 'hard'] as const) {
        const times = landings(attack(difficulty, 5, kinds));
        // Rockets scatter and low flyers go round the ground, so a few seconds over.
        expect(Math.max(...times) - Math.min(...times)).toBeLessThan(125);
      }
    }
  }, 60_000);

  it('is made up by other kinds when an allowed one can reach nothing, and is empty only when none can', () => {
    const unreachable = (...kinds: ThreatKind[]): Catalog => {
      const launchers = { ...CATALOG.launchers };
      for (const kind of kinds) launchers[kind] = { ...launchers[kind], minReachKm: 50, maxReachKm: 40 };
      return { ...CATALOG, launchers };
    };
    const made = (kinds: ThreatKind[], catalog: Catalog) =>
      generateAttack(scenario({ sites }), 'easy', flat, catalog, kinds).launchers;
    // Easy has no ballistic or rocket waves of its own, so these are all made up.
    for (const kinds of [['ballistic'], ['rocket']] as ThreatKind[][]) {
      expect(made(kinds, CATALOG).length).toBeGreaterThan(0);
      expect(made(kinds, unreachable(...kinds))).toEqual([]);
    }
    const rest = made(['ballistic', 'rocket'], unreachable('ballistic'));
    expect(rest).toEqual(made(['rocket'], CATALOG));
  });

  it('leaves the ready-made defence where it is', () => {
    for (const difficulty of DIFFICULTIES) {
      const full = quickStart(HOME, difficulty, 4, flat);
      const limited = quickStart(HOME, difficulty, 4, flat, undefined, ['ballistic']);
      const places = (s: Scenario) => [s.sites, s.defences.map(({ id, kind, pos }) => ({ id, kind, pos }))];
      expect(places(limited)).toEqual(places(full));
      expect(limited).toEqual(quickStart(HOME, difficulty, 4, flat, undefined, ['ballistic']));
    }
  });
});

/** The bearings the ballistic launchers are at, seen from the middle of the sites, in groups. */
function directions(s: Scenario): number[][] {
  const middle = middleOf(s.sites.map((x) => ({ pos: x.pos, weight: 1 })))!;
  const bearings = s.launchers
    .filter((l) => l.kind === 'ballistic')
    .map((l) => bearing(middle, l.pos))
    .sort((a, b) => a - b);
  // Two bearings belong together when they are within the width of one direction.
  const groups: number[][] = [];
  for (const b of bearings) {
    const last = groups.at(-1);
    if (last && b - last[0]! <= LIMITED_ATTACK.widthDeg) last.push(b);
    else groups.push([b]);
  }
  const first = groups[0];
  const last = groups.at(-1);
  // Around north.
  if (groups.length > 1 && first && last && first.at(-1)! + 360 - last[0]! <= LIMITED_ATTACK.widthDeg) {
    groups.pop();
    groups[0] = [...last.map((b) => b - 360), ...first];
  }
  return groups;
}

/** The smallest turn between any bearing of one group and any of another. */
function closest(groups: number[][]): number {
  let least = 360;
  groups.forEach((group, i) => {
    for (const other of groups.slice(i + 1)) {
      for (const a of group) {
        for (const b of other) least = Math.min(least, 180 - Math.abs((((a - b) % 360) + 360) % 360 - 180));
      }
    }
  });
  return least;
}

describe('the ballistic missiles of a limited attack', () => {
  const HOW_MANY: Record<Difficulty, number> = { easy: 1, medium: 2, hard: 3 };
  const coast = TERRAINS['coast']!;

  it.each(DIFFICULTIES)('come from that many directions on %s, narrow and far apart', (difficulty) => {
    for (const terrain of [flat, coast, flatTerrain(-100)]) {
      for (const seed of SEEDS) {
        const kinds = WITH_BALLISTIC[seed % WITH_BALLISTIC.length]!;
        const made = attack(difficulty, seed, kinds, terrain);
        const groups = directions(made);
        const waves = made.launchers.filter((l) => l.kind === 'ballistic').length;
        expect(groups).toHaveLength(Math.min(HOW_MANY[difficulty], waves));
        for (const g of groups) expect(g.at(-1)! - g[0]!).toBeLessThanOrEqual(LIMITED_ATTACK.widthDeg);
        expect(closest(groups)).toBeGreaterThanOrEqual(LIMITED_ATTACK.apartDeg - 0.1);
      }
    }
  });

  it('does not come from the same directions every time', () => {
    const seen = new Set(SEEDS.map((seed) => Math.round(directions(attack('easy', seed, ['ballistic']))[0]![0]! / 45)));
    expect(seen.size).toBeGreaterThan(4);
  });

  it('are launched from land where the directions allow it', () => {
    const onLand = (l: ScenarioLauncher): boolean => coast.heightAt(l.pos.lon, l.pos.lat) > 0;
    for (const difficulty of DIFFICULTIES) {
      // With the sea to the east, a half turn of land is left: enough for one and two directions, not for three.
      const sent = SEEDS.flatMap((seed) =>
        attack(difficulty, seed, ['ballistic'], coast).launchers.filter((l) => l.kind === 'ballistic'),
      );
      const share = sent.filter(onLand).length / sent.length;
      expect(share).toBeGreaterThan(difficulty === 'hard' ? 0.6 : 0.95);
    }
  });

  it('can reach their targets, also when the sites are far apart', () => {
    for (const apartKm of [20, 200, 600, 1500, 3900]) {
      const wide = [site('a'), site('b', destination(HOME, 70, apartKm * 1000))];
      for (const seed of SEEDS.slice(0, 10)) {
        const made = generateAttack(scenario({ seed, sites: wide }), 'hard', flat, undefined, ['ballistic']);
        expect(made.launchers).toHaveLength(8);
        expect(validateScenario(made)).toEqual([]);
        const aims = made.launchers.map((l) => {
          const target: LonLat = wide.find((s) => s.id === l.orders[0]!.targetId)!.pos;
          return groundDistance(l.pos, target) / 1000;
        });
        expect(Math.min(...aims)).toBeGreaterThan(149);
        expect(Math.max(...aims)).toBeLessThanOrEqual(2000);
      }
    }
  });

  it('can reach their targets when the shortest reach is the longest one too', () => {
    for (const reachKm of [140, 1384]) {
      const ballistic = { ...CATALOG.launchers.ballistic, minReachKm: reachKm, maxReachKm: reachKm };
      const catalog: Catalog = { ...CATALOG, launchers: { ...CATALOG.launchers, ballistic } };
      const made = generateAttack(scenario({ seed: 1, sites }), 'hard', flat, catalog, ['ballistic']);
      expect(made.launchers).toHaveLength(8);
      expect(validateScenario(made, catalog)).toEqual([]);
    }
  });

  it('come all round when every kind attacks', () => {
    const made = attack('hard', 2);
    expect(made.launchers.filter((l) => l.kind === 'ballistic')).toHaveLength(2);
  });
});
