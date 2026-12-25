/**
 * Saving a moment of a run and going back to it.
 *
 * A saved state holds everything a step can change. What never changes is shared
 * with the run, not copied: terrain, catalogue, specs, targets, routes, and the
 * vectors and positions, which are always replaced and never written into.
 * The battery, launcher and sensor objects also stay the same for the whole life of a run
 * (restoring writes their numbers back into them), so references to them stay
 * good as they are.
 */
import type { Flight } from './flight';
import type { SiteState } from './types';
import type { Defence, Fragment, Interceptor, Launcher, OrderRun, Stand, Tally, Threat, World } from './world';

/** Everything in the air. */
interface Flying {
  threats: Threat[];
  interceptors: Interceptor[];
  debris: Fragment[];
}

export interface SavedState extends Flying {
  step: number;
  /** Time asked for that does not yet make a whole step. */
  pending: number;
  nextId: number;
  rng: number;
  finished: boolean;
  sites: Pick<SiteState, 'hp' | 'alive'>[];
  defences: Pick<
    Defence,
    'hp' | 'alive' | 'mode' | 'ammo' | 'busyChannels' | 'readyStep' | 'fan' | 'fanReadyStep' | 'lastSwitch'
  >[];
  /** Of each defence, its launchers. */
  stands: Pick<Stand, 'ammo' | 'readyStep'>[][];
  launchers: Pick<Launcher, 'launched' | 'remaining' | 'lastStep' | 'lastStrike'>[];
  orders: Pick<OrderRun, 'launched' | 'due' | 'done'>[];
  tally: Tally;
}

/** A low flight carries its height and a cache of the terrain ahead. */
function copyFlight(flight: Flight): Flight {
  return flight.type === 'low' ? { ...flight, heights: flight.heights.slice() } : flight;
}

/**
 * Copies of everything in the air, with each interceptor pointing at the copy of
 * its target. A target destroyed in the last step is no longer among the threats
 * but its interceptors still hold it, so it is copied along with them.
 */
function copyFlying(from: Flying): Flying {
  const copies = new Map<Threat, Threat>();
  const copyThreat = (threat: Threat): Threat => {
    let copy = copies.get(threat);
    if (!copy) {
      copy = { ...threat, flight: copyFlight(threat.flight) };
      copies.set(threat, copy);
    }
    return copy;
  };
  return {
    threats: from.threats.map(copyThreat),
    interceptors: from.interceptors.map((it) => ({ ...it, target: copyThreat(it.target) })),
    debris: from.debris.map((f) => ({ ...f })),
  };
}

function copyTally({ threats, interceptors, gun }: Tally): Tally {
  return {
    threats: {
      ballistic: { ...threats.ballistic },
      cruise: { ...threats.cruise },
      drone: { ...threats.drone },
      rocket: { ...threats.rocket },
    },
    interceptors: { ...interceptors },
    gun: { ...gun },
  };
}

export function saveState(world: World, pending: number): SavedState {
  return {
    step: world.step,
    pending,
    nextId: world.nextId,
    rng: world.rng.getState(),
    finished: world.finished,
    sites: world.sites.map((s) => ({ hp: s.hp, alive: s.alive })),
    defences: world.defences.map((d) => ({
      hp: d.hp,
      alive: d.alive,
      mode: d.mode,
      ammo: d.ammo,
      busyChannels: d.busyChannels,
      readyStep: d.readyStep,
      fan: d.fan,
      fanReadyStep: d.fanReadyStep,
      lastSwitch: d.lastSwitch,
    })),
    stands: world.defences.map((d) => d.stands.map((s) => ({ ammo: s.ammo, readyStep: s.readyStep }))),
    launchers: world.launchers.map((l) => ({
      launched: l.launched,
      remaining: l.remaining,
      lastStep: l.lastStep,
      lastStrike: l.lastStrike,
    })),
    orders: world.orders.flat().map((o) => ({ launched: o.launched, due: o.due, done: o.done })),
    tally: copyTally(world.tally),
    ...copyFlying(world),
  };
}

/** Puts a new list's items into an existing array, which hosts hold on to. */
function refill<T>(array: T[], items: readonly T[]): void {
  array.length = 0;
  for (const item of items) array.push(item);
}

/** Writes each saved record into the object at the same place in the list. */
function writeBack<T extends object>(objects: readonly T[], saved: readonly Partial<T>[]): void {
  for (let i = 0; i < objects.length; i++) Object.assign(objects[i] as T, saved[i]);
}

/** Leaves `saved` untouched, so it can be restored again. Returns the owed fraction of a step. */
export function restoreState(world: World, saved: SavedState): number {
  world.step = saved.step;
  world.nextId = saved.nextId;
  world.rng.setState(saved.rng);
  world.finished = saved.finished;
  writeBack(world.sites, saved.sites);
  writeBack(world.defences, saved.defences);
  world.defences.forEach((d, i) => writeBack(d.stands, saved.stands[i] ?? []));
  writeBack(world.launchers, saved.launchers);
  writeBack(world.orders.flat(), saved.orders);
  Object.assign(world.tally, copyTally(saved.tally));
  const flying = copyFlying(saved);
  refill(world.threats, flying.threats);
  refill(world.interceptors, flying.interceptors);
  refill(world.debris, flying.debris);
  world.events = [];
  return saved.pending;
}
