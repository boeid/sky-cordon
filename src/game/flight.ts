import { EARTH_RADIUS_M, arcUnit, clamp, fromVec, greatArc, groundDistance } from './geo';
import type { GreatArc } from './geo';
import { CRASH_MARGIN_M, LOOKAHEAD_S, TERMINAL_DESCENT_M } from './rules';
import { surfaceAt } from './terrain';
import type { HeightField } from './terrain';
import type { ArcProfile, LauncherSpec, LonLat, LowProfile, Vec3 } from './types';

export interface ArcFlight {
  readonly type: 'arc';
  readonly path: GreatArc;
  readonly h0: number;
  readonly h1: number;
  readonly apex: number;
  readonly duration: number;
}

interface Leg {
  readonly path: GreatArc;
  readonly start: number;
  readonly length: number;
}

export interface Route {
  readonly legs: readonly Leg[];
  readonly length: number;
}

export interface LowFlight {
  readonly type: 'low';
  readonly route: Route;
  readonly speed: number;
  readonly profile: LowProfile;
  readonly duration: number;
  readonly targetGround: number;
  /** Age at which the straight final descent begins. */
  readonly descentAge: number;
  /** Terrain under the route at whole seconds of flight, from second `firstSecond` on. */
  heights: number[];
  firstSecond: number;
  h: number;
  /** Height at which the final descent began, once it has. */
  descentH: number | null;
}

export type Flight = ArcFlight | LowFlight;

/** Where a threat is at some age. `unit` points from the Earth's centre. */
export interface FlightPoint {
  unit: Vec3;
  h: number;
  crashed: boolean;
}

export function apexHeight(profile: ArcProfile, distanceM: number): number {
  return Math.min(profile.apexRatio * distanceM, profile.maxApexKm * 1000);
}

export function arcDuration(profile: ArcProfile, distanceM: number, speed: number): number {
  return (distanceM + 2 * apexHeight(profile, distanceM)) / speed;
}

/** Length of launch -> waypoints -> target, measured along the ground. */
export function routeLength(points: readonly LonLat[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += groundDistance(points[i - 1] as LonLat, points[i] as LonLat);
  }
  return total;
}

export function makeRoute(points: readonly LonLat[]): Route {
  const legs: Leg[] = [];
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const path = greatArc(points[i - 1] as LonLat, points[i] as LonLat);
    const len = path.angle * EARTH_RADIUS_M;
    if (len > 0) {
      legs.push({ path, start, length: len });
      start += len;
    }
  }
  if (legs.length === 0) {
    const only = points[0] ?? { lon: 0, lat: 0 };
    legs.push({ path: greatArc(only, only), start: 0, length: 0 });
  }
  return { legs, length: start };
}

export function routeUnit(route: Route, distanceM: number): Vec3 {
  let leg = route.legs[0] as Leg;
  for (const next of route.legs) {
    if (next.start > distanceM) break;
    leg = next;
  }
  const t = leg.length > 0 ? clamp((distanceM - leg.start) / leg.length, 0, 1) : 0;
  return arcUnit(leg.path, t);
}

function surfaceUnder(terrain: HeightField, unit: Vec3): number {
  const p = fromVec(unit);
  return surfaceAt(terrain, p.lon, p.lat);
}

function surfaceAfter(f: LowFlight, age: number, terrain: HeightField): number {
  return surfaceUnder(terrain, routeUnit(f.route, Math.min(age * f.speed, f.route.length)));
}

/**
 * Highest terrain over the next `LOOKAHEAD_S` seconds of route, sampled every second, plus
 * the clearance. It is worked out once per whole second of flight and covers
 * that second too, so it is the same however the second is cut into steps.
 */
function wantedHeight(f: LowFlight, second: number, terrain: HeightField): number {
  while (f.firstSecond < second) {
    f.heights.shift();
    f.firstSecond++;
  }
  let top = 0;
  for (let i = 0; i <= LOOKAHEAD_S + 1; i++) {
    const h = (f.heights[i] ??= surfaceAfter(f, second + i, terrain));
    if (h > top) top = h;
  }
  return top + f.profile.clearanceM;
}

/** The same for steps of several seconds, which only previews of very long flights use. */
function wantedHeightOver(f: LowFlight, from: number, to: number, terrain: HeightField): number {
  let top = 0;
  const count = LOOKAHEAD_S + 2;
  for (let i = 0; i < count; i++) {
    const age = from + ((to + LOOKAHEAD_S - from) * i) / (count - 1);
    top = Math.max(top, surfaceAfter(f, age, terrain));
  }
  return top + f.profile.clearanceM;
}

export function makeArcFlight(
  profile: ArcProfile,
  speed: number,
  from: LonLat,
  aim: LonLat,
  terrain: HeightField,
): ArcFlight {
  const path = greatArc(from, aim);
  const d = path.angle * EARTH_RADIUS_M;
  return {
    type: 'arc',
    path,
    h0: surfaceAt(terrain, from.lon, from.lat),
    h1: surfaceAt(terrain, aim.lon, aim.lat),
    apex: apexHeight(profile, d),
    duration: arcDuration(profile, d, speed),
  };
}

/** A low flight starts already at its wanted height above the launch point. */
export function makeLowFlight(
  profile: LowProfile,
  speed: number,
  from: LonLat,
  waypoints: readonly LonLat[],
  to: LonLat,
  terrain: HeightField,
): LowFlight {
  const route = makeRoute([from, ...waypoints, to]);
  const flight: LowFlight = {
    type: 'low',
    route,
    speed,
    profile,
    duration: route.length / speed,
    targetGround: surfaceAt(terrain, to.lon, to.lat),
    descentAge: Math.max(0, route.length - TERMINAL_DESCENT_M) / speed,
    heights: [],
    firstSecond: 0,
    h: 0,
    descentH: null,
  };
  flight.h = wantedHeight(flight, 0, terrain);
  return flight;
}

export function makeFlight(
  spec: LauncherSpec,
  from: LonLat,
  waypoints: readonly LonLat[],
  aim: LonLat,
  terrain: HeightField,
): Flight {
  return spec.flight.type === 'arc'
    ? makeArcFlight(spec.flight, spec.speed, from, aim, terrain)
    : makeLowFlight(spec.flight, spec.speed, from, waypoints, aim, terrain);
}

export function arcFlightPoint(f: ArcFlight, age: number): FlightPoint {
  const tau = f.duration > 0 ? clamp(age / f.duration, 0, 1) : 1;
  const s = tau >= 1 ? 1 : tau + (0.25 * Math.sin(2 * Math.PI * tau)) / (2 * Math.PI);
  return {
    unit: arcUnit(f.path, s),
    h: f.h0 + (f.h1 - f.h0) * s + f.apex * 4 * s * (1 - s),
    crashed: false,
  };
}

/** Moves a low flight on to `age`; `dt` is the time since the last call. */
function stepLowFlight(f: LowFlight, age: number, dt: number, terrain: HeightField): FlightPoint {
  if (age >= f.duration) {
    f.h = f.targetGround;
    return { unit: routeUnit(f.route, f.route.length), h: f.h, crashed: false };
  }
  const before = age - dt;
  const cruising = Math.min(age, f.descentAge) - before;
  if (cruising > 0) {
    const limit = f.profile.climbRate * cruising;
    // The middle of the step tells which second it belongs to, whatever the rounding of `age`.
    const wanted =
      dt > 1 ? wantedHeightOver(f, before, age, terrain) : wantedHeight(f, Math.floor(before + dt / 2), terrain);
    f.h += clamp(wanted - f.h, -limit, limit);
  }
  if (age >= f.descentAge) {
    f.descentH ??= f.h;
    const left = (f.duration - age) / (f.duration - f.descentAge);
    f.h = f.targetGround + (f.descentH - f.targetGround) * left;
  }
  const unit = routeUnit(f.route, f.speed * age);
  const ground = surfaceUnder(terrain, unit);
  if (f.descentH === null) return { unit, h: f.h, crashed: f.h < ground + CRASH_MARGIN_M };
  // The final descent ends on the ground, so there only ground standing above the target is in the way. It
  // is passed over, as low as can be: a bump just before the target must not stop the threat.
  if (ground > f.targetGround + CRASH_MARGIN_M) f.h = Math.max(f.h, ground + CRASH_MARGIN_M);
  return { unit, h: f.h, crashed: false };
}

/** Position `age` seconds after launch. Low flights must be stepped in order. */
export function stepFlight(f: Flight, age: number, dt: number, terrain: HeightField): FlightPoint {
  return f.type === 'arc' ? arcFlightPoint(f, age) : stepLowFlight(f, age, dt, terrain);
}

/** Where a new flight will be after `dt`, without moving it. */
export function peekFlight(f: Flight, dt: number, terrain: HeightField): FlightPoint {
  return stepFlight(f.type === 'low' ? { ...f, heights: [...f.heights] } : f, dt, dt, terrain);
}
