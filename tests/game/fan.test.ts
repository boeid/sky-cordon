import { describe, expect, it } from 'vitest';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  bearing,
  bearingInSector,
  catalogText,
  coverageOutline,
  createSimulation,
  defaultFacing,
  destination,
  displayBounds,
  displayUnit,
  flatTerrain,
  fromDisplayValue,
  fromKmh,
  getCatalogValue,
  groundDistance,
  quickStart,
  sanitizeCatalog,
  sectorOf,
  toDisplayValue,
  toKmh,
  toVec,
  withCatalogValue,
} from '../../src/game';
import type { Catalog, DefenceKind, HeightField, LonLat, Scenario, ScenarioDefence } from '../../src/game';
import { inFan, makeFan } from '../../src/game/sector';
import recorded from './fixtures/recorded-games.json';
import { HOME, at, defence, launcher, ofType, run, scenario, site } from './helpers';

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The difference between two bearings, -180 to 180. */
const off = (a: number, b: number): number => ((((a - b + 180) % 360) + 360) % 360) - 180;

const field = (kind: string, key: string) => CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;

const facing = (d: ScenarioDefence, facingDeg: number): ScenarioDefence => ({ ...d, facingDeg });

/** A radar, which normally sees all round, given a fan of this width. */
const radarFan = (sectorDeg: number): Catalog =>
  withCatalogValue(DEFAULT_CATALOG, field('radar', 'sectorDeg'), sectorDeg);

describe('the sector numbers', () => {
  it('give the long-range and high-altitude batteries a fan of 120 degrees and everything else all round', () => {
    for (const [kind, spec] of Object.entries(DEFAULT_CATALOG.defences)) {
      expect(spec.sectorDeg, kind).toBe(kind === 'longRange' || kind === 'highAltitude' ? 120 : 360);
      expect(field(kind, 'sectorDeg')).toMatchObject({ label: 'Sensor sector', unit: 'deg', min: 10, max: 360 });
    }
    expect(DEFAULT_CATALOG.defences.longRange.sensorKm).toBe(160);
    expect(DEFAULT_CATALOG.defences.highAltitude.sensorKm).toBe(250);
    expect(DEFAULT_CATALOG.defences.longRange.weapon?.maxTargetKm).toBe(30);
    expect(DEFAULT_CATALOG.defences.highAltitude.weapon?.maxTargetKm).toBe(150);
  });

  it('are filled in for a stored catalogue without them, which keeps its own numbers', () => {
    const old = JSON.parse(JSON.stringify(DEFAULT_CATALOG)) as { defences: Record<string, Record<string, unknown>> };
    for (const spec of Object.values(old.defences)) delete spec['sectorDeg'];
    const weapon = old.defences['longRange']!['weapon'] as { hitChance: Record<string, number> };
    weapon.hitChance = { ballistic: 0.45, cruise: 0.8, drone: 0.7, rocket: 0.15 };
    const { catalog, problems } = sanitizeCatalog(JSON.stringify(old));
    expect(problems).toEqual([]);
    expect(catalog.defences.longRange.sectorDeg).toBe(120);
    expect(catalog.defences.highAltitude.sectorDeg).toBe(120);
    expect(catalog.defences.radar.sectorDeg).toBe(360);
    expect(catalog.defences.longRange.weapon?.hitChance).toEqual(weapon.hitChance);
  });

  it('are kept between 10 and 360', () => {
    const { catalog, problems } = sanitizeCatalog({ defences: { radar: { sectorDeg: 5 }, gun: { sectorDeg: 900 } } });
    expect(catalog.defences.radar.sectorDeg).toBe(10);
    expect(catalog.defences.gun.sectorDeg).toBe(360);
    expect(problems).toHaveLength(2);
  });
});

describe('bearingInSector and sectorOf', () => {
  it('counts both edges as inside', () => {
    for (const [bearingDeg, inside] of [[30, true], [150, true], [90, true], [29.999, false], [150.001, false], [270, false]] as const) {
      expect(bearingInSector(bearingDeg, 90, 120), `${bearingDeg}`).toBe(inside);
    }
  });

  it('works across north, with angles given either side of 0..360', () => {
    for (const b of [290, 300, 359, 0, 1, 50, -70, 410]) expect(bearingInSector(b, 350, 120), `${b}`).toBe(true);
    for (const b of [289, 51, 180, -80, 420]) expect(bearingInSector(b, 350, 120), `${b}`).toBe(false);
    expect(bearingInSector(289, -10, 120)).toBe(false);
    expect(bearingInSector(291, 710, 120)).toBe(true);
  });

  it('has no fan at 360 degrees', () => {
    expect(sectorOf({ sectorDeg: 360 }, { facingDeg: 90 })).toBeNull();
    expect(sectorOf({ sectorDeg: 120 }, {})).toEqual({ facingDeg: 0, sectorDeg: 120 });
    expect(sectorOf({ sectorDeg: 120 }, { facingDeg: -90 })).toEqual({ facingDeg: 270, sectorDeg: 120 });
    expect(bearingInSector(180, 0, 360)).toBe(true);
  });

  it('agrees with the compass bearing everywhere, the poles included', () => {
    const places: LonLat[] = [HOME, { lon: 179.99, lat: 46 }, { lon: -30, lat: 89.95 }, { lon: 25, lat: 90 }, { lon: -60, lat: -90 }];
    for (const place of places) {
      for (const [facingDeg, sectorDeg] of [[0, 120], [350, 120], [90, 10], [200, 300]] as const) {
        const fan = makeFan(place, { facingDeg, sectorDeg })!;
        for (let b = 0.5; b < 360; b += 3.7) {
          const p = destination(place, b, 40_000);
          const expected = Math.abs(off(b, facingDeg)) <= sectorDeg / 2;
          expect(inFan(fan, toVec(p.lon, p.lat, 3000)), `${place.lat} ${facingDeg}/${sectorDeg} ${b}`).toBe(expected);
        }
      }
    }
  });

  it('sees straight up, whichever way it faces', () => {
    for (const place of [HOME, { lon: 12, lat: 90 }, { lon: -3, lat: -47 }]) {
      for (const facingDeg of [0, 90, 180, 270]) {
        const fan = makeFan(place, { facingDeg, sectorDeg: 10 })!;
        for (const h of [0, 100, 150_000]) expect(inFan(fan, toVec(place.lon, place.lat, h))).toBe(true);
      }
    }
  });
});

describe('seeing with a fan', () => {
  /** A drone 30 km out on the bearing, flying at a radar that faces `facingDeg`. */
  const detects = (from: number, facingDeg: number, sectorDeg: number): boolean => {
    const s = scenario({
      sites: [site('s')],
      defences: [facing(defence('r', 'radar'), facingDeg)],
      launchers: [launcher('l', 'drone', at(30, from), 's')],
    });
    return ofType(run(s, radarFan(sectorDeg)).events, 'detected').length > 0;
  };

  it('sees inside the fan only', () => {
    for (const b of [60, 90, 120]) expect(detects(b, 90, 90), `${b}`).toBe(true);
    for (const b of [0, 44.5, 135.5, 180, 270]) expect(detects(b, 90, 90), `${b}`).toBe(false);
    expect(detects(45.01, 90, 90)).toBe(true);
    expect(detects(134.99, 90, 90)).toBe(true);
  });

  it('sees across north', () => {
    for (const b of [291, 330, 0, 49]) expect(detects(b, 350, 120), `${b}`).toBe(true);
    for (const b of [289, 51, 170]) expect(detects(b, 350, 120), `${b}`).toBe(false);
  });

  it('sees all round at 360, whatever the facing', () => {
    for (const b of [0, 90, 180, 270]) expect(detects(b, 90, 360)).toBe(true);
  });

  it('loses a threat that flies out of the fan', () => {
    // A cruise missile passing 5 km north of a radar that looks north-east: it crosses
    // the western edge going east, and leaves nothing once it has gone past the eastern one.
    const s = scenario({
      sites: [site('s', at(60, 90, at(5, 0)))],
      defences: [facing(defence('r', 'radar'), 0)],
      launchers: [launcher('l', 'cruise', at(60, 270, at(5, 0)), 's')],
    });
    const { events } = run(s, radarFan(90));
    const [seen] = ofType(events, 'detected');
    const [lost] = ofType(events, 'trackLost');
    expect(off(bearing(HOME, seen!.pos), 0)).toBeGreaterThan(-45);
    expect(off(bearing(HOME, seen!.pos), 0)).toBeLessThan(-40);
    expect(off(bearing(HOME, lost!.pos), 0)).toBeGreaterThan(45);
  });

  it('lets a battery shoot only into its fan, whoever sees the threat', () => {
    const shots = (facingDeg: number): number => {
      const s = scenario({
        sites: [site('s')],
        defences: [facing(defence('d', 'longRange'), facingDeg), defence('r', 'radar', at(2, 0))],
        launchers: [launcher('l', 'ballistic', at(300, 90), 's')],
      });
      const { events } = run(s);
      expect(ofType(events, 'detected')).toHaveLength(1);
      return ofType(events, 'interceptorLaunched').length;
    };
    expect(shots(270)).toBe(0);
    expect(shots(90)).toBeGreaterThan(0);
  });

  it('sees the same after a snapshot is restored', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [facing(defence('d', 'highAltitude'), 100), facing(defence('e', 'longRange'), 80)],
      launchers: [
        launcher('a', 'ballistic', at(300, 90), 's', { count: 3, interval: 10 }),
        launcher('b', 'ballistic', at(300, 200), 's', { count: 3, interval: 10 }),
      ],
    });
    const sim = createSimulation(s, flatTerrain());
    sim.advance(20);
    const saved = sim.snapshot();
    const first = [...sim.advance(100), ...sim.advance(100)];
    sim.restore(saved);
    expect([...sim.advance(100), ...sim.advance(100)]).toEqual(first);
    expect(ofType(first, 'detected').length).toBeGreaterThan(0);
  });
});

describe('the coverage of a fan', () => {
  const mast = 20;
  const flat = flatTerrain();

  it('starts at the unit, runs along the arc from edge to edge and ends at the unit', () => {
    const outline = coverageOutline(HOME, 100, 5000, flat, 120, mast, { facingDeg: 350, sectorDeg: 120 });
    expect(outline[0]).toEqual(HOME);
    expect(outline.at(-1)).toEqual(HOME);
    const arc = outline.slice(1, -1);
    expect(arc).toHaveLength(41);
    expect(off(bearing(HOME, arc[0]!), 290)).toBeCloseTo(0, 6);
    expect(off(bearing(HOME, arc.at(-1)!), 50)).toBeCloseTo(0, 6);
    for (let i = 1; i < arc.length; i++) {
      expect(off(bearing(HOME, arc[i]!), bearing(HOME, arc[i - 1]!))).toBeCloseTo(3, 6);
    }
    // Flat ground: every bearing of the arc reaches as far as one of the full circle.
    const reach = groundDistance(HOME, coverageOutline(HOME, 100, 5000, flat, 120, mast)[0]!);
    expect(reach).toBeGreaterThan(95_000);
    for (const p of arc) expect(groundDistance(HOME, p)).toBeCloseTo(reach, 0);
  });

  it('is cut by the terrain like the full circle', () => {
    const wall: HeightField = { heightAt: (_, lat) => (lat > at(20, 0).lat && lat < at(22, 0).lat ? 3000 : 0) };
    const fan = coverageOutline(HOME, 100, 100, wall, 120, mast, { facingDeg: 0, sectorDeg: 60 });
    const circle = coverageOutline(HOME, 100, 100, wall, 120, mast);
    expect(circle).toHaveLength(120);
    for (const p of fan.slice(1, -1)) expect(groundDistance(HOME, p)).toBeLessThan(30_000);
  });

  it('is the full circle without a sector', () => {
    expect(coverageOutline(HOME, 100, 5000, flat, 120, mast, null)).toEqual(coverageOutline(HOME, 100, 5000, flat, 120, mast));
  });
});

describe('where a fan points by itself', () => {
  const unit = at(5, 180);

  it('is the middle of the Red launchers when there are any', () => {
    const red = [launcher('a', 'drone', at(100, 60, unit), 's'), launcher('b', 'drone', at(100, 120, unit), 's')];
    expect(defaultFacing(unit, scenario({ sites: [site('s')], launchers: red }))).toBeCloseTo(90, 1);
  });

  it('finds the middle across the antimeridian', () => {
    const here: LonLat = { lon: 179.9, lat: 0 };
    const red = [launcher('a', 'drone', { lon: -179, lat: 1 }, 's'), launcher('b', 'drone', { lon: -179, lat: -1 }, 's')];
    expect(defaultFacing(here, scenario({ launchers: red }))).toBeCloseTo(90, 3);
  });

  it('is away from the Blue sites when there is no Red, and north when there is neither', () => {
    expect(defaultFacing(unit, scenario({ sites: [site('s')] }))).toBeCloseTo(180, 3);
    expect(defaultFacing(unit, scenario())).toBe(0);
    expect(defaultFacing(HOME, scenario({ sites: [site('s')] }))).toBe(0);
  });

  it('is laid out for the attack in a quick start: fan 1 for most of the ballistic missiles, fan 2 for most of the rest', () => {
    for (const [difficulty, seed] of [['medium', 3], ['hard', 11], ['hard', 12], ['hard', 13]] as const) {
      const made = quickStart({ lon: 10, lat: 46 }, difficulty, seed, flatTerrain(10));
      const fans = made.defences.filter((d) => d.facingDeg !== undefined);
      expect(fans.map((d) => d.kind)).toEqual(['longRange', 'highAltitude']);
      for (const d of fans) {
        const all = made.launchers.filter((l) => l.kind === 'ballistic');
        const taken = (from: typeof all, facingDeg: number) =>
          from.filter((l) => bearingInSector(bearing(d.pos, l.pos), facingDeg, 120));
        const most = (from: typeof all): number =>
          Math.max(...Array.from({ length: 360 }, (_, deg) => taken(from, deg).length));
        const first = taken(all, d.facingDeg!);
        expect(first).toHaveLength(most(all));
        const rest = all.filter((l) => !first.includes(l));
        if (rest.length > 0) expect(taken(rest, d.facing2Deg!)).toHaveLength(most(rest));
        else expect(off(d.facing2Deg!, d.facingDeg!)).toBeCloseTo(-180, 6);
      }
    }
  });

  it('leaves a quick start without facings when nothing has a fan', () => {
    let allRound = DEFAULT_CATALOG;
    for (const kind of ['longRange', 'highAltitude'] satisfies DefenceKind[]) {
      allRound = withCatalogValue(allRound, field(kind, 'sectorDeg'), 360);
    }
    const made = quickStart({ lon: 10, lat: 46 }, 'medium', 3, flatTerrain(10), allRound);
    expect(made.defences.some((d) => 'facingDeg' in d)).toBe(false);
  });
});

describe('with every sector at 360 degrees', () => {
  /** The numbers as they were when the games were recorded. Batteries had no launchers of their own: that is one, at the battery. */
  const single = (ammo: number) => ({ launchers: 1, ammo, channels: 2 });
  const then = sanitizeCatalog({
    defences: {
      longRange: {
        sectorDeg: 360,
        weapon: { ...single(12), hitChance: { ballistic: 0.45, cruise: 0.8, drone: 0.7, rocket: 0.15 } },
      },
      highAltitude: { sectorDeg: 360, weapon: single(8) },
      mediumRange: { weapon: single(18) },
      shortRange: { weapon: single(12) },
    },
    launchers: { drone: { speed: 55 }, cruise: { speed: 240 }, ballistic: { speed: 1800 } },
  }).catalog;
  const rolling: HeightField = { heightAt: (lon, lat) => 200 + 180 * Math.sin(lon * 40) * Math.cos(lat * 55) };

  // Recorded with the rules of 0.3.0. When this fails, the rules have changed: record again only if that was meant.
  it.each(recorded.games)('plays the $difficulty game as recorded', async (game) => {
    const plain = game.scenario as Scenario;
    // Fans mean nothing to a sensor that sees all round.
    const turned = { ...plain, defences: plain.defences.map((d) => ({ ...d, facingDeg: 137, fan: 2 as const })) };
    for (const s of [plain, turned]) {
      const sim = createSimulation(s, rolling, then);
      const events: unknown[] = [];
      while (!sim.finished && sim.time < 20_000) events.push(...sim.advance(10));
      expect(events).toHaveLength(game.events);
      expect(sim.report().score).toBe(game.score);
      expect(await sha256(JSON.stringify(events))).toBe(game.sha256);
    }
  }, 60_000);

  it('lays out a quick start as before', () => {
    for (const game of recorded.games) {
      const made = quickStart({ lon: 10, lat: 46 }, game.difficulty as 'medium', game.seed, rolling, then);
      expect(made.sites).toEqual(game.scenario.sites);
      expect(made.defences).toEqual(game.scenario.defences);
    }
  });
});

describe('speeds in km/h', () => {
  const speeds = CATALOG_FIELDS.filter((f) => f.factor !== undefined);

  it('are every launcher speed and interceptor speed, and no climb rate', () => {
    expect(speeds.map((f) => f.key).sort()).toEqual([...Array(4).fill('speed'), ...Array(4).fill('weapon.speed')]);
    for (const f of speeds) {
      expect(displayUnit(f)).toBe('km/h');
      expect(f.unit).toBe('m/s');
      expect(displayBounds(f)).toEqual({ min: 4, max: 36_000, step: 1 });
    }
    expect(displayUnit(field('drone', 'flight.climbRate'))).toBe('m/s');
  });

  it('have the three attackers at their new defaults', () => {
    const { drone, cruise, ballistic, rocket } = DEFAULT_CATALOG.launchers;
    expect([drone.speed, cruise.speed, ballistic.speed]).toEqual([315 / 3.6, 805 / 3.6, 5500 / 3.6]);
    expect([drone, cruise, ballistic, rocket].map((s) => toKmh(s.speed))).toEqual([315, 805, 5500, 1980]);
  });

  it('come back as the same whole number after being stored and loaded', () => {
    const speed = field('drone', 'speed');
    for (const kmh of [4, 10, 198, 870, 6480, displayBounds(speed).max]) {
      const set = withCatalogValue(DEFAULT_CATALOG, speed, fromDisplayValue(speed, kmh));
      const loaded = sanitizeCatalog(JSON.stringify(set));
      expect(loaded.problems).toEqual([]);
      expect(toDisplayValue(speed, getCatalogValue(loaded.catalog, speed))).toBe(kmh);
    }
    for (let kmh = 4; kmh <= 36_000; kmh++) expect(toKmh(JSON.parse(JSON.stringify(fromKmh(kmh))) as number)).toBe(kmh);
  });

  it('are written as km/h in the text the player copies, which reads back', () => {
    const text = catalogText(DEFAULT_CATALOG);
    const shown = JSON.parse(text) as { speedUnit: string; launchers: Record<string, { speed: number }> };
    expect(shown.speedUnit).toBe('km/h');
    expect(shown.launchers['drone']!.speed).toBe(315);
    expect(shown.launchers['ballistic']!.speed).toBe(5500);
    expect(sanitizeCatalog(text)).toEqual({ catalog: DEFAULT_CATALOG, problems: [] });
  });

  it('are read as m/s from text that names no unit', () => {
    expect(sanitizeCatalog({ launchers: { drone: { speed: 55 } } }).catalog.launchers.drone.speed).toBe(55);
    expect(sanitizeCatalog({ speedUnit: 'm/s', launchers: { drone: { speed: 55 } } }).catalog.launchers.drone.speed).toBe(55);
  });

  it('are reported in km/h when out of bounds, and left alone in a unit that is not known', () => {
    const high = sanitizeCatalog({ speedUnit: 'km/h', launchers: { drone: { speed: 99_999 } } });
    expect(high.catalog.launchers.drone.speed).toBe(10_000);
    expect(high.problems).toEqual(['launchers.drone.speed changed from 99999 to 36000 km/h']);
    const odd = sanitizeCatalog({ speedUnit: 'mph', launchers: { drone: { speed: 100, damage: 5 } } });
    expect(odd.catalog.launchers.drone).toMatchObject({ speed: 315 / 3.6, damage: 5 });
    expect(odd.problems).toHaveLength(1);
  });
});
