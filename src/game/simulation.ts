/** The clock: fixed steps, and the public face of a run. */
import { catalogFor } from './catalog';
import { moveDebris } from './debris';
import { resolveThreats } from './damage';
import { firingState } from './firing';
import { moveInterceptors } from './interceptors';
import { makeReport } from './report';
import { STEPS_PER_SECOND } from './rules';
import { senseThreats, switchFan } from './seeing';
import { createWorld } from './setup';
import { restoreState, saveState } from './snapshot';
import type { SavedState } from './snapshot';
import type { StandPlaces } from './stands';
import type { HeightField } from './terrain';
import { launchDue, moveThreats, nextLaunchTime, nextOrderStep } from './threats';
import type { Catalog, Scenario, SimEvent, SimSnapshot, Simulation } from './types';
import { heightAbove, operateDefences } from './weapons';
import { compact, emit, now } from './world';
import type { World } from './world';

function checkFinished(world: World): void {
  if (world.finished || world.threats.length > 0 || world.interceptors.length > 0) return;
  if (world.orders.some((strikes) => strikes.some((o) => !o.done))) return;
  world.finished = true;
  emit(world, { type: 'finished', time: now(world) });
}

function stepWorld(world: World): void {
  if (world.step === 0) launchDue(world); // what is due at time 0
  world.step++;
  moveDebris(world);
  moveThreats(world);
  senseThreats(world);
  moveInterceptors(world);
  compact(world.interceptors);
  resolveThreats(world);
  compact(world.threats);
  operateDefences(world);
  compact(world.threats); // guns destroy at once
  compact(world.debris);
  launchDue(world); // so that advancing up to a launch time does launch
  checkFinished(world);
}

/** Steps that can be passed over because nothing at all happens in them. */
function idleSteps(world: World, limit: number): number {
  if (world.threats.length > 0 || world.interceptors.length > 0 || world.debris.length > 0) return 0;
  if (world.finished) return limit;
  const next = nextOrderStep(world);
  // Stop one step short: the step that reaches the launch time does the launching.
  return next === Infinity ? 0 : Math.max(0, Math.min(limit, next - 1 - world.step));
}

/** Batteries that `stands` leaves out get their launchers placed by the terrain. */
export function createSimulation(scenario: Scenario, terrain: HeightField, catalog?: Catalog, stands?: StandPlaces): Simulation {
  const world = createWorld(scenario, terrain, catalogFor(scenario, catalog), stands);
  /** Time asked for that does not yet make a whole step. */
  let pending = 0;
  /** The snapshots this simulation made: another one's would not fit its units and orders. */
  const own = new WeakSet<object>();

  return {
    get time() {
      return now(world);
    },
    get finished() {
      return world.finished;
    },
    threats: world.threats,
    interceptors: world.interceptors,
    debris: world.debris,
    sites: world.sites,
    defences: world.defences,
    launchers: world.launchers,

    advance(seconds: number): SimEvent[] {
      if (!(seconds > 0) || !Number.isFinite(seconds)) return [];
      pending += seconds;
      let steps = Math.floor(pending * STEPS_PER_SECOND + 1e-6);
      pending -= steps / STEPS_PER_SECOND;
      world.events = [];
      while (steps > 0) {
        const skip = idleSteps(world, steps);
        if (skip > 0) {
          world.step += skip;
          steps -= skip;
        } else {
          stepWorld(world);
          steps--;
        }
      }
      return world.events;
    },

    nextScheduledLaunch: () => nextLaunchTime(world),

    setDefenceMode(id, mode) {
      for (const d of world.defences) if (d.id === id) d.mode = mode;
    },

    switchFan(id, fan) {
      for (const d of world.defences) if (d.id === id) switchFan(world, d, fan);
    },

    setPriority(threatId, on) {
      const threat = world.threats.find((t) => t.id === threatId);
      if (threat) threat.priority = on;
    },

    firingState(defenceId, keepThreatId) {
      const unit = world.defences.find((d) => d.id === defenceId);
      return unit ? firingState(world, unit, keepThreatId) : null;
    },

    threatHeight(threatId) {
      const threat = world.threats.find((t) => t.id === threatId);
      return threat ? heightAbove(world, threat) : null;
    },

    report: () => makeReport(world),

    snapshot(): SimSnapshot {
      const saved = saveState(world, pending);
      own.add(saved);
      return saved as unknown as SimSnapshot;
    },

    restore(snapshot: SimSnapshot): void {
      if (!own.has(snapshot)) throw new Error('This snapshot was not made by this simulation');
      pending = restoreState(world, snapshot as unknown as SavedState);
    },
  };
}
