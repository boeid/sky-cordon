/** Makes an attack for the player to defend against. */
import { catalogFor } from './catalog';
import { middleOf } from './facing';
import { arcDuration } from './flight';
import { clamp, destination, groundDistance } from './geo';
import { previewPath } from './planning';
import { mulberry32 } from './rng';
import type { Rng } from './rng';
import type { HeightField } from './terrain';
import type { Catalog, Difficulty, LauncherSpec, LonLat, Scenario, ScenarioLauncher, ScenarioSite, ThreatKind } from './types';

interface Battery {
  kind: ThreatKind;
  count: number;
  interval: number;
}

const DRONES: Battery = { kind: 'drone', count: 6, interval: 8 };
const CRUISE_PAIR: Battery = { kind: 'cruise', count: 2, interval: 10 };
const CRUISE_THREE: Battery = { kind: 'cruise', count: 3, interval: 10 };
const BALLISTIC: Battery = { kind: 'ballistic', count: 3, interval: 10 };
const ROCKETS: Battery = { kind: 'rocket', count: 10, interval: 2 };
const ROCKETS_HALF: Battery = { kind: 'rocket', count: 6, interval: 2 };

const EASY: readonly Battery[] = [DRONES, DRONES, CRUISE_PAIR];
/** Medium's waves, which hard starts with too. */
const CORE: readonly Battery[] = [
  DRONES, DRONES, CRUISE_THREE, BALLISTIC, CRUISE_THREE, ROCKETS, CRUISE_THREE, ROCKETS, DRONES,
];
const WAVES: Readonly<Record<Difficulty, readonly Battery[]>> = {
  easy: EASY,
  medium: CORE,
  hard: [...CORE, DRONES, CRUISE_THREE, BALLISTIC, ROCKETS, ROCKETS_HALF],
};

/** Every kind of weapon the enemy has, in the order a limited attack takes them in turn. */
export const ENEMY_KINDS: readonly ThreatKind[] = ['ballistic', 'cruise', 'drone', 'rocket'];

/** The kinds a list names, each once and in that order; all of them when it names none. Takes anything. */
export function enemyKinds(list: unknown): ThreatKind[] {
  const named = Array.isArray(list) ? ENEMY_KINDS.filter((kind) => (list as unknown[]).includes(kind)) : [];
  return named.length > 0 ? named : [...ENEMY_KINDS];
}

/**
 * All that tunes an attack limited to some kinds of weapon. Its waves of the allowed kinds stay;
 * what the others would have sent is made up, by weight, with waves of the allowed kinds in turn.
 * `count` rounds weigh `weight` (above 0), so a smaller wave weighs its share.
 */
export const LIMITED_ATTACK = {
  waves: {
    drone: { count: 6, interval: 8, weight: 1 },
    cruise: { count: 3, interval: 10, weight: 2 },
    ballistic: { count: 3, interval: 10, weight: 3 },
    rocket: { count: 10, interval: 2, weight: 1 },
  },
  /** From how many directions its ballistic missiles come, seen from the middle of the sites. */
  directions: { easy: 1, medium: 2, hard: 3 },
  /** The widest a direction is, degrees; narrower where so many could not be `apartDeg` apart. */
  widthDeg: 40,
  apartDeg: 90,
} as const;

/** How the directions are turned when looking for land under them. */
const DIRECTION_TRIES = 24;

/** The waves of the difficulty with those of other kinds made up by waves of these, about as heavy. */
function limitedWaves(difficulty: Difficulty, kinds: readonly ThreatKind[]): Battery[] {
  const made: Battery[] = [];
  if (kinds.length === 0) return made;
  /** Weight taken out and not yet made up. */
  let owed = 0;
  let turn = 0;
  // A kind the difficulty has no waves of takes its turn first, so that it gets to come at all.
  const sends = (kind: ThreatKind): number => Number(WAVES[difficulty].some((w) => w.kind === kind));
  const order = [...kinds].sort((a, b) => sends(a) - sends(b));
  const next = (): ThreatKind => order[turn % order.length] as ThreatKind;
  for (const wave of WAVES[difficulty]) {
    if (kinds.includes(wave.kind)) {
      made.push(wave);
      continue;
    }
    const taken = LIMITED_ATTACK.waves[wave.kind];
    owed += (taken.weight * wave.count) / taken.count;
    while (owed >= LIMITED_ATTACK.waves[next()].weight - 1e-9) {
      const { count, interval, weight } = LIMITED_ATTACK.waves[next()];
      made.push({ kind: next(), count, interval });
      owed -= weight;
      turn++;
    }
  }
  // What is left makes one smaller wave; an attack is never left with nothing.
  const { count, interval, weight } = LIMITED_ATTACK.waves[next()];
  const rest = Math.round((owed * count) / weight);
  if (rest > 0 || made.length === 0) made.push({ kind: next(), count: Math.max(1, rest), interval });
  return made;
}

const LAUNCH_TRIES = 20;
/** A previewed flight that ends farther than this from its target ended early. */
const ARRIVED_M = 1;
/** How far from the target each kind is launched, before clamping into its reach. */
const LAUNCH_BAND_KM: Readonly<Record<ThreatKind, readonly [number, number]>> = {
  drone: [40, 120],
  cruise: [80, 300],
  ballistic: [150, 600],
  rocket: [20, 50],
};
/** Easy orders start somewhere in this many seconds. */
const START_SPREAD_S = 120;
/** Seconds within which every round of an attack arrives; null leaves arrivals to the flight times. */
const ARRIVAL_WINDOW_S: Readonly<Record<Difficulty, number | null>> = { easy: null, medium: 120, hard: 120 };
/** Keeps arrivals strictly inside the window despite clock steps and scatter. */
const WINDOW_MARGIN_S = 5;

/** Distances to launch from in metres, or null when the kind's reach (edited by a player) leaves none. */
function launchBand(kind: ThreatKind, spec: LauncherSpec): readonly [number, number] | null {
  const min = spec.minReachKm * 1000;
  const max = spec.maxReachKm * 1000;
  if (min > max) return null;
  const [near, far] = LAUNCH_BAND_KM[kind];
  return [clamp(near * 1000, min, max), clamp(far * 1000, min, max)];
}

/** True when the previewed flight gets all the way to the target. Arcs always do. */
function fliesThrough(kind: ThreatKind, from: LonLat, to: LonLat, terrain: HeightField, catalog: Catalog): boolean {
  if (catalog.launchers[kind].flight.type === 'arc') return true;
  const end = previewPath(kind, from, to, [], terrain, 2, catalog).at(-1);
  return end !== undefined && groundDistance(end, to) < ARRIVED_M;
}

/**
 * A point to launch from: on land with a flight that arrives, else at sea with a
 * flight that arrives, else (no try arrives) the first on land or the last drawn.
 */
function launchPoint(
  kind: ThreatKind,
  draw: () => LonLat,
  target: LonLat,
  terrain: HeightField,
  catalog: Catalog,
): LonLat {
  let point = target;
  let atSea: LonLat | null = null;
  let onLand: LonLat | null = null;
  for (let i = 0; i < LAUNCH_TRIES; i++) {
    point = draw();
    const land = terrain.heightAt(point.lon, point.lat) > 0;
    if (land) onLand ??= point;
    else if (atSea) continue;
    if (!fliesThrough(kind, point, target, terrain, catalog)) continue;
    if (land) return point;
    atSea = point;
  }
  return atSea ?? onLand ?? point;
}

/** Somewhere all round the target, at a distance within the band. */
function allRound(target: LonLat, [lo, hi]: readonly [number, number], rng: Rng): () => LonLat {
  return () => destination(target, 360 * rng(), lo + (hi - lo) * rng());
}

/** A few bearings from one place, each the middle of a narrow spread to launch from. */
interface Directions {
  middle: LonLat;
  widthDeg: number;
  bearings: number[];
}

/**
 * Directions as far apart as `LIMITED_ATTACK` asks, drawn from the seed and then turned to where
 * the most of their launch ground is land.
 */
function directionsFrom(
  middle: LonLat,
  howMany: number,
  [lo, hi]: readonly [number, number],
  rng: Rng,
  terrain: HeightField,
): Directions {
  const { apartDeg } = LIMITED_ATTACK;
  const widthDeg = Math.max(0, Math.min(LIMITED_ATTACK.widthDeg, 360 / howMany - apartDeg));
  const spare = Math.max(0, 360 - howMany * (widthDeg + apartDeg));
  const landUnder = (bearingDeg: number): number => {
    let land = 0;
    for (const turn of [-widthDeg / 2, 0, widthDeg / 2]) {
      for (const distM of [lo, (lo + hi) / 2, hi]) {
        const p = destination(middle, bearingDeg + turn, distM);
        if (terrain.heightAt(p.lon, p.lat) > 0) land++;
      }
    }
    return land;
  };
  let best: { bearings: number[]; land: number } = { bearings: [], land: -1 };
  for (let i = 0; i < DIRECTION_TRIES && best.land < 9 * howMany; i++) {
    const bearings = [360 * rng()];
    const shares = Array.from({ length: howMany }, () => rng());
    const whole = shares.reduce((a, b) => a + b, 0) || 1;
    for (let k = 1; k < howMany; k++) {
      bearings.push((bearings[k - 1] as number) + widthDeg + apartDeg + (spare * (shares[k - 1] as number)) / whole);
    }
    const land = bearings.reduce((sum, b) => sum + landUnder(b), 0);
    if (land > best.land) best = { bearings, land };
  }
  return { middle, widthDeg, bearings: best.bearings };
}

/**
 * Points in one of the directions from the middle, at about the band's distances from the target.
 * Null when the target is too far from the middle to be reached from out there.
 */
function fromDirection(
  { middle, widthDeg }: Directions,
  bearingDeg: number,
  target: LonLat,
  [lo, hi]: readonly [number, number],
  spec: LauncherSpec,
  rng: Rng,
): (() => LonLat) | null {
  const off = groundDistance(middle, target);
  // Farther than the target is from the middle, so that every bearing has such a point.
  const near = Math.max(lo, off + 1000);
  const far = Math.min(Math.max(hi, near + (hi - lo)), spec.maxReachKm * 1000);
  if (near > far) return null;
  // A metre inside the reach, clear of rounding; less where the longest reach is hardly over the shortest.
  const inside = Math.min(1, ((spec.maxReachKm - spec.minReachKm) * 1000) / 2);
  return () => {
    const turned = bearingDeg + widthDeg * (rng() - 0.5);
    const want = clamp(
      near + (far - near) * rng(),
      spec.minReachKm * 1000 + inside,
      spec.maxReachKm * 1000 - inside,
    );
    let short = 0;
    let long = want + off;
    for (let i = 0; i < 40; i++) {
      const half = (short + long) / 2;
      if (groundDistance(destination(middle, turned, half), target) < want) short = half;
      else long = half;
    }
    return destination(middle, turned, long);
  };
}

function flightSeconds(spec: LauncherSpec, from: LonLat, to: LonLat): number {
  const d = groundDistance(from, to);
  return spec.flight.type === 'arc' ? arcDuration(spec.flight, d, spec.speed) : d / spec.speed;
}

function unusedId(taken: Set<string>, stem: string): string {
  let n = 1;
  while (taken.has(`${stem}-${n}`)) n++;
  const id = `${stem}-${n}`;
  taken.add(id);
  return id;
}

interface Planned {
  battery: Battery;
  target: ScenarioSite;
  pos: LonLat;
  flight: number;
}

function startTimes(plans: readonly Planned[], difficulty: Difficulty, rng: Rng): number[] {
  const window = ARRIVAL_WINDOW_S[difficulty];
  if (window === null) return plans.map(() => Math.round(START_SPREAD_S * rng()));
  // Every round lands between `arrival` and `arrival + window`.
  const arrival = Math.ceil(Math.max(...plans.map((p) => p.flight))) + 10;
  return plans.map((p) => {
    const salvo = (p.battery.count - 1) * p.battery.interval;
    const slack = Math.max(0, window - WINDOW_MARGIN_S - salvo);
    return Math.round((arrival + slack * rng() - p.flight) * 10) / 10;
  });
}

/**
 * A copy of the scenario with Red launchers added around the Blue sites. Rounds
 * are cut to the catalogue's limit per order, and a kind that can reach nothing is left out.
 * `allowed` limits the attack to some kinds (none named means all): see `LIMITED_ATTACK`.
 */
export function generateAttack(
  scenario: Scenario,
  difficulty: Difficulty,
  terrain: HeightField,
  catalog?: Catalog,
  allowed?: readonly ThreatKind[],
): Scenario {
  if (scenario.sites.length === 0) return scenario;
  const numbers = catalogFor(scenario, catalog);
  const { launchers } = numbers;
  const rng = mulberry32(scenario.seed ^ 0x5eed);
  const first = Math.floor(rng() * scenario.sites.length);
  const kinds = enemyKinds(allowed);
  const limited = kinds.length < ENEMY_KINDS.length;
  // A limited attack makes up for a kind that can reach nothing too, so that it is not empty.
  const waves = limited
    ? limitedWaves(difficulty, kinds.filter((kind) => launchBand(kind, launchers[kind]) !== null))
    : WAVES[difficulty];
  const ballisticBand = launchBand('ballistic', launchers.ballistic);
  const directions =
    limited && ballisticBand && waves.some((w) => w.kind === 'ballistic')
      ? directionsFrom(
          middleOf(scenario.sites.map((s) => ({ pos: s.pos, weight: 1 }))) ?? (scenario.sites[0] as ScenarioSite).pos,
          LIMITED_ATTACK.directions[difficulty],
          ballisticBand,
          rng,
          terrain,
        )
      : null;
  let ballisticWaves = 0;
  const plans: Planned[] = [];
  waves.forEach((wave, i) => {
    const spec = launchers[wave.kind];
    const band = launchBand(wave.kind, spec);
    if (!band) return;
    const target = scenario.sites[(first + i) % scenario.sites.length] as ScenarioSite;
    let draw: (() => LonLat) | null = null;
    if (directions && wave.kind === 'ballistic') {
      const bearingDeg = directions.bearings[ballisticWaves++ % directions.bearings.length] as number;
      draw = fromDirection(directions, bearingDeg, target.pos, band, spec, rng);
    }
    const pos = launchPoint(wave.kind, draw ?? allRound(target.pos, band, rng), target.pos, terrain, numbers);
    const battery = { ...wave, count: Math.min(wave.count, spec.maxPerOrder) };
    plans.push({ battery, target, pos, flight: flightSeconds(spec, pos, target.pos) });
  });
  const starts = startTimes(plans, difficulty, rng);
  const taken = new Set<string>(
    [...scenario.sites, ...scenario.defences, ...scenario.launchers].map((x) => x.id),
  );
  for (const l of scenario.launchers) for (const o of l.orders) taken.add(o.id);
  const added: ScenarioLauncher[] = plans.map((p, i) => ({
    id: unusedId(taken, `red-${p.battery.kind}`),
    kind: p.battery.kind,
    pos: p.pos,
    orders: [
      {
        id: unusedId(taken, `order-${p.battery.kind}`),
        targetId: p.target.id,
        count: p.battery.count,
        startTime: starts[i] as number,
        interval: p.battery.interval,
      },
    ],
  }));
  const copy = copyScenario(scenario);
  copy.launchers.push(...added);
  return copy;
}

/** Deep copy of the plain data in a scenario. */
function copyScenario(s: Scenario): Scenario {
  const point = (p: LonLat): LonLat => ({ lon: p.lon, lat: p.lat });
  return {
    ...s,
    sites: s.sites.map((x) => ({ ...x, pos: point(x.pos) })),
    defences: s.defences.map((x) => ({ ...x, pos: point(x.pos) })),
    launchers: s.launchers.map((l) => ({
      ...l,
      pos: point(l.pos),
      orders: l.orders.map((o) => (o.waypoints ? { ...o, waypoints: o.waypoints.map(point) } : { ...o })),
    })),
  };
}
