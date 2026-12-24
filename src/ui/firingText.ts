/** The line in a battery's panel that says what it is doing about the threats. Pure. */
import type { FiringState } from '../game';
import { secondsLeft } from './fans';
import { formatNumber } from './format';
import { THREAT_NAMES } from './labels';

/** A height for the panel of a threat: whole kilometres, one decimal near the ground. */
export function heightText(metres: number): string {
  const km = metres / 1000;
  return `${formatNumber(km, km < 9.95 ? 1 : 0)} km`;
}

/** Whole kilometres, rounded so that the number never reads as within the limit it is past. */
const over = (km: number, limit: number): number => Math.max(Math.round(km), Math.floor(limit) + 1);
const under = (km: number, limit: number): number => Math.min(Math.round(km), Math.ceil(limit) - 1);

/**
 * The reason on its own, or `short` as the second line under the count of interceptors, so
 * that the two still fit in two lines. Null where there is nothing to add: the panel says
 * "Destroyed" itself, and the line under the fan switch counts a change of fan down.
 */
function reason(state: FiringState, gun: boolean, short: boolean): string | null {
  switch (state.is) {
    case 'destroyed':
    case 'switching':
    case 'engaging':
      return null;
    case 'holding':
      return 'Holding fire.';
    case 'empty':
      return gun ? 'Out of bursts.' : 'Out of interceptors.';
    case 'noThreat':
      return short ? 'Nothing else it can hit.' : 'Nothing in the air that it can hit.';
    case 'taken':
      return short ? 'Others have the next one.' : 'Another battery has taken it.';
    case 'channels':
      return 'All channels busy.';
    case 'reloading':
      // A gun reloads between all its bursts: that is part of firing, not a pause to report.
      return gun && secondsLeft(state.seconds) <= 1 ? 'Firing.' : `Reloading: ${secondsLeft(state.seconds)} s.`;
    case 'firing':
      return gun ? 'Firing.' : 'About to fire.';
  }
  const who = short ? 'Next:' : THREAT_NAMES[state.kind];
  switch (state.is) {
    case 'high': {
      const km = over(state.heightKm, state.limitKm);
      const limit = formatNumber(state.limitKm);
      return short ? `${who} ${km} km up, limit ${limit} km.` : `${who} ${km} km up: too high, this battery reaches ${limit} km.`;
    }
    case 'low': {
      const limit = formatNumber(state.limitKm);
      // Under a limit of less than a kilometre whole kilometres say nothing.
      if (state.limitKm <= 1) return short ? 'Next one is too low.' : `${who} is too low for this battery.`;
      const km = under(state.heightKm, state.limitKm);
      return short ? `${who} ${km} km up, starts at ${limit} km.` : `${who} ${km} km up: too low, this battery starts at ${limit} km.`;
    }
    case 'far': {
      const km = over(state.distanceKm, state.rangeKm);
      const range = formatNumber(state.rangeKm);
      return short ? `${who} ${km} km off, reach ${range} km.` : `${who} ${km} km away: too far, reaches ${range} km.`;
    }
    case 'fan':
      return short ? `Next one is outside Fan ${state.fan}.` : `${who} is outside Fan ${state.fan}.`;
    case 'unseen':
      return short ? 'Next one is not seen yet.' : `${who} not seen by any radar yet.`;
  }
}

/** One line, or two while the battery has interceptors in the air; none for a unit without a weapon. */
export function firingLines(state: FiringState | null, gun: boolean, interceptors: number): string[] {
  if (!state) return [];
  const lines = interceptors > 0 ? [`${interceptors} interceptor${interceptors === 1 ? '' : 's'} in the air.`] : [];
  const why = reason(state, gun, lines.length > 0);
  if (why) lines.push(why);
  return lines;
}
