import {
  CATALOG,
  createSimulation,
  destination,
  flatTerrain,
} from '../../src/game';
import type {
  Catalog,
  DefenceKind,
  DefenceSpec,
  HeightField,
  LonLat,
  Scenario,
  ScenarioDefence,
  ScenarioLauncher,
  ScenarioSite,
  SimEvent,
  SimEventType,
  Simulation,
  StrikeOrder,
  ThreatKind,
} from '../../src/game';

export const HOME: LonLat = { lon: 10, lat: 0 };

/** A point `km` from `from` on the given bearing. */
export function at(km: number, bearingDeg = 90, from: LonLat = HOME): LonLat {
  return destination(from, bearingDeg, km * 1000);
}

export function site(id: string, pos: LonLat = HOME, kind: ScenarioSite['kind'] = 'city'): ScenarioSite {
  return { id, kind, pos };
}

export function defence(
  id: string,
  kind: DefenceKind,
  pos: LonLat = HOME,
  mode: ScenarioDefence['mode'] = 'auto',
): ScenarioDefence {
  return { id, kind, pos, mode };
}

export function launcher(
  id: string,
  kind: ThreatKind,
  pos: LonLat,
  targetId: string,
  order: Partial<StrikeOrder> = {},
): ScenarioLauncher {
  return {
    id,
    kind,
    pos,
    orders: [{ id: `${id}-o`, targetId, count: 1, startTime: 0, interval: 1, ...order }],
  };
}

export function scenario(parts: Partial<Scenario> = {}): Scenario {
  return { version: 1, name: 'test', seed: 7, sites: [], defences: [], launchers: [], ...parts };
}

/** The catalogue with every non-zero hit chance replaced. */
export function withHitChance(chance: number): Catalog {
  const change = (spec: DefenceSpec): DefenceSpec => {
    const w = spec.weapon;
    if (!w) return spec;
    const to = (x: number): number => (x > 0 ? chance : 0);
    const h = w.hitChance;
    const hitChance = { ballistic: to(h.ballistic), cruise: to(h.cruise), drone: to(h.drone), rocket: to(h.rocket) };
    return { ...spec, weapon: { ...w, hitChance } };
  };
  const d = CATALOG.defences;
  return {
    ...CATALOG,
    defences: {
      radar: d.radar,
      longRange: change(d.longRange),
      highAltitude: change(d.highAltitude),
      mediumRange: change(d.mediumRange),
      shortRange: change(d.shortRange),
      gun: change(d.gun),
    },
  };
}

export interface Run {
  sim: Simulation;
  events: SimEvent[];
}

/** Advances in one-second calls until finished, or for `maxSeconds`. */
export function runToEnd(sim: Simulation, maxSeconds = 20_000, chunk = 1): SimEvent[] {
  const events: SimEvent[] = [];
  while (!sim.finished && sim.time < maxSeconds) events.push(...sim.advance(chunk));
  return events;
}

export function run(s: Scenario, catalog?: Catalog, terrain: HeightField = flatTerrain()): Run {
  const sim = createSimulation(s, terrain, catalog);
  return { sim, events: runToEnd(sim) };
}

export function ofType<T extends SimEventType>(events: readonly SimEvent[], type: T): Extract<SimEvent, { type: T }>[] {
  return events.filter((e): e is Extract<SimEvent, { type: T }> => e.type === type);
}
