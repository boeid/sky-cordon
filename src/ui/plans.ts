/** Names and lines for saved plans. Pure. */
import { PREVIOUS_PLAN, UNNAMED_PLAN, tidyName } from '../state/stored';
import type { PlanCounts } from '../state/types';

/**
 * Names that are not the player's: a new plan's, a quick start's, and the one place for a
 * replaced plan, which is written over the next time.
 */
const NOT_OWN: readonly string[] = [UNNAMED_PLAN, 'Quick start', PREVIOUS_PLAN];

/** The name to fill in: the one the plan was saved under or loaded as, else the first free "Plan 1", "Plan 2"... */
export function suggestName(current: string, saved: readonly string[]): string {
  if (!NOT_OWN.includes(current)) return current;
  let n = 1;
  while (saved.includes(`Plan ${n}`)) n++;
  return `Plan ${n}`;
}

/** Whether saving under this name would replace a plan other than the one being worked on. */
export function replacesOther(typed: string, current: string, saved: readonly string[]): boolean {
  const name = tidyName(typed);
  return saved.includes(name) && (name !== current || NOT_OWN.includes(current));
}

/** The space does not break, so that the line under a plan breaks only between the counts. */
const counted = (n: number, one: string): string => `${n}\u00a0${one}${n === 1 ? '' : 's'}`;

export function planLine({ sites, defences, launchers }: PlanCounts): string {
  return `${counted(sites, 'site')}, ${counted(defences, 'defence')}, ${counted(launchers, 'Red\u00a0launcher')}`;
}
