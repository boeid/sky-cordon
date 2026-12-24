/** What a battery's panel shows of its launchers during a run. Pure. */
import type { StandState } from '../game';
import { secondsLeft } from './fans';

export interface StandBox {
  state: 'ready' | 'reloading' | 'empty';
  /** Missiles left on it. */
  left: number;
  /** The line under the number; `short` where many boxes leave no room for a word. */
  text: string;
  short: string;
  /** For screen readers. */
  label: string;
}

export const missiles = (n: number): string => `${n} missile${n === 1 ? '' : 's'}`;

export function standBoxes(stands: readonly StandState[]): StandBox[] {
  return stands.map(({ ammo, reload }, i) => {
    const name = `Launcher ${i + 1}`;
    if (ammo <= 0) return { state: 'empty', left: 0, text: 'Empty', short: '-', label: `${name}: empty` };
    const seconds = secondsLeft(reload);
    const left = `${missiles(ammo)} left`;
    if (seconds === 0) return { state: 'ready', left: ammo, text: 'Ready', short: 'OK', label: `${name}: ${left}, ready` };
    const text = `${seconds} s`;
    return { state: 'reloading', left: ammo, text, short: text, label: `${name}: ${left}, reloading, ${text}` };
  });
}

/** Over the boxes: all that is left. */
export function missilesLeft(ammo: number): string {
  return `Launchers: ${missiles(ammo)} left`;
}

/** What a battery has before a run, in one line. */
export function loadText(launchers: number, each: number): string {
  return launchers === 1 ? `1 launcher, ${missiles(each)} on it` : `${launchers} launchers, ${missiles(each)} on each`;
}
