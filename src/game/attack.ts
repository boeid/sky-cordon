/** Makes an attack for the player to defend against. */
import { catalogFor } from './catalog';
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
  band: readonly [number, number],
  target: LonLat,
  rng: Rng,
  terrain: HeightField,
  catalog: Catalog,
): LonLat {
  const [lo, hi] = band;
  let point = target;
  let atSea: LonLat | null = null;
  let onLand: LonLat | null = null;
  for (let i = 0; i < LAUNCH_TRIES; i++) {
    point = destination(target, 360 * rng(), lo + (hi - lo) * rng());
    const land = terrain.heightAt(point.lon, point.lat) > 0;
    if (land) onLand ??= point;
    else if (atSea) continue;
    if (!fliesThrough(kind, point, target, terrain, catalog)) continue;
    if (land) return point;
    atSea = point;
  }
  return atSea ?? onLand ?? point;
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
 */
export function generateAttack(
  scenario: Scenario,
  difficulty: Difficulty,
  terrain: HeightField,
  catalog?: Catalog,
): Scenario {
  if (scenario.sites.length === 0) return scenario;
  const numbers = catalogFor(scenario, catalog);
  const { launchers } = numbers;
  const rng = mulberry32(scenario.seed ^ 0x5eed);
  const first = Math.floor(rng() * scenario.sites.length);
  const plans: Planned[] = [];
  WAVES[difficulty].forEach((wave, i) => {
    const spec = launchers[wave.kind];
    const band = launchBand(wave.kind, spec);
    if (!band) return;
    const target = scenario.sites[(first + i) % scenario.sites.length] as ScenarioSite;
    const pos = launchPoint(wave.kind, band, target.pos, rng, terrain, numbers);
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
