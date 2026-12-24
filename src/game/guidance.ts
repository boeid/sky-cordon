/** Pure interceptor maths: steering and the closest-approach hit test. */
import { add, clamp, cross, dot, length, normalize, perpendicular, scale, sub } from './geo';
import {
  HEADING_ON_COS,
  INTERCEPTOR_RAMP_S,
  INTERCEPTOR_START_FRACTION,
  LIFTOFF_S,
  MIN_CLOSING_SPEED,
} from './rules';
import type { Vec3 } from './types';

export function interceptorSpeed(vmax: number, age: number): number {
  return vmax * Math.min(1, INTERCEPTOR_START_FRACTION + age / INTERCEPTOR_RAMP_S);
}

/** Largest heading change in radians for one step. Halved during lift-off. */
export function turnLimit(turnDegS: number, age: number, dt: number): number {
  const rate = age <= LIFTOFF_S + 1e-9 ? turnDegS / 2 : turnDegS;
  return ((rate * Math.PI) / 180) * dt;
}

/** Rotates the unit vector `from` towards the unit vector `to` by at most `max` radians. */
export function turnToward(from: Vec3, to: Vec3, max: number): Vec3 {
  const c = clamp(dot(from, to), -1, 1);
  if (Math.atan2(length(cross(from, to)), c) <= max) return to;
  const side = sub(to, scale(from, c));
  const unit = length(side) > 1e-9 ? normalize(side) : perpendicular(from);
  return add(scale(from, Math.cos(max)), scale(unit, Math.sin(max)));
}

/**
 * Rate at which the two close. While the interceptor still points well away from
 * the threat (lift-off, turning back after a pass) its own speed is counted as if
 * it already headed there; the real rate would then be near zero or negative,
 * which puts the aim point far down the threat's track and sends it chasing away.
 */
export function closingSpeed(los: Vec3, direction: Vec3, speed: number, targetVelocity: Vec3): number {
  const along = dot(direction, los);
  return speed * (along > HEADING_ON_COS ? along : 1) - dot(targetVelocity, los);
}

/**
 * The time to go that the player is told. Full speed, and as if already heading
 * there, so that the number is steady from the launch on.
 */
export function timeToTarget(from: Vec3, fullSpeed: number, targetPos: Vec3, targetVelocity: Vec3): number {
  const offset = sub(targetPos, from);
  const closing = fullSpeed - dot(targetVelocity, normalize(offset));
  return length(offset) / Math.max(MIN_CLOSING_SPEED, closing);
}

/** Unit direction to where the threat will be after the estimated time to go. */
export function leadDirection(
  from: Vec3,
  direction: Vec3,
  speed: number,
  targetPos: Vec3,
  targetVelocity: Vec3,
): Vec3 {
  const offset = sub(targetPos, from);
  const range = length(offset);
  const closing = closingSpeed(normalize(offset), direction, speed, targetVelocity);
  const timeToGo = range / Math.max(MIN_CLOSING_SPEED, closing);
  return normalize(sub(add(targetPos, scale(targetVelocity, timeToGo)), from));
}

export interface Approach {
  distance: number;
  /** Fraction of the step at which it happens. */
  u: number;
}

/** Closest approach of two points that each move in a straight line during a step. */
export function closestApproach(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3): Approach {
  const start = sub(a0, b0);
  const change = sub(sub(a1, b1), start);
  const len2 = dot(change, change);
  const u = len2 > 0 ? clamp(-dot(start, change) / len2, 0, 1) : 0;
  return { distance: length(add(start, scale(change, u))), u };
}
