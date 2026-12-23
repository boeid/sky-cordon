/** What the screens say about the radar fans of a run. Pure. */
import { facingOf, normalDegrees } from '../game';
import type { Catalog, DefenceKind, DefenceState, FanNumber, Scenario } from '../game';
import { unitLabel } from './labels';

const COMPASS = [
  ['N', 'north'], ['NE', 'north-east'], ['E', 'east'], ['SE', 'south-east'],
  ['S', 'south'], ['SW', 'south-west'], ['W', 'west'], ['NW', 'north-west'],
] as const;

/** The nearest of eight compass points: short for a button, in full for a screen reader. */
export function compassPoint(deg: number): { short: string; full: string } {
  const [short, full] = COMPASS[Math.round(normalDegrees(deg) / 45) % 8]!;
  return { short, full };
}

/** Whole seconds until the coming fan is on, counted down as a timer is; 0 when it is on. */
export function secondsLeft(switching: number): number {
  return switching > 0 ? Math.ceil(switching - 1e-6) : 0;
}

/** The line under the fan switch in a unit's panel during a run. */
export function fanStatus(fan: FanNumber, switching: number, switchS: number): string {
  const left = secondsLeft(switching);
  return left > 0
    ? `Switching: ${left} s. Fan ${fan} is coming.`
    : `Fan ${fan} is on. Changing takes ${switchS} s.`;
}

export interface FanUnit {
  id: string;
  kind: DefenceKind;
  /** Which of its kind, as in its name on the map; null when it is the only one. */
  number: number | null;
  /** The fan that is on or, during a change, the one coming. */
  fan: FanNumber;
  /** The compass point that fan looks to. */
  looks: string;
  /** The fan a tap changes to. */
  other: FanNumber;
  /** Whole seconds left of a change; 0 when the fan is on. */
  left: number;
  /** How much of the change is still to go, 1 to 0. */
  share: number;
  /** For screen readers: the unit, what its radar does and what a tap does. */
  label: string;
}

/** One entry for each defence of the run that still stands and has fans, in the order they were placed. */
export function fanUnits(scenario: Scenario, catalog: Catalog, run: readonly DefenceState[]): FanUnit[] {
  return run.flatMap((d): FanUnit[] => {
    const unit = scenario.defences.find((x) => x.id === d.id);
    if (!d.alive || d.fan === null || !unit) return [];
    const same = scenario.defences.filter((x) => x.kind === d.kind);
    const other: FanNumber = d.fan === 1 ? 2 : 1;
    const left = secondsLeft(d.switching);
    const total = catalog.defences[d.kind].fanSwitchS;
    const name = (fan: FanNumber): string => `fan ${fan}, facing ${compassPoint(facingOf(unit, fan)).full}`;
    const state = left > 0 ? `changing to ${name(d.fan)}, ${left} s left` : `${name(d.fan)}, is on`;
    const tap = `Tap to change ${left > 0 ? 'back ' : ''}to ${name(other)}`;
    return [
      {
        id: d.id,
        kind: d.kind,
        number: same.length > 1 ? same.findIndex((x) => x.id === d.id) + 1 : null,
        fan: d.fan,
        looks: compassPoint(facingOf(unit, d.fan)).short,
        other,
        left,
        share: left > 0 && total > 0 ? Math.min(1, d.switching / total) : 0,
        label: `${unitLabel(scenario, catalog, d.id)}: ${state}. ${tap}`,
      },
    ];
  });
}
