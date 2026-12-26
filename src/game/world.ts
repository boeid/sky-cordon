/** Internal mutable state shared by the parts of the simulation. */
import type { Flight } from './flight';
import type { Target } from './orders';
import { STEPS_PER_SECOND } from './rules';
import type { Fan } from './sector';
import type { SeededRng } from './rng';
import type { HeightField } from './terrain';
import type {
  Catalog,
  DebrisState,
  DefenceSpec,
  DefenceState,
  FanNumber,
  InterceptorState,
  LauncherSpec,
  LauncherState,
  LonLat,
  MissileSpec,
  Report,
  SimEvent,
  SiteState,
  SkipReason,
  StandState,
  ThreatState,
  Vec3,
} from './types';

export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export type Site = Mutable<SiteState>;

/** Which fan is on, and the step from which it is. */
export interface FanChoice {
  readonly fan: FanNumber;
  readonly readyStep: number;
}

/** A battery's launcher. */
export interface Stand extends Mutable<StandState> {
  /** 1 for the first. */
  readonly number: number;
  /** Where its missiles start. */
  readonly vec: Vec3;
  readyStep: number;
}

export interface Defence extends Mutable<DefenceState> {
  readonly stands: readonly Stand[];
  readonly spec: DefenceSpec;
  readonly mast: Vec3;
  /** Where the sensor looks with fan 1 and with fan 2; null when it sees all round. Fixed for the whole run. */
  readonly fans: readonly [Fan, Fan] | null;
  /** The step from which the chosen fan is on. */
  fanReadyStep: number;
  /** The step of the last order to switch, and what a change of mind at that same step goes back to. */
  lastSwitch: { readonly step: number; readonly before: FanChoice } | null;
  /** For a battery it follows from its launchers', see `spendFrom`. */
  readyStep: number;
}

export interface Launcher extends Mutable<LauncherState> {
  /** The step and the strike of its last launch: another strike waits a moment after it. */
  lastStep: number;
  lastStrike: string | null;
}

export interface OrderRun {
  readonly launcher: Launcher;
  readonly spec: LauncherSpec;
  readonly id: string;
  readonly targetId: string;
  readonly target: Target | null;
  readonly skip: SkipReason | null;
  readonly count: number;
  readonly startTime: number;
  readonly interval: number;
  readonly waypoints: readonly LonLat[];
  launched: number;
  /** The step from which the next round is due: the interval after the last one, however late that one left. */
  due: number;
  done: boolean;
}

export interface Threat extends Mutable<ThreatState> {
  readonly spec: LauncherSpec;
  readonly target: Target;
  readonly flight: Flight;
  readonly launchStep: number;
  age: number;
  vec: Vec3;
  /** Position at the start of the current step. */
  prevVec: Vec3;
  velocity: Vec3;
  crashed: boolean;
  alive: boolean;
  everSeen: boolean;
  lastSeenStep: number;
  /** The sensor that saw it last, tried first next time. */
  lastSensor: Defence | null;
}

export interface Interceptor extends Mutable<InterceptorState> {
  readonly battery: Defence;
  readonly weapon: MissileSpec;
  readonly target: Threat;
  vec: Vec3;
  direction: Vec3;
  age: number;
  flown: number;
  alive: boolean;
}

export interface Fragment extends Mutable<DebrisState> {
  vec: Vec3;
  velocity: Vec3;
  age: number;
  alive: boolean;
}

export type Tally = Pick<Report, 'threats' | 'interceptors' | 'gun'>;

export interface World {
  readonly catalog: Catalog;
  readonly terrain: HeightField;
  readonly rng: SeededRng;
  /** Whole steps simulated so far. */
  step: number;
  nextId: number;
  finished: boolean;
  readonly sites: Site[];
  readonly defences: Defence[];
  readonly launchers: Launcher[];
  /** The strikes of each launcher. */
  readonly orders: readonly (readonly OrderRun[])[];
  readonly threats: Threat[];
  readonly interceptors: Interceptor[];
  readonly debris: Fragment[];
  readonly tally: Tally;
  events: SimEvent[];
}

export function now(world: World): number {
  return world.step / STEPS_PER_SECOND;
}

/** The first step at which something due at `time` seconds happens. */
export function stepFor(time: number): number {
  return Math.ceil(time * STEPS_PER_SECOND - 1e-6);
}

export function emit(world: World, event: SimEvent): void {
  world.events.push(event);
}

/** Removes dead objects in place, keeping order and array identity. */
export function compact<T extends { alive: boolean }>(items: T[]): void {
  let kept = 0;
  for (const item of items) {
    if (item.alive) items[kept++] = item;
  }
  items.length = kept;
}
