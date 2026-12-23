import { describe, expect, it } from 'vitest';
import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  createSimulation,
  displayBounds,
  flatTerrain,
  generateAttack,
  getCatalogValue,
  groundDistance,
  mulberry32,
  previewPath,
  sanitizeCatalog,
  toDisplayValue,
  validateScenario,
  withCatalogValue,
} from '../../src/game';
import type { Catalog, CatalogField, Scenario, SimEvent } from '../../src/game';
import { HOME, at, defence, launcher, ofType, run, scenario, site } from './helpers';

const flat = flatTerrain();
const field = (kind: string, key: string): CatalogField => CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;
const edit = (changes: [string, string, number][]): Catalog =>
  changes.reduce((c, [kind, key, value]) => withCatalogValue(c, field(kind, key), value), DEFAULT_CATALOG);

/** Every number anywhere inside a value. */
function numbersIn(x: unknown): number {
  if (typeof x === 'number') return 1;
  return x !== null && typeof x === 'object' ? Object.values(x).reduce<number>((n, v) => n + numbersIn(v), 0) : 0;
}

describe('catalogue fields', () => {
  it('describe every number in the catalogue exactly once', () => {
    const keys = CATALOG_FIELDS.map((f) => `${f.group}/${f.kind}/${f.key}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(CATALOG_FIELDS).toHaveLength(numbersIn(DEFAULT_CATALOG));
  });

  it('allow the default, and reach it in whole steps from the minimum', () => {
    for (const f of CATALOG_FIELDS) {
      const stored = getCatalogValue(DEFAULT_CATALOG, f);
      expect(stored).toBeGreaterThanOrEqual(f.min);
      expect(stored).toBeLessThanOrEqual(f.max);
      // The player steps the number as it is shown: whole km/h for a speed.
      const { min, step } = displayBounds(f);
      const steps = (toDisplayValue(f, stored) - min) / step;
      expect([f.kind, f.key, Math.abs(steps - Math.round(steps)) < 1e-6]).toEqual([f.kind, f.key, true]);
      expect(f.label).not.toBe('');
    }
  });

  it('use the bounds the rules give', () => {
    const bounds = (kind: string, key: string): number[] => [field(kind, key).min, field(kind, key).max];
    expect(bounds('longRange', 'sensorKm')).toEqual([0.1, 20_000]);
    expect(bounds('cruise', 'speed')).toEqual([1, 10_000]);
    expect(bounds('longRange', 'weapon.turnDegS')).toEqual([1, 360]);
    expect(bounds('gun', 'weapon.reloadS')).toEqual([0.1, 3600]);
    expect(bounds('gun', 'weapon.ammo')).toEqual([0, 9999]);
    expect(bounds('longRange', 'weapon.channels')).toEqual([1, 32]);
    expect(bounds('gun', 'weapon.hitChance.drone')).toEqual([0, 1]);
    expect(bounds('city', 'hp')).toEqual([1, 100_000]);
    expect(bounds('drone', 'damage')).toEqual([0, 100_000]);
    expect(bounds('drone', 'blastM')).toEqual([1, 50_000]);
    expect(bounds('ballistic', 'flight.apexRatio')).toEqual([0, 1]);
    expect(bounds('drone', 'flight.clearanceM')).toEqual([5, 20_000]);
    expect(bounds('rocket', 'flight.scatterM')).toEqual([0, 50_000]);
  });

  it('change one number in a copy, inside its bounds', () => {
    const before = JSON.parse(JSON.stringify(DEFAULT_CATALOG)) as Catalog;
    const f = field('shortRange', 'weapon.ammo');
    expect(getCatalogValue(withCatalogValue(DEFAULT_CATALOG, f, 3.6), f)).toBe(4);
    expect(getCatalogValue(withCatalogValue(DEFAULT_CATALOG, f, 1e9), f)).toBe(9999);
    expect(withCatalogValue(DEFAULT_CATALOG, f, Number.NaN)).toEqual(DEFAULT_CATALOG);
    expect(DEFAULT_CATALOG).toEqual(before);
  });
});

describe('sanitizeCatalog', () => {
  it('leaves a good catalogue as it is, also as JSON text', () => {
    expect(sanitizeCatalog(DEFAULT_CATALOG)).toEqual({ catalog: DEFAULT_CATALOG, problems: [] });
    expect(sanitizeCatalog(JSON.stringify(DEFAULT_CATALOG))).toEqual({ catalog: DEFAULT_CATALOG, problems: [] });
    const { catalog } = sanitizeCatalog(DEFAULT_CATALOG);
    expect(catalog).not.toBe(DEFAULT_CATALOG);
    expect(catalog.sites.city).not.toBe(DEFAULT_CATALOG.sites.city);
  });

  it('fills, clamps, trims and drops', () => {
    const { catalog, problems } = sanitizeCatalog({
      sites: { city: { hp: 0, name: '  A name that is much longer than allowed  ' }, moon: {} },
      defences: { gun: { weapon: { ammo: 12.4, hitChance: { drone: 7 } } }, radar: { weapon: { ammo: 5 } } },
      launchers: { drone: { speed: '99', name: 5 } },
      extra: 1,
    });
    expect(catalog.sites.city).toEqual({ hp: 1, name: 'A name that is much long' });
    expect(catalog.sites.power).toEqual(DEFAULT_CATALOG.sites.power);
    expect(catalog.defences.gun.weapon).toMatchObject({ ammo: 12, rangeKm: 3, hitChance: { drone: 1, cruise: 0.25 } });
    expect(catalog.defences.radar).toEqual(DEFAULT_CATALOG.defences.radar);
    expect(catalog.launchers.drone).toEqual(DEFAULT_CATALOG.launchers.drone);
    expect(Object.keys(catalog)).toEqual(['sites', 'defences', 'launchers']);
    expect(Object.keys(catalog.sites)).not.toContain('moon');
    for (const part of ['sites.city.hp', 'city.name', 'moon', 'gun.weapon.ammo', 'gun.weapon.hitChance.drone',
      'radar.weapon', 'drone.speed', 'drone.name', 'extra']) {
      expect(problems.some((p) => p.includes(part))).toBe(true);
    }
    expect(sanitizeCatalog(catalog)).toEqual({ catalog, problems: [] });
  });

  it('never throws and always returns a complete catalogue', () => {
    const nasty = {
      get sites(): unknown {
        throw new Error('no');
      },
    };
    const inputs: unknown[] = [
      undefined, null, 0, Number.NaN, 'text', '', '{', '[]', '1e999', true, [], [1], () => 1, Symbol('x'), 10n, nasty,
      { sites: null, defences: [], launchers: 'x' },
      { sites: { city: { hp: { toString: null } } }, defences: { gun: { weapon: null } } },
      JSON.parse('{"__proto__":{"polluted":1},"constructor":{"x":1},"sites":{"__proto__":{"hp":5}}}'),
      '{"sites":{"city":{"hp":1e999}}}',
      Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i])),
    ];
    for (const input of inputs) {
      const { catalog, problems } = sanitizeCatalog(input);
      expect(catalog).toEqual(DEFAULT_CATALOG);
      expect(problems.length).toBeLessThanOrEqual(101);
      if (input !== undefined) expect(problems.length).toBeGreaterThan(0);
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('does not cut a character in half', () => {
    const { catalog } = sanitizeCatalog({ sites: { city: { name: '\u{1F3D9}'.repeat(30) } } });
    expect(catalog.sites.city.name).toBe('\u{1F3D9}'.repeat(24));
  });
});

describe('which catalogue applies', () => {
  const weak = edit([['ballistic', 'damage', 5]]);
  const strong = edit([['ballistic', 'damage', 99]]);
  const s = (catalog?: Catalog): Scenario => ({
    ...scenario({ sites: [site('s')], launchers: [launcher('l', 'ballistic', at(200), 's')] }),
    ...(catalog ? { catalog } : {}),
  });

  it('is the argument, then the scenario, then the default', () => {
    expect(run(s()).sim.sites[0]?.hp).toBe(40);
    expect(run(s(weak)).sim.sites[0]?.hp).toBe(95);
    expect(run(s(weak), strong).sim.sites[0]?.hp).toBe(1);
  });

  it('also holds for the planning helpers', () => {
    const short = edit([['ballistic', 'maxReachKm', 100], ['cruise', 'maxReachKm', 90], ['drone', 'maxPerOrder', 2]]);
    expect(validateScenario(s())).toEqual([]);
    expect(validateScenario(s(short)).map((p) => p.code)).toEqual(['outOfReach']);
    expect(validateScenario(s(short), DEFAULT_CATALOG)).toEqual([]);
    const base = { ...s(short), launchers: [] };
    const made = generateAttack(base, 'medium', flat);
    expect(made.catalog).toEqual(short);
    expect(validateScenario(made)).toEqual([]);
    for (const l of made.launchers) {
      // The 80-300 km launch band is cut to the 90 km reach.
      if (l.kind === 'cruise') {
        const range = groundDistance(l.pos, made.sites.find((x) => x.id === l.orders[0]!.targetId)!.pos);
        expect(range).toBeGreaterThanOrEqual(79_999);
        expect(range).toBeLessThanOrEqual(90_001);
      }
      if (l.kind === 'drone') expect(l.orders[0]!.count).toBe(2);
    }
    const flatArc = edit([['ballistic', 'flight.apexRatio', 0]]);
    expect(Math.max(...previewPath('ballistic', at(200), HOME, [], flat, 9, flatArc).map((p) => p.h))).toBe(0);
  });

  it('replays a scenario saved as JSON', () => {
    const saved = JSON.parse(JSON.stringify(s(weak))) as Scenario;
    expect(run(saved).events).toEqual(run(s(weak)).events);
  });
});

describe('any sanitized catalogue runs', () => {
  const world = (): Scenario =>
    scenario({
      sites: [site('s'), site('t', at(3, 10), 'power')],
      defences: [
        defence('r', 'radar'), defence('l', 'longRange', at(1)), defence('h', 'highAltitude', at(2)),
        defence('m', 'mediumRange', at(1, 90)), defence('n', 'shortRange', at(1, 180)), defence('g', 'gun', at(0.2)),
      ],
      launchers: [
        launcher('a', 'ballistic', at(100, 20), 's', { count: 3 }),
        launcher('b', 'cruise', at(40, 120), 't', { count: 3, waypoints: [at(30, 100)] }),
        launcher('c', 'drone', at(12, 220), 'g', { count: 3 }),
        launcher('d', 'rocket', at(8, 320), 's', { count: 5 }),
      ],
    });
  const hills = { heightAt: (lon: number, lat: number): number => 300 * Math.sin(lon * 90) * Math.cos(lat * 70) };

  function check(catalog: Catalog, s: Scenario, seconds: number): SimEvent[] {
    expect(sanitizeCatalog(catalog)).toEqual({ catalog, problems: [] });
    const sim = createSimulation(s, hills, catalog);
    const events: SimEvent[] = [];
    for (let t = 0; t < seconds && !sim.finished; t += 5) {
      events.push(...sim.advance(5));
      for (const o of [...sim.threats, ...sim.interceptors, ...sim.debris]) {
        for (const x of [o.pos.lon, o.pos.lat, o.pos.h, o.headingDeg, o.pitchDeg, o.speed]) {
          if (!Number.isFinite(x)) throw new Error(`not finite: ${JSON.stringify(o.pos)}`);
        }
      }
      for (const d of sim.defences) expect(d.ammo).toBeGreaterThanOrEqual(0);
    }
    const r = sim.report();
    const gone = Object.values(r.threats).reduce((n, t) => n + t.destroyed + t.impacted + t.crashed, 0);
    const launched = Object.values(r.threats).reduce((n, t) => n + t.launched, 0);
    expect(gone + sim.threats.length).toBe(launched);
    return events;
  }

  const all = (pick: (f: CatalogField) => number): Catalog =>
    CATALOG_FIELDS.reduce((c, f) => withCatalogValue(c, f, pick(f)), DEFAULT_CATALOG);

  it('with every number at its minimum or maximum', () => {
    check(all((f) => f.min), world(), 200);
    check(all((f) => f.max), world(), 200);
  }, 60_000);

  it('with random extremes', () => {
    const rng = mulberry32(2024);
    for (let n = 0; n < 60; n++) {
      const catalog = all((f) => {
        const roll = rng();
        if (roll < 0.15) return f.min;
        if (roll < 0.3) return f.max;
        // Spread over the orders of magnitude between the bounds.
        if (roll < 0.6) return f.min + (f.max - f.min) * 10 ** (-5 * rng());
        return getCatalogValue(DEFAULT_CATALOG, f);
      });
      const base = { ...world(), seed: n, catalog };
      check(catalog, base, 150);
      const made = generateAttack({ ...base, launchers: [] }, 'hard', hills);
      expect(validateScenario(made)).toEqual([]);
      for (const l of made.launchers) {
        for (const p of previewPath(l.kind, l.pos, HOME, [], hills, 20, catalog)) {
          expect(Number.isFinite(p.lon + p.lat + p.h)).toBe(true);
        }
      }
    }
  }, 120_000);

  it('with a flight shorter than one step', () => {
    const catalog = edit([
      ['cruise', 'minReachKm', 0.1], ['cruise', 'speed', 10_000], ['ballistic', 'minReachKm', 0.1],
      ['ballistic', 'speed', 10_000], ['rocket', 'minReachKm', 0.1], ['rocket', 'speed', 10_000],
    ]);
    const s = scenario({
      sites: [site('s')],
      launchers: (['cruise', 'ballistic', 'rocket'] as const).map((k) => launcher(k, k, at(0.2), 's')),
    });
    const events = run(s, catalog).events;
    expect(ofType(events, 'impact').map((e) => e.time)).toEqual([0.05, 0.05, 0.05]);
    expect(events.at(-1)).toEqual({ type: 'finished', time: 0.05 });
  });

  it('with no ammunition, and with a longest reach below the shortest', () => {
    const none = edit([['shortRange', 'weapon.ammo', 0]]);
    const s = scenario({
      sites: [site('s')], defences: [defence('d', 'shortRange')], launchers: [launcher('l', 'drone', at(12), 's')],
    });
    expect(ofType(run(s, none).events, 'interceptorLaunched')).toHaveLength(0);
    const inverted = edit([['drone', 'maxReachKm', 1]]);
    expect(run(s, inverted).events.map((e) => e.type)).toEqual(['orderSkipped', 'finished']);
    const made = generateAttack({ ...s, launchers: [], catalog: inverted }, 'easy', flat);
    expect(made.launchers.map((l) => l.kind)).toEqual(['cruise']);
    expect(validateScenario(made)).toEqual([]);
  });

  it('previews the slowest and longest flights quickly', () => {
    const slow = edit([['drone', 'speed', 1], ['drone', 'maxReachKm', 20_000]]);
    const start = Date.now();
    const path = previewPath('drone', at(19_000), HOME, [], hills, 100, slow);
    expect(path).toHaveLength(100);
    expect(groundDistance(path.at(-1)!, HOME)).toBeLessThan(1);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
