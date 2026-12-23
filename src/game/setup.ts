import { toVec } from './geo';
import { findTarget, orderProblem, waypointsFor } from './orders';
import { mulberry32 } from './rng';
import { STEPS_PER_SECOND } from './rules';
import { makeFan, sectorOf } from './sector';
import type { Fan } from './sector';
import { onSurface } from './terrain';
import type { HeightField } from './terrain';
import type { Catalog, FanNumber, Scenario, StrikeOrder, ThreatKind, ThreatTally } from './types';
import type { Defence, Launcher, OrderRun, Site, Tally, World } from './world';

function makeSites(scenario: Scenario, terrain: HeightField, catalog: Catalog): Site[] {
  return scenario.sites.map((s) => {
    const hp = catalog.sites[s.kind].hp;
    const site: Site = { id: s.id, kind: s.kind, pos: onSurface(terrain, s.pos), hp, maxHp: hp, alive: true };
    if (s.name !== undefined) site.name = s.name;
    return site;
  });
}

function makeDefences(scenario: Scenario, world: Pick<World, 'catalog' | 'terrain'>, clock: () => number): Defence[] {
  return scenario.defences.map((d) => {
    const spec = world.catalog.defences[d.kind];
    const pos = onSurface(world.terrain, d.pos);
    const fanAt = (fan: FanNumber): Fan | null => makeFan(pos, sectorOf(spec, d, fan));
    const first = fanAt(1);
    const second = fanAt(2);
    return {
      id: d.id,
      kind: d.kind,
      pos,
      hp: spec.hp,
      alive: true,
      mode: d.mode,
      ammo: spec.weapon?.ammo ?? 0,
      busyChannels: 0,
      readyStep: 0,
      get reload(): number {
        return Math.max(0, this.readyStep - clock()) / STEPS_PER_SECOND;
      },
      fan: first ? (d.fan ?? 1) : null,
      get switching(): number {
        return Math.max(0, this.fanReadyStep - clock()) / STEPS_PER_SECOND;
      },
      switchS: spec.fanSwitchS,
      spec,
      mast: toVec(pos.lon, pos.lat, pos.h + spec.mastM),
      fans: first && second ? [first, second] : null,
      fanReadyStep: 0,
      lastSwitch: null,
    };
  });
}

/** A number that is finite and at least 0. */
function positive(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

function makeOrder(scenario: Scenario, catalog: Catalog, launcher: Launcher, order: StrikeOrder): OrderRun {
  const spec = catalog.launchers[launcher.kind];
  const target = findTarget(scenario, order.targetId);
  const skip = orderProblem(spec, launcher.pos, order, target);
  const count = Math.min(Math.floor(positive(order.count)), spec.maxPerOrder);
  if (!skip) launcher.remaining += count;
  return {
    launcher,
    spec,
    id: order.id,
    targetId: order.targetId,
    target,
    skip,
    count,
    startTime: positive(order.startTime),
    interval: positive(order.interval),
    waypoints: waypointsFor(spec, order).map((p) => ({ lon: p.lon, lat: p.lat })),
    launched: 0,
    done: !skip && count === 0,
  };
}

function emptyTally(): Tally {
  const none = (): ThreatTally => ({ launched: 0, destroyed: 0, impacted: 0, crashed: 0 });
  const threats: Record<ThreatKind, ThreatTally> = { ballistic: none(), cruise: none(), drone: none(), rocket: none() };
  return { threats, interceptors: { fired: 0, hits: 0, misses: 0 }, gun: { bursts: 0, hits: 0 } };
}

export function createWorld(scenario: Scenario, terrain: HeightField, catalog: Catalog): World {
  const launchers: Launcher[] = [];
  const orders: OrderRun[] = [];
  for (const l of scenario.launchers) {
    const launcher: Launcher = { id: l.id, kind: l.kind, pos: onSurface(terrain, l.pos), launched: 0, remaining: 0 };
    launchers.push(launcher);
    for (const order of l.orders) orders.push(makeOrder(scenario, catalog, launcher, order));
  }
  const world: World = {
    catalog,
    terrain,
    rng: mulberry32(scenario.seed),
    step: 0,
    nextId: 1,
    finished: false,
    sites: makeSites(scenario, terrain, catalog),
    defences: makeDefences(scenario, { catalog, terrain }, () => world.step),
    launchers,
    orders,
    threats: [],
    interceptors: [],
    debris: [],
    tally: emptyTally(),
    events: [],
  };
  return world;
}
