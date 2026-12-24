/** The launchers of a missile battery (Red's launchers are another thing): where they stand, how they take turns. */
import { describe, expect, it } from 'vitest';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  STAND_RING_M,
  bearing,
  createSimulation,
  flatTerrain,
  groundDistance,
  mulberry32,
  quickStart,
  standPlaces,
  surfaceAt,
  withCatalogValue,
} from '../../src/game';
import type { Catalog, DefenceKind, HeightField, LonLat, MissileSpec, Scenario, SimEvent, Simulation } from '../../src/game';
import { HOME, at, defence, launcher, ofType, scenario, site, withHitChance } from './helpers';

const BATTERIES = ['longRange', 'highAltitude', 'mediumRange', 'shortRange'] as const satisfies readonly DefenceKind[];
const STEP = 0.05;
const land = flatTerrain(10);

const field = (kind: DefenceKind, key: string) => CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;

function changed(kind: DefenceKind, values: Record<string, number>, from: Catalog = DEFAULT_CATALOG): Catalog {
  return Object.entries(values).reduce((c, [key, value]) => withCatalogValue(c, field(kind, key), value), from);
}

const missiles = (catalog: Catalog, kind: DefenceKind): MissileSpec => catalog.defences[kind].weapon as MissileSpec;

describe('the numbers', () => {
  it('give every missile battery four launchers with four missiles each, and two channels for each launcher', () => {
    for (const kind of BATTERIES) {
      expect(missiles(DEFAULT_CATALOG, kind), kind).toMatchObject({ launchers: 4, ammo: 4, channels: 8 });
      expect(field(kind, 'weapon.launchers')).toMatchObject({ label: 'Launchers', min: 1, max: 8, step: 1 });
      expect(field(kind, 'weapon.ammo').label).toBe('Missiles per launcher');
      const set = (n: number): number => missiles(changed(kind, { 'weapon.launchers': n }), kind).launchers;
      expect([set(0), set(2.6), set(8), set(9)]).toEqual([1, 3, 8, 8]);
    }
    expect(field('gun', 'weapon.launchers')).toBeUndefined();
    expect(field('gun', 'weapon.ammo').label).toBe('Bursts');
    expect(DEFAULT_CATALOG.defences.gun.weapon).toMatchObject({ ammo: 80, channels: 1 });
  });
});

describe('where the launchers stand', () => {
  const everywhere = (): boolean => true;
  const away = (places: readonly LonLat[]): number[] => places.map((p) => Math.round(groundDistance(HOME, p)));
  /** Land up to a straight coast this far east of the battery. */
  const east = (metres: number) => (p: LonLat): boolean => p.lon < at(metres / 1000).lon;

  it('spreads them evenly on the ring, the first to the north-east', () => {
    for (const count of [2, 3, 4, 8]) {
      const places = standPlaces(HOME, count, everywhere);
      expect(places).toHaveLength(count);
      places.forEach((p, i) => {
        expect(groundDistance(HOME, p)).toBeCloseTo(STAND_RING_M, 3);
        expect(bearing(HOME, p)).toBeCloseTo((45 + (360 * i) / count) % 360, 3);
      });
    }
  });

  it('puts one alone at the battery, and does not ask for the ground', () => {
    const ask = (): boolean => {
      throw new Error('asked');
    };
    expect(standPlaces({ lon: 3, lat: 4 }, 1, ask)).toEqual([{ lon: 3, lat: 4 }]);
  });

  it('leaves those on land where they are, and all of them when the battery is not on land itself', () => {
    const ring = standPlaces(HOME, 4, everywhere);
    expect(standPlaces(HOME, 4, () => false)).toEqual(ring);
    // The coast runs north to south, 500 m east of the battery.
    expect(standPlaces(HOME, 4, east(500)).slice(1, 3)).not.toContainEqual(ring[1]);
    expect(standPlaces(HOME, 4, east(500)).slice(2)).toEqual(ring.slice(2));
  });

  it('turns those in the sea along the ring to the nearest land', () => {
    const places = standPlaces(HOME, 4, east(500));
    // 500 m east on the ring is at 24.6 and at 155.4 degrees, and it tries every 7.5 degrees from its own.
    expect(places.map((p) => Math.round(bearing(HOME, p) * 10) / 10)).toEqual([22.5, 157.5, 225, 315]);
    expect(away(places)).toEqual([1200, 1200, 1200, 1200]);
  });

  it('looks further in only when the ring has no room left', () => {
    // An island of 900 m: nothing on the ring, and 800 m straight ahead.
    const island = standPlaces(HOME, 4, (p) => groundDistance(HOME, p) < 900);
    expect(away(island)).toEqual([800, 800, 800, 800]);
    expect(island.map((p) => Math.round(bearing(HOME, p)))).toEqual([45, 135, 225, 315]);
  });

  it('stands in the shallow water in front of the battery where there is no land', () => {
    for (let count = 2; count <= 8; count++) {
      const places = standPlaces(HOME, count, (p) => groundDistance(HOME, p) < 300);
      expect(away(places)).toEqual(places.map(() => 600));
      places.forEach((p, i) => expect(bearing(HOME, p)).toBeCloseTo((45 + (360 * i) / count) % 360, 3));
    }
  });

  it('is on the ground of the run, and only batteries with missiles have any', () => {
    const slope: HeightField = { heightAt: (lon, lat) => 300 + 5000 * (lon - HOME.lon) + 3000 * lat };
    const kinds: DefenceKind[] = [...BATTERIES, 'gun', 'radar'];
    const s = scenario({ defences: kinds.map((kind, i) => defence(kind, kind, at(5 * i))) });
    for (const d of createSimulation(s, slope).defences) {
      if (d.kind === 'gun' || d.kind === 'radar') {
        expect(d.stands).toEqual([]);
        expect(d.ammo).toBe(d.kind === 'gun' ? 80 : 0);
        continue;
      }
      expect(d.stands).toHaveLength(4);
      expect(d.ammo).toBe(16);
      for (const { pos, ammo, reload } of d.stands) {
        expect(groundDistance(d.pos, pos)).toBeCloseTo(STAND_RING_M, 3);
        expect(pos.h).toBeCloseTo(slope.heightAt(pos.lon, pos.lat), 6);
        expect([ammo, reload]).toEqual([4, 0]);
      }
    }
  });

  it('takes no ripple in the water for land', () => {
    const coast = at(0.5).lon;
    const beach: HeightField = { heightAt: (lon) => (lon < coast ? 3 : 0.2 + 0.2 * Math.sin(lon * 5000)) };
    const s = scenario({ defences: [defence('d', 'mediumRange')] });
    const [d] = createSimulation(s, beach).defences;
    expect(d!.stands.map(({ pos }) => ({ lon: pos.lon, lat: pos.lat }))).toEqual(standPlaces(HOME, 4, east(500)));
    expect(d!.stands.every((x) => x.pos.h === 3)).toBe(true);
  });

  it('is where the run is told, when it is told', () => {
    const told = [at(0.7, 10), at(0.8, 100), at(0.9, 200), at(1, 300)];
    const s = scenario({ defences: [defence('d', 'mediumRange'), defence('e', 'mediumRange', at(9))] });
    const [d, e] = createSimulation(s, land, undefined, new Map([['d', told]])).defences;
    expect(d!.stands.map(({ pos }) => pos)).toEqual(told.map((p) => ({ ...p, h: 10 })));
    expect(e!.stands.map(({ pos }) => ({ lon: pos.lon, lat: pos.lat }))).toEqual(standPlaces(at(9), 4, everywhere));
  });
});

/** What holds for any coast. Returns how many stand in the water. */
function checkPlaces(count: number, isLand: (p: LonLat) => boolean, what: string): number {
  let asked = 0;
  const ask = (p: LonLat): boolean => (asked++, isLand(p));
  const places = standPlaces(HOME, count, ask);
  expect(asked, what).toBeLessThanOrEqual(201);
  expect(places, what).toEqual(standPlaces(HOME, count, isLand));
  expect(places, what).toHaveLength(count);
  const between = Math.round(48 / count);
  /** Everywhere a launcher looks for land. */
  const tried = [1.2, 1, 0.8, 0.6].flatMap((km) =>
    Array.from({ length: count * between }, (_, i) => at(km, 45 + (360 * i) / (count * between))),
  );
  const near = Math.min(...places.map((p) => groundDistance(HOME, p)));
  const apart = Math.min(...places.flatMap((p, i) => places.slice(i + 1).map((q) => groundDistance(p, q))));
  expect(near, what).toBeGreaterThan(599.9);
  expect(apart, what).toBeGreaterThan(449.9);
  let wet = 0;
  places.forEach((p, i) => {
    const bearingDeg = 45 + (360 * i) / count;
    const own = at(1.2, bearingDeg);
    if (isLand(own)) expect(p, what).toEqual(own);
    if (isLand(p)) return;
    wet++;
    expect(groundDistance(p, at(0.6, bearingDeg)), what).toBeLessThan(0.1);
    const room = tried.some((q) => isLand(q) && places.every((r, j) => j === i || groundDistance(q, r) >= 450));
    expect(room, `${what}: launcher ${i + 1} is in the water beside free land`).toBe(false);
  });
  return wet;
}

describe('launchers on any coast', () => {
  const COUNTS = [2, 3, 4, 5, 6, 7, 8];
  /** East and north of the battery, metres. */
  const local = (p: LonLat): [number, number] => {
    const [d, b] = [groundDistance(HOME, p), (bearing(HOME, p) * Math.PI) / 180];
    return [d * Math.sin(b), d * Math.cos(b)];
  };

  it('all stand on land where the coast is straight, however near', () => {
    for (const count of COUNTS) {
      for (let bearingDeg = 0; bearingDeg < 360; bearingDeg += 11) {
        const [x, y] = [Math.sin((bearingDeg * Math.PI) / 180), Math.cos((bearingDeg * Math.PI) / 180)];
        for (const metres of [1, 50, 200, 400, 600, 700, 850, 1000, 1150, 1199]) {
          const what = `${count} launchers, the sea ${metres} m away at ${bearingDeg} degrees`;
          const wet = checkPlaces(count, (p) => local(p)[0] * x + local(p)[1] * y < metres, what);
          expect(wet, what).toBe(0);
        }
      }
    }
  }, 60_000);

  it('keep apart in bays, on capes and on small islands', () => {
    for (const count of COUNTS) {
      for (const width of [100, 250, 500, 800, 1100]) {
        // A bay that reaches in from the east as far as 100 m from the battery, and a cape the other way round.
        checkPlaces(count, (p) => local(p)[0] < 100 || Math.abs(local(p)[1]) > width, `${count}, bay of ${width} m`);
        checkPlaces(count, (p) => local(p)[0] < 100 && Math.abs(local(p)[1]) < width, `${count}, cape of ${width} m`);
        const wet = checkPlaces(count, (p) => groundDistance(HOME, p) < width, `${count}, island of ${width} m`);
        expect(wet).toBe(width < 600 ? count : 0);
      }
    }
  });

  it('keep apart on random coasts', () => {
    const rng = mulberry32(5);
    let coasts = 0;
    let wet = 0;
    while (coasts < 300) {
      const waves = Array.from({ length: 5 }, () => [rng() * 6 - 3, rng() * 6 - 3, rng() * 7] as const);
      const isLand = (p: LonLat): boolean => {
        const [x, y] = local(p);
        return waves.reduce((sum, [a, b, c]) => sum + Math.sin((a * x + b * y) / 1000 + c), 0) > 0;
      };
      if (!isLand(HOME)) continue;
      coasts++;
      const count = 2 + Math.floor(rng() * 7);
      wet += checkPlaces(count, isLand, `random coast ${coasts}, ${count} launchers`);
    }
    // Hardly any has to stand in the water while there is land about.
    expect(wet).toBeLessThan(60);
  });
});

// ---------------------------------------------------------------- firing

interface Shot {
  time: number;
  defenceId: string;
  threatId: number;
  stand: number;
}

/** Steps on, and says from which launcher each shot of the step came. */
function step(sim: Simulation, events: SimEvent[] = []): Shot[] {
  const fresh = sim.advance(STEP);
  events.push(...fresh);
  return ofType(fresh, 'interceptorLaunched').map((e) => {
    // It starts in the last part of a step and only moves in the next.
    const it = sim.interceptors.find((i) => i.id === e.interceptorId)!;
    const from = sim.defences.find((d) => d.id === e.defenceId)!.stands[it.stand - 1]!;
    expect(e.pos).toEqual(from.pos);
    expect(it.pos).toEqual(from.pos);
    return { time: e.time, defenceId: e.defenceId, threatId: e.threatId, stand: it.stand };
  });
}

/** This many threats at the same moment, from launchers side by side. */
function salvo(kind: 'ballistic' | 'cruise' | 'drone', battery: DefenceKind, count: number, km: number): Scenario {
  return scenario({
    sites: [site('s')],
    defences: [{ ...defence('d', battery), facingDeg: 90 }],
    launchers: Array.from({ length: count }, (_, i) => launcher(`l${i}`, kind, at(km, 88 + i), 's')),
  });
}

describe('the launchers of one battery', () => {
  it.each([
    ['longRange', 'ballistic', 300],
    ['highAltitude', 'ballistic', 400],
    ['mediumRange', 'cruise', 60],
    ['shortRange', 'drone', 20],
  ] as const)('of the %s kind fire at four threats within a second and a half, one each', (battery, kind, km) => {
    const sim = createSimulation(salvo(kind, battery, 4, km), land, withHitChance(1));
    const shots: Shot[] = [];
    while (!sim.finished) shots.push(...step(sim));
    const first = shots.slice(0, 4);
    expect(first.map((s) => s.stand)).toEqual([1, 2, 3, 4]);
    expect(new Set(first.map((s) => s.threatId)).size).toBe(4);
    expect(first[3]!.time - first[0]!.time).toBeLessThanOrEqual(1.5);
  });

  it('start a missile at the launcher, not at the radar, and it still gets there', () => {
    const sim = createSimulation(salvo('drone', 'mediumRange', 4, 40), land, withHitChance(1));
    const events: SimEvent[] = [];
    const shots: Shot[] = [];
    while (!sim.finished) shots.push(...step(sim, events));
    expect(shots.length).toBeGreaterThanOrEqual(4);
    const starts = ofType(events, 'interceptorLaunched').slice(0, 4).map((e) => e.pos);
    for (const [i, p] of starts.entries()) {
      expect(groundDistance(HOME, p)).toBeCloseTo(STAND_RING_M, 3);
      for (const q of starts.slice(i + 1)) expect(groundDistance(p, q)).toBeGreaterThan(1500);
    }
    expect(sim.report().score).toBe(100);
  });

  it('take turns: the fullest first, then the one that waited longest, then the first', () => {
    // Slow shooting at one threat after another, and nothing ever hits.
    const catalog = changed('mediumRange', { 'weapon.reloadS': 0.1, 'weapon.channels': 1, 'weapon.ammo': 3 }, withHitChance(1e-12));
    const sim = createSimulation(salvo('drone', 'mediumRange', 12, 40), land, catalog);
    const shots: Shot[] = [];
    while (!sim.finished) shots.push(...step(sim));
    expect(shots.map((s) => s.stand)).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]);
  });

  it('do not wait for a fuller one that is still reloading', () => {
    // Two launchers, two channels, and a reload longer than a flight: after 1 and 2 have fired neither is ready.
    const catalog = changed('mediumRange', { 'weapon.launchers': 2, 'weapon.reloadS': 7 }, withHitChance(1e-12));
    const sim = createSimulation(salvo('drone', 'mediumRange', 8, 40), land, catalog);
    const shots: Shot[] = [];
    while (!sim.finished) shots.push(...step(sim));
    expect(shots.map((s) => s.stand)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);
    expect(shots[2]!.time - shots[0]!.time).toBeCloseTo(7, 6);
    expect(shots[3]!.time - shots[1]!.time).toBeCloseTo(7, 6);
  });

  it('never have more in the air than the battery has channels', () => {
    const sim = createSimulation(salvo('ballistic', 'longRange', 12, 300), land, changed('longRange', { 'weapon.channels': 3 }));
    let most = 0;
    while (!sim.finished) {
      step(sim);
      most = Math.max(most, sim.defences[0]!.busyChannels);
    }
    expect(most).toBe(3);
  });

  it('are gone with the battery, which a strike aims at as before', () => {
    const s = scenario({
      defences: [{ ...defence('d', 'mediumRange', HOME, 'hold') }],
      launchers: [launcher('l', 'ballistic', at(300), 'd')],
    });
    const sim = createSimulation(s, land);
    const events: SimEvent[] = [];
    while (!sim.finished) step(sim, events);
    const [hit] = ofType(events, 'impact');
    expect(groundDistance(hit!.pos, HOME)).toBeLessThan(1);
    expect(sim.defences[0]!.alive).toBe(false);
  });
});

// ---------------------------------------------------------------- random games

/** Hills with a wide bay in them, so that some launchers are moved in from the sea. */
const bays: HeightField = { heightAt: (lon, lat) => 130 + 220 * Math.sin(lon * 70) * Math.cos(lat * 90) };

function oddNumbers(rng: () => number): Catalog {
  const some = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  return BATTERIES.reduce(
    (catalog, kind) =>
      changed(kind, {
        'weapon.launchers': some([1, 2, 3, 4, 5, 8]),
        'weapon.ammo': some([0, 1, 2, 4, 9]),
        'weapon.channels': some([1, 2, 5, 8, 32]),
        'weapon.reloadS': some([0.1, 1, 3, 5, 11]),
      }, catalog),
    DEFAULT_CATALOG,
  );
}

/** What one play of a game is, launcher by launcher. */
interface Play {
  events: SimEvent[];
  shots: Shot[];
  end: string;
}

const plain = (sim: Simulation): string =>
  JSON.stringify([sim.time, sim.report(), sim.defences.map((d) => [d.id, d.ammo, d.reload, d.stands]), sim.interceptors]);

describe('in random games', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('every launcher keeps its count, its reload time and its place (seed %d)', (seed) => {
    const rng = mulberry32(seed * 77);
    const catalog = seed % 3 === 0 ? DEFAULT_CATALOG : oddNumbers(rng);
    const game = quickStart({ lon: 10, lat: 46 }, seed % 2 ? 'hard' : 'medium', seed, bays, catalog);
    const sim = createSimulation(game, bays, catalog);

    for (const d of sim.defences) {
      const spec = catalog.defences[d.kind].weapon;
      if (spec?.type !== 'missile') continue;
      const ashore = bays.heightAt(d.pos.lon, d.pos.lat) > 0;
      expect(d.stands).toHaveLength(spec.launchers);
      for (const s of d.stands) {
        if (ashore) expect(bays.heightAt(s.pos.lon, s.pos.lat)).toBeGreaterThan(0);
        expect(s.pos.h).toBe(surfaceAt(bays, s.pos.lon, s.pos.lat));
      }
    }

    const fired = new Map<string, { count: number; time: number }>();
    const shots: Shot[] = [];
    while (!sim.finished) {
      const before = sim.defences.map((d) => d.stands.map((s) => ({ ammo: s.ammo, reload: s.reload })));
      for (const shot of step(sim)) {
        shots.push(shot);
        const key = `${shot.defenceId}/${shot.stand}`;
        const last = fired.get(key);
        const spec = missiles(catalog, sim.defences.find((d) => d.id === shot.defenceId)!.kind);
        if (last) expect(shot.time - last.time).toBeGreaterThanOrEqual(spec.reloadS - 1e-6);
        fired.set(key, { count: (last?.count ?? 0) + 1, time: shot.time });
        // Of the launchers that could fire then, the fullest did.
        const could = before[sim.defences.findIndex((d) => d.id === shot.defenceId)]!;
        const fullest = Math.max(...could.filter((s) => s.reload <= STEP + 1e-9).map((s) => s.ammo));
        expect(could[shot.stand - 1]!.ammo).toBe(fullest);
      }
      for (const d of sim.defences) {
        const spec = catalog.defences[d.kind].weapon;
        if (spec?.type !== 'missile') continue;
        expect(d.busyChannels).toBeLessThanOrEqual(spec.channels);
        expect(d.busyChannels).toBe(sim.interceptors.filter((i) => i.defenceId === d.id).length);
        d.stands.forEach((s, i) => expect(s.ammo + (fired.get(`${d.id}/${i + 1}`)?.count ?? 0)).toBe(spec.ammo));
        expect(d.ammo).toBe(d.stands.reduce((sum, s) => sum + s.ammo, 0));
        const loaded = d.stands.filter((s) => s.ammo > 0);
        if (loaded.length > 0) expect(d.reload).toBe(Math.min(...loaded.map((s) => s.reload)));
      }
    }
    expect(shots.length).toBe(sim.report().interceptors.fired);
  }, 60_000);

  it('goes back in time and forward again to the same run, launcher by launcher', () => {
    let used = 0;
    for (let seed = 1; seed <= 5; seed++) {
      const rng = mulberry32(seed);
      const catalog = seed % 2 ? DEFAULT_CATALOG : oddNumbers(rng);
      const sim = createSimulation(quickStart({ lon: 10, lat: 46 }, 'hard', seed, bays, catalog), bays, catalog);
      const play = (): Play => {
        const events: SimEvent[] = [];
        const shots: Shot[] = [];
        while (!sim.finished) shots.push(...step(sim, events));
        return { events, shots, end: plain(sim) };
      };
      while (sim.report().interceptors.fired < 6 && !sim.finished) step(sim);
      const saved = sim.snapshot();
      const then = plain(sim);
      const units = sim.defences.map((d) => d.stands);
      const objects = units.flat();
      const first = play();
      for (let again = 0; again < 2; again++) {
        sim.restore(saved);
        expect(plain(sim)).toBe(then);
        // The same objects, which the scene and the panel hold on to.
        sim.defences.forEach((d, i) => expect(d.stands).toBe(units[i]));
        sim.defences.flatMap((d) => d.stands).forEach((s, i) => expect(s).toBe(objects[i]));
        expect(play()).toEqual(first);
      }
      used += new Set(first.shots.map((s) => `${s.defenceId}/${s.stand}`)).size;
    }
    expect(used).toBeGreaterThan(20);
  }, 120_000);
});
