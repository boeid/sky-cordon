/**
 * WGS84 reference ellipsoid and related Earth constants.
 * Units: metres, seconds, radians.
 */

/** Semi-major (equatorial) axis, m. */
export const WGS84_A = 6378137.0;

/** Inverse flattening 1/f (defining constant). */
export const WGS84_INVERSE_FLATTENING = 298.257223563;

/** Flattening f. */
export const WGS84_F = 1 / WGS84_INVERSE_FLATTENING;

/** Semi-minor (polar) axis b = a (1 - f), m. About 6 356 752.3142 m. */
export const WGS84_B = WGS84_A * (1 - WGS84_F);

/** First eccentricity squared, e^2 = f (2 - f). */
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);

/** Second eccentricity squared, e'^2 = e^2 / (1 - e^2). */
export const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2);

/** Geocentric gravitational constant GM (including the atmosphere), m^3/s^2. */
export const WGS84_GM = 3.986004418e14;

/** Earth rotation rate, rad/s. */
export const WGS84_OMEGA = 7.292115e-5;

/** Mean Earth radius R1 = (2a + b) / 3, m. Used for great-circle (spherical) formulas. */
export const EARTH_MEAN_RADIUS = (2 * WGS84_A + WGS84_B) / 3;

/** Standard gravity g0, m/s^2. */
export const STANDARD_GRAVITY = 9.80665;
