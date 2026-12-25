import { normalize, scale, sub, toVec } from './geo';
import { findTarget, orderProblem, waypointsFor } from './orders';
import { mulberry32 } from './rng';
import { STEPS_PER_SECOND } from './rules';
import { makeFan, sectorOf } from './sector';
import type { Fan } from './sector';
import { standPlacesOn } from './stands';
import type { StandPlaces } from './stands';
import { onSurface } from './terrain';
import type { HeightField } from './terrain';
import type { Catalog, FanNumber, GeoPos, LonLat, MissileSpec, Scenario, StrikeOrder, ThreatKind, ThreatTally, Vec3 } from './types';
import { stepFor } from './world';
import type { Defence, Launcher, OrderRun, Site, Stand, Tally, World } from './world';

function makeSites(scenario: Scenario, terrain: HeightField, catalog: Catalog): Site[] {
  return scenario.sites.map((s) => {
    const hp = catalog.sites[s.kind].hp;
    const site: Site = { id: s.id, kind: s.kind, pos: onSurface(terrain, s.pos), hp, maxHp: hp, alive: true };
    if (s.name !== undefined) site.name = s.name;
    return site;
  });
}

/** Seconds from now until a step. */
const secondsTo = (step: number, clock: () => number): number => Math.max(0, step - clock()) / STEPS_PER_SECOND;

/** The launchers of a battery at `pos`, whose radar is at `mast`. */
function makeStands(
  weapon: MissileSpec,
  places: readonly LonLat[],
  pos: GeoPos,
  mast: Vec3,
  mastM: number,
  terrain: HeightField,
  clock: () => number,
): Stand[] {
  return places.map((place, i) => {
    const own = place.lon === pos.lon && place.lat === pos.lat;
    const at = own ? pos : onSurface(terrain, place);
    return {
      number: i + 1,
      pos: at,
      // At the battery itself: under its mast, to the last bit as when batteries had no launchers of their own.
      vec: own ? sub(mast, scale(normalize(mast), mastM)) : toVec(at.lon, at.lat, at.h),
      ammo: weapon.ammo,
      readyStep: 0,
      get reload(): number {
        return secondsTo(this.readyStep, clock);
      },
    };
  });
}

function makeDefences(
  scenario: Scenario,
  world: Pick<World, 'catalog' | 'terrain'>,
  clock: () => number,
  known: StandPlaces | undefined,
): Defence[] {
  return scenario.defences.map((d) => {
    const spec = world.catalog.defences[d.kind];
    const pos = onSurface(world.terrain, d.pos);
    const fanAt = (fan: FanNumber): Fan | null => makeFan(pos, sectorOf(spec, d, fan));
    const first = fanAt(1);
    const second = fanAt(2);
    const mast = toVec(pos.lon, pos.lat, pos.h + spec.mastM);
    const weapon = spec.weapon;
    let stands: Stand[] = [];
    if (weapon?.type === 'missile') {
      const places = known?.get(d.id) ?? standPlacesOn(world.terrain, d.pos, weapon.launchers);
      stands = makeStands(weapon, places, pos, mast, spec.mastM, world.terrain, clock);
    }
    return {
      id: d.id,
      kind: d.kind,
      pos,
      hp: spec.hp,
      alive: true,
      mode: d.mode,
      stands,
      ammo: (weapon?.ammo ?? 0) * Math.max(1, stands.length),
      busyChannels: 0,
      readyStep: 0,
      get reload(): number {
        return secondsTo(this.readyStep, clock);
      },
      fan: first ? (d.fan ?? 1) : null,
      get switching(): number {
        return secondsTo(this.fanReadyStep, clock);
      },
      switchS: spec.fanSwitchS,
      spec,
      mast,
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
    due: stepFor(positive(order.startTime)),
    done: !skip && count === 0,
  };
}

function emptyTally(): Tally {
  const none = (): ThreatTally => ({ launched: 0, destroyed: 0, impacted: 0, crashed: 0 });
  const threats: Record<ThreatKind, ThreatTally> = { ballistic: none(), cruise: none(), drone: none(), rocket: none() };
  return { threats, interceptors: { fired: 0, hits: 0, misses: 0 }, gun: { bursts: 0, hits: 0 } };
}

export function createWorld(scenario: Scenario, terrain: HeightField, catalog: Catalog, stands?: StandPlaces): World {
  const launchers: Launcher[] = [];
  const orders: OrderRun[][] = [];
  for (const l of scenario.launchers) {
    const pos = onSurface(terrain, l.pos);
    const launcher: Launcher = {
      id: l.id, kind: l.kind, pos, launched: 0, remaining: 0, lastStep: -Infinity, lastStrike: null,
    };
    launchers.push(launcher);
    orders.push(l.orders.map((order) => makeOrder(scenario, catalog, launcher, order)));
  }
  const world: World = {
    catalog,
    terrain,
    rng: mulberry32(scenario.seed),
    step: 0,
    nextId: 1,
    finished: false,
    sites: makeSites(scenario, terrain, catalog),
    defences: makeDefences(scenario, { catalog, terrain }, () => world.step, stands),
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
