/** Angle helpers. The geo and simulation code works in radians; degrees only appear at the UI / URL boundary. */

export const RADIANS_PER_DEGREE = Math.PI / 180;
export const DEGREES_PER_RADIAN = 180 / Math.PI;
export const TWO_PI = 2 * Math.PI;

export function toRadians(degrees: number): number {
  return degrees * RADIANS_PER_DEGREE;
}

export function toDegrees(radians: number): number {
  return radians * DEGREES_PER_RADIAN;
}

/** Wraps an angle to [0, 2*pi). */
export function wrapTwoPi(radians: number): number {
  const wrapped = radians % TWO_PI;
  if (wrapped < 0) {
    // A tiny negative remainder can round up to exactly 2*pi.
    const shifted = wrapped + TWO_PI;
    return shifted >= TWO_PI ? 0 : shifted;
  }
  return wrapped + 0; // turns -0 into 0
}

/** Wraps an angle to [-pi, pi). Angles already in range are returned unchanged (no rounding). */
export function wrapPi(radians: number): number {
  if (radians >= -Math.PI && radians < Math.PI) {
    return radians;
  }
  return wrapTwoPi(radians + Math.PI) - Math.PI;
}
