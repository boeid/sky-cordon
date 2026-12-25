import { describe, expect, it } from 'vitest';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  bearing,
  bearingInSector,
  createSimulation,
  facingOf,
  flatTerrain,
  mulberry32,
  quickStart,
  ridgeTerrain,
  surfaceAt,
  toVec,
  withCatalogValue,
} from '../../src/game';
import type {
  Catalog,
  DefenceKind,
  DefenceState,
  FiringState,
  HeightField,
  Scenario,
  ScenarioDefence,
  SimEvent,
  Simulation,
} from '../../src/game';
import { at, defence, launcher, ofType, scenario, site } from './helpers';

/** The catalogue with these numbers of one defence kind changed. */
function changed(kind: DefenceKind, values: Record<string, number>, from: Catalog = DEFAULT_CATALOG): Catalog {
  return Object.entries(values).reduce((catalog, [key, value]) => {
    const field = CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;
    return withCatalogValue(catalog, field, value);
  }, from);
}

/** Fan 1 looks west, where the attacks of these tests come from. */
const west = (kind: DefenceKind, id = 'd', km = 0): ScenarioDefence => ({
  ...defence(id, kind, at(km, 270)),
  facingDeg: 270,
  facing2Deg: 90,
});

/** Missiles from `km` to the west at a city, against these units. */
function attack(
  defences: ScenarioDefence[],
  { kind = 'ballistic' as const, km = 300, count = 1, interval = 10 }: { kind?: 'ballistic' | 'cruise' | 'drone'; km?: number; count?: number; interval?: number } = {},
  catalog: Catalog = DEFAULT_CATALOG,
  terrain: HeightField = flatTerrain(),
): Simulation {
  const s = scenario({
    sites: [site('s')],
    defences,
    launchers: [launcher('l', kind, at(km, 270), 's', { count, interval })],
  });
  return createSimulation(s, terrain, catalog);
}

/** Steps until the battery's answer is one that `wanted` takes. */
function until<T extends FiringState['is']>(
  sim: Simulation,
  id: string,
  is: T,
  events: SimEvent[] = [],
): Extract<FiringState, { is: T }> {
  while (sim.time < 2000) {
    const state = sim.firingState(id);
    if (state?.is === is) return state as Extract<FiringState, { is: T }>;
    events.push(...sim.advance(0.05));
    if (sim.finished) break;
  }
  throw new Error(`${id} never said "${is}"; it says ${JSON.stringify(sim.firingState(id))}`);
}

const shotsBy = (events: readonly SimEvent[], id: string) =>
  ofType(events, 'interceptorLaunched').filter((e) => e.defenceId === id);

describe('why a battery is not firing', () => {
  it('has nothing to say for a unit without a weapon or one that is not there', () => {
    const sim = attack([west('radar')]);
    expect(sim.firingState('d')).toBeNull();
    expect(sim.firingState('nobody')).toBeNull();
  });

  it('says so when nothing is flying that it can hit', () => {
    expect(attack([west('longRange')]).firingState('d')).toEqual({ is: 'noThreat' });
    const drones = attack([west('longRange')], { kind: 'drone', km: 50 });
    drones.advance(10);
    expect(drones.threats).toHaveLength(1);
    expect(drones.firingState('d')).toEqual({ is: 'noThreat' });
  });

  it('gives the height and the limit of a missile that crosses the fan too high', () => {
    const sim = attack([west('longRange')]);
    sim.advance(200);
    const missile = sim.threats[0]!;
    // Seen, inside the fan, and between 50 and 90 km up: only the height is in the way.
    expect(missile.seen).toBe(true);
    const state = sim.firingState('d');
    expect(state).toMatchObject({ is: 'high', threatId: missile.id, kind: 'ballistic', limitKm: 30 });
    expect(state).toMatchObject({ heightKm: sim.threatHeight(missile.id)! / 1000 });
    expect(sim.threatHeight(missile.id)).toBeGreaterThan(50_000);
    expect(sim.threatHeight(999)).toBeNull();
    // And it really does not shoot until the missile has come down to the limit.
    const events: SimEvent[] = [];
    until(sim, 'd', 'firing', events);
    expect(shotsBy(events, 'd')).toHaveLength(0);
    expect(sim.threatHeight(missile.id)).toBeLessThanOrEqual(30_000.01);
  });

  it('measures the height from the ground under the missile', () => {
    const sim = attack([west('longRange')], {}, DEFAULT_CATALOG, flatTerrain(2000));
    sim.advance(100);
    expect(sim.threatHeight(sim.threats[0]!.id)).toBeCloseTo(sim.threats[0]!.pos.h - 2000, 6);
  });

  it('gives the lowest height of a missile that is under it', () => {
    const sim = attack([west('highAltitude')]);
    sim.setDefenceMode('d', 'hold');
    while (sim.threats.length === 0 || sim.threats[0]!.timeToImpact > 8) sim.advance(1);
    sim.setDefenceMode('d', 'auto');
    const state = sim.firingState('d');
    expect(state).toMatchObject({ is: 'low', limitKm: 20 });
    expect(state?.is === 'low' && state.heightKm).toBeLessThan(20);
    expect(shotsBy(sim.advance(20), 'd')).toHaveLength(0);
  });

  it('gives the distance and the range of one that is too far', () => {
    const sim = attack([west('mediumRange')], { kind: 'cruise', km: 200 });
    sim.advance(5);
    const state = sim.firingState('d');
    expect(state).toMatchObject({ is: 'far', kind: 'cruise', rangeKm: 40 });
    expect(state?.is === 'far' && state.distanceKm).toBeCloseTo(199, -1);
  });

  it('names the fan that is on when the missile is outside it', () => {
    // No height limit to speak of, so that the fan is all that stands in the way.
    const catalog = changed('longRange', { 'weapon.maxTargetKm': 500, 'weapon.rangeKm': 1000, sensorKm: 1000 });
    const east: ScenarioDefence = { ...west('longRange'), facingDeg: 90, facing2Deg: 90 };
    const sim = attack([east, west('radar', 'r')], {}, catalog);
    sim.advance(60);
    expect(sim.firingState('d')).toMatchObject({ is: 'fan', fan: 1 });
    sim.switchFan('d', 2);
    expect(sim.firingState('d')).toEqual({ is: 'switching', seconds: 10 });
    expect(sim.advance(9.9).filter((e) => e.type === 'interceptorLaunched')).toHaveLength(0);
    sim.advance(0.1);
    expect(sim.firingState('d')).toMatchObject({ is: 'fan', fan: 2 });
  });

  it('names the fan before the height and the distance, which change by themselves', () => {
    const sim = attack([west('longRange')]);
    sim.advance(200);
    // Far too high and, at first, too far as well.
    expect(sim.firingState('d')).toMatchObject({ is: 'high' });
    sim.switchFan('d', 2);
    sim.advance(10);
    expect(sim.threatHeight(sim.threats[0]!.id)).toBeGreaterThan(30_000);
    expect(sim.firingState('d')).toMatchObject({ is: 'fan', fan: 2 });
  });

  it('names a missile on its way before one that is just taking off', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [west('highAltitude')],
      launchers: [
        launcher('l', 'ballistic', at(500, 270), 's', { count: 1 }),
        launcher('m', 'ballistic', at(200, 270), 's', { count: 1, startTime: 60 }),
      ],
    });
    const sim = createSimulation(s, flatTerrain(), DEFAULT_CATALOG);
    sim.advance(62);
    const [first, second] = sim.threats;
    // The second one is nearer, but not yet as high as this battery starts.
    expect(sim.threatHeight(second!.id)).toBeLessThan(20_000);
    expect(sim.firingState('d')).toMatchObject({ threatId: first!.id });
  });

  it('says when no radar sees the missile', () => {
    // A ridge between the battery and a low flyer well inside its range.
    const ridge = ridgeTerrain({ lon: at(12, 270).lon, heightM: 1500, halfWidthM: 4000 });
    const sim = attack([west('mediumRange')], { kind: 'cruise', km: 35 }, DEFAULT_CATALOG, ridge);
    sim.advance(1);
    expect(sim.threats[0]!.seen).toBe(false);
    expect(sim.firingState('d')).toMatchObject({ is: 'unseen', kind: 'cruise' });
    expect(shotsBy(sim.advance(1), 'd')).toHaveLength(0);
  });

  it('says that it is destroyed, holding its fire or out of missiles, in that order', () => {
    const catalog = changed('longRange', { 'weapon.launchers': 1, 'weapon.ammo': 1 });
    const sim = attack([west('longRange')], { count: 2, interval: 30 }, catalog);
    until(sim, 'd', 'firing');
    until(sim, 'd', 'empty');
    expect(sim.defences[0]!.ammo).toBe(0);
    sim.setDefenceMode('d', 'hold');
    sim.switchFan('d', 2);
    expect(sim.firingState('d')).toEqual({ is: 'holding' });

    const s = scenario({
      defences: [{ ...west('longRange'), mode: 'hold' }],
      launchers: [launcher('l', 'ballistic', at(300, 270), 'd', { count: 2, interval: 1 })],
    });
    const hit = createSimulation(s, flatTerrain());
    expect(hit.firingState('d')).toEqual({ is: 'holding' });
    while (!hit.finished) hit.advance(5);
    expect(hit.defences[0]!.alive).toBe(false);
    expect(hit.firingState('d')).toEqual({ is: 'destroyed' });
  });

  it('counts down the reload', () => {
    const sim = attack([west('longRange')], { count: 2, interval: 1 }, changed('longRange', { 'weapon.launchers': 1 }));
    const events: SimEvent[] = [];
    const state = until(sim, 'd', 'reloading', events);
    expect(shotsBy(events, 'd')).toHaveLength(1);
    expect(state.seconds).toBe(sim.defences[0]!.reload);
    expect(state.seconds).toBeGreaterThan(4);
    expect(shotsBy(sim.advance(state.seconds - 0.3), 'd')).toHaveLength(0);
  });

  it('is reloading, or empty, only when all its launchers are', () => {
    const catalog = changed('longRange', { 'weapon.launchers': 2, 'weapon.ammo': 2 });
    const sim = attack([west('longRange')], { count: 7, interval: 0.5 }, catalog);
    const events: SimEvent[] = [];
    const state = until(sim, 'd', 'reloading', events);
    // One shot from each; the first to have fired is the first to be ready again.
    expect(shotsBy(events, 'd')).toHaveLength(2);
    const { stands } = sim.defences[0]!;
    expect(stands.every((s) => s.ammo === 1 && s.reload > 0)).toBe(true);
    expect(state.seconds).toBe(Math.min(...stands.map((s) => s.reload)));
    expect(stands[0]!.reload).toBeLessThan(stands[1]!.reload);
    expect(shotsBy(sim.advance(state.seconds + 0.1), 'd')).toHaveLength(1);
    // The one that is empty now does not count: the time is that of the other.
    expect(stands[0]!.ammo).toBe(0);
    expect(sim.firingState('d')).toMatchObject({ is: 'reloading', seconds: stands[1]!.reload });
    until(sim, 'd', 'empty', events);
    expect(stands.map((s) => s.ammo)).toEqual([0, 0]);
  });

  it('says when every channel is busy, and when there is nothing left to add', () => {
    const catalog = changed('longRange', { 'weapon.channels': 1, 'weapon.reloadS': 0 });
    const sim = attack([west('longRange')], { count: 2, interval: 1 }, catalog);
    until(sim, 'd', 'channels');
    expect(sim.defences[0]!.busyChannels).toBe(1);

    const one = attack([west('longRange')]);
    until(one, 'd', 'engaging');
    expect(one.defences[0]!.busyChannels).toBe(1);
  });

  it('says that another battery has the missile, before and after that one fires', () => {
    const two = [west('longRange', 'near', 5), west('longRange', 'far')];
    const sim = attack(two);
    const events: SimEvent[] = [];
    // Both can reach it, and the nearer one takes it at the next look.
    until(sim, 'near', 'firing', events);
    expect(sim.firingState('far')).toMatchObject({ is: 'taken' });
    until(sim, 'near', 'engaging', events);
    expect(sim.firingState('far')).toMatchObject({ is: 'taken' });
    expect(shotsBy(events, 'far')).toHaveLength(0);
  });

  it('lets a gun shoot at what a missile battery already has, and calls its ammunition out', () => {
    // A battery that hardly ever hits, so that the missile gets as far as the gun.
    const medium = { 'weapon.hitChance.cruise': 0.01, 'weapon.reloadS': 0, 'weapon.ammo': 200 };
    const catalog = changed('mediumRange', medium, changed('gun', { 'weapon.ammo': 2 }));
    const sim = attack([west('mediumRange', 'm'), west('gun')], { kind: 'cruise', km: 60 }, catalog);
    const whileCovered = new Set<string>();
    while (sim.defences[1]!.ammo > 0 && !sim.finished) {
      const state = sim.firingState('d')!;
      // Never 'taken', however many interceptors are on the way to it.
      expect(['noThreat', 'far', 'firing', 'reloading']).toContain(state.is);
      if (sim.threats[0] && sim.threats[0].assigned > 0) whileCovered.add(state.is);
      sim.advance(0.05);
    }
    expect(whileCovered).toContain('reloading');
    expect(sim.firingState('d')).toEqual({ is: 'empty' });
  });

  it('keeps to the missile it named while no other is nearer to being shot at', () => {
    const sim = attack([west('longRange')], { count: 3, interval: 5 });
    sim.advance(60);
    const [first, second] = sim.threats;
    // The first is the more urgent one, but the second is named when it was named before.
    expect(sim.firingState('d')).toMatchObject({ is: 'high', threatId: first!.id });
    expect(sim.firingState('d', second!.id)).toMatchObject({ is: 'high', threatId: second!.id });
    expect(sim.firingState('d', 999)).toMatchObject({ threatId: first!.id });
    // Once the first is inside the band it is nearer, whatever was named.
    while (sim.threatHeight(first!.id)! > 30_000) sim.advance(0.05);
    expect(sim.firingState('d', second!.id)).toMatchObject({ threatId: first!.id });
  });

  it('does not go to and fro between the missiles of a salvo', () => {
    // From beyond its range, so that new ones are still taking off while the first is on its way.
    const sim = attack([west('longRange')], { km: 330, count: 4 });
    const named: number[] = [];
    let id: number | undefined;
    while (!sim.finished) {
      sim.advance(0.5);
      const state = sim.firingState('d', id);
      if (!state || !('threatId' in state)) continue;
      id = state.threatId;
      if (named.at(-1) !== id) named.push(id);
    }
    expect(named.length).toBeGreaterThan(1);
    expect(named).toEqual([...new Set(named)]);
  });

  it('changes nothing in the run', () => {
    const made = quickStart({ lon: 10, lat: 46 }, 'hard', 4, flatTerrain(10));
    const plain = createSimulation(made, flatTerrain(10));
    const watched = createSimulation(made, flatTerrain(10));
    while (!plain.finished) {
      for (const d of watched.defences) watched.firingState(d.id);
      expect(watched.advance(0.25)).toEqual(plain.advance(0.25));
    }
    expect(watched.report()).toEqual(plain.report());
  }, 60_000);
});

// ---------------------------------------------------------------- random games

/** Rolling ground, so that low flyers are hidden now and then. */
const hills: HeightField = { heightAt: (lon, lat) => 250 + 250 * Math.sin(lon * 90) * Math.cos(lat * 110) };

/** Now and then other numbers, so that every kind of answer comes up. */
function oddNumbers(rng: () => number): Catalog {
  let catalog = DEFAULT_CATALOG;
  const kinds: DefenceKind[] = ['longRange', 'highAltitude', 'mediumRange', 'shortRange', 'gun'];
  for (const kind of kinds) {
    const some = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
    const launchers: Record<string, number> = kind === 'gun' ? {} : { 'weapon.launchers': some([1, 2, 4, 8]) };
    const values = { ...launchers, 'weapon.channels': some([1, 2, 3, 8]), 'weapon.reloadS': some([0, 1, 4, 9]), 'weapon.ammo': some([1, 3, 12]) };
    catalog = changed(kind, values, catalog);
  }
  // A sensor shorter than its weapon leaves a threat in reach unseen.
  return rng() < 0.5 ? changed('shortRange', { sensorKm: 6 }, catalog) : catalog;
}

/** A quick start with a few more launchers aimed at the batteries themselves. */
function randomGame(seed: number): Scenario {
  const made = quickStart({ lon: 10, lat: 46 }, seed % 2 ? 'hard' : 'medium', seed, hills);
  const rng = mulberry32(seed + 1000);
  const extra = made.defences
    .filter(() => rng() < 0.3)
    .map((d, i) => launcher(`x${i}`, 'ballistic', at(150 + 300 * rng(), 360 * rng(), d.pos), d.id, { count: 3, interval: 2, startTime: 200 * rng() }));
  return { ...made, launchers: [...made.launchers, ...extra] };
}

/** The same limit, worked out here from what anyone can see of the run, a step's flight either side. */
function beyond(sim: Simulation, scenario: Scenario, catalog: Catalog, id: string, state: FiringState): boolean {
  if (!('threatId' in state)) return true;
  const threat = sim.threats.find((t) => t.id === state.threatId)!;
  const unit = scenario.defences.find((d) => d.id === id)!;
  const battery = sim.defences.find((d) => d.id === id)!;
  const spec = catalog.defences[battery.kind];
  const above = (threat.pos.h - surfaceAt(hills, threat.pos.lon, threat.pos.lat)) / 1000;
  switch (state.is) {
    case 'high':
      return above > spec.weapon!.maxTargetKm && state.heightKm === above;
    case 'low':
      return above < spec.weapon!.minTargetKm && state.heightKm === above;
    case 'far': {
      const mast = toVec(battery.pos.lon, battery.pos.lat, battery.pos.h + spec.mastM);
      const to = toVec(threat.pos.lon, threat.pos.lat, threat.pos.h);
      const km = Math.hypot(to[0] - mast[0], to[1] - mast[1], to[2] - mast[2]) / 1000;
      return km > spec.weapon!.rangeKm && Math.abs(km - state.distanceKm) < 1e-6;
    }
    case 'fan':
      return !bearingInSector(bearing(battery.pos, threat.pos), facingOf(unit, state.fan), spec.sectorDeg);
    case 'unseen':
      return !threat.seen;
    default:
      return true;
  }
}

/** What the answer says of the launchers, worked out from the launchers themselves. */
function fitsLaunchers(battery: DefenceState, channels: number, state: FiringState): boolean {
  const loaded = battery.stands.filter((s) => s.ammo > 0);
  const next = Math.min(...loaded.map((s) => s.reload));
  const free = battery.busyChannels < channels;
  switch (state.is) {
    case 'empty':
      return loaded.length === 0;
    case 'reloading':
      return next > 0 && state.seconds === next && free;
    case 'channels':
      return loaded.length > 0 && !free;
    case 'firing':
      // By the next look, within a quarter of a second.
      return next <= 0.25 + 1e-9 && free;
    default:
      return true;
  }
}

/** The answers that say the battery cannot shoot at the threat it names. */
const LIMITS: readonly FiringState['is'][] = ['high', 'low', 'far', 'fan', 'unseen'];

const isShot = (e: SimEvent, id: string): boolean =>
  (e.type === 'interceptorLaunched' || e.type === 'gunBurst' || (e.type === 'intercept' && e.by === 'gun')) && e.defenceId === id;

describe('in random games', () => {
  it('shoots when the answer says it could, and never at what a named limit rules out', () => {
    const answers = new Map<FiringState['is'], number>();
    /** Those of batteries with several launchers. */
    const several = new Map<FiringState['is'], number>();
    const promises = { kept: 0, gone: 0, broken: [] as string[] };
    let limits = 0;
    for (let seed = 1; seed <= 14; seed++) {
      const rng = mulberry32(seed);
      const catalog = seed % 3 === 0 ? DEFAULT_CATALOG : oddNumbers(rng);
      const game = randomGame(seed);
      const sim = createSimulation(game, hills, catalog);
      /** Batteries that said they could shoot, until they do. */
      let waiting: { id: string; threatId: number; steps: number; excuse: boolean }[] = [];
      let limited: { id: string; threatId: number; is: string }[] = [];
      const kept = new Map<string, number>();
      for (let step = 0; !sim.finished && step < 40_000; step++) {
        // The player steps in now and then; that takes back what was said before.
        if (rng() < 0.005) {
          const d = sim.defences[Math.floor(rng() * sim.defences.length)]!;
          const r = rng();
          if (r < 0.3 || d.mode === 'hold') sim.setDefenceMode(d.id, d.mode === 'auto' && rng() < 0.4 ? 'hold' : 'auto');
          else if (r < 0.6) sim.switchFan(d.id, d.fan === 1 ? 2 : 1);
          else if (sim.threats.length) sim.setPriority(sim.threats[Math.floor(rng() * sim.threats.length)]!.id, rng() < 0.7);
          waiting = [];
          limited = [];
        }
        const events = sim.advance(0.05);

        // A limit named a step ago: a shot at that threat now means it has just come within it.
        for (const l of limited) {
          const shot = events.some((e) => isShot(e, l.id) && 'threatId' in e && e.threatId === l.threatId);
          if (!shot || !sim.threats.some((t) => t.id === l.threatId)) continue;
          const now = sim.firingState(l.id, l.threatId)!;
          expect('threatId' in now && now.threatId === l.threatId && now.is === l.is, `${seed}: ${l.id} shot while "${l.is}"`).toBe(false);
        }
        limited = [];

        waiting = waiting.filter((w) => {
          if (events.some((e) => isShot(e, w.id))) {
            promises.kept++;
            return false;
          }
          const threat = sim.threats.find((t) => t.id === w.threatId);
          // Only the run can take the promise back before the battery's next look: the threat
          // ends, or slips out of reach or out of sight, or the battery is hit, or another
          // battery that is ready by then takes it.
          if (!threat || events.some((e) => e.type === 'interceptorLaunched' && e.threatId === w.threatId)) w.excuse = true;
          else {
            const now = sim.firingState(w.id, w.threatId)!;
            if (now.is === 'destroyed') w.excuse = true;
            if ('threatId' in now && now.threatId === w.threatId && LIMITS.includes(now.is)) w.excuse = true;
          }
          if (++w.steps < 10) return true;
          if (w.excuse) promises.gone++;
          else promises.broken.push(`seed ${seed}, ${w.id}, step ${step}: ${JSON.stringify(sim.firingState(w.id))}`);
          return false;
        });

        for (const d of sim.defences) {
          const state = sim.firingState(d.id, kept.get(d.id));
          if (!state) continue;
          answers.set(state.is, (answers.get(state.is) ?? 0) + 1);
          if (d.stands.length > 0 && !fitsLaunchers(d, catalog.defences[d.kind].weapon!.channels, state)) {
            throw new Error(`${seed}: ${d.id} at step ${step}: ${JSON.stringify([state, d.stands, d.busyChannels])}`);
          }
          if (d.stands.length > 1) several.set(state.is, (several.get(state.is) ?? 0) + 1);
          if (!('threatId' in state)) continue;
          kept.set(d.id, state.threatId);
          if (state.is === 'firing') {
            if (!waiting.some((w) => w.id === d.id)) waiting.push({ id: d.id, threatId: state.threatId, steps: 0, excuse: false });
          } else if (LIMITS.includes(state.is)) {
            limits++;
            if (!beyond(sim, game, catalog, d.id, state)) throw new Error(`${seed}: ${d.id} at step ${step}: ${JSON.stringify(state)}`);
            limited.push({ id: d.id, threatId: state.threatId, is: state.is });
          }
        }
      }
    }
    expect(promises.broken).toEqual([]);
    expect(promises.kept).toBeGreaterThan(200);
    // The excuses above are the rare case, not the rule.
    expect(promises.gone).toBeLessThan(promises.kept / 100);
    expect(limits).toBeGreaterThan(10_000);
    const all: FiringState['is'][] = ['destroyed', 'holding', 'empty', 'switching', 'noThreat', 'engaging', 'taken', 'high', 'low', 'far', 'fan', 'unseen', 'channels', 'reloading', 'firing'];
    expect(all.filter((is) => !answers.get(is))).toEqual([]);
    expect(all.filter((is) => !several.get(is))).toEqual([]);
  }, 240_000);
});
