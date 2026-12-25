/** Fixed numbers of the game rules that are not per-kind catalogue values. */

export const STEPS_PER_SECOND = 20;
export const DT = 1 / STEPS_PER_SECOND;

/** Seeing: each threat is re-checked this often (0.5 s). */
export const SENSE_EVERY_STEPS = 10;
/** A seen threat unseen this long is lost (3 s). */
export const TRACK_LOST_STEPS = 60;
/** Batteries and guns look for targets this often (0.25 s). */
export const FIRE_EVERY_STEPS = 5;
/** Batteries whose chances to hit differ by no more than this count as equally good: the nearer one takes the threat. */
export const SAME_CHANCE = 0.15;

/** Rounds of different strikes of one launcher leave at least this far apart. */
export const STRIKE_GAP_S = 1;

export const SENSOR_MAST_M = 20;
/** Changing from one radar fan to the other takes this long, unless the player edits it. */
export const FAN_SWITCH_S = 10;
export const LOS_SAMPLE_SPACING_M = 400;
export const LOS_MIN_SAMPLES = 8;
export const LOS_MAX_SAMPLES = 192;
/** Nothing on the ground is higher than this, so higher points skip the terrain lookup. */
export const MAX_TERRAIN_M = 10_000;

export const LOOKAHEAD_S = 30;
export const TERMINAL_DESCENT_M = 1500;
export const CRASH_MARGIN_M = 5;
/** Rounding allowance on the edges of a launcher's reach. */
export const REACH_TOLERANCE_M = 0.01;

export const INTERCEPTOR_START_FRACTION = 0.25;
export const INTERCEPTOR_RAMP_S = 3;
export const MIN_CLOSING_SPEED = 100;
/** Within 60 degrees of the line of sight an interceptor's real closing speed is used. */
export const HEADING_ON_COS = 0.5;
export const LIFTOFF_S = 1.5;
export const HIT_RADIUS_M = 60;
export const MAX_PATH_FACTOR = 1.3;

export const DEBRIS_COUNT = 8;
export const DEBRIS_INHERIT = 0.6;
export const DEBRIS_SPREAD_SPEED = 150;
export const DEBRIS_LIFE_S = 180;
export const GRAVITY = 9.81;
export const DEBRIS_DRAG = 0.0015;
