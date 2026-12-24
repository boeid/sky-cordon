/** The choice of enemy weapons: what a tap on its row does, and the line that says what will come. Pure. */
import { ENEMY_KINDS, enemyKinds } from '../game';
import type { ThreatKind } from '../game';

/**
 * The choice after a tap. From all four, a tap on a kind leaves only that one; further taps add
 * or remove kinds. Taking the last one away is all four again, and so is "All".
 */
export function tapEnemy(chosen: readonly ThreatKind[], tapped: ThreatKind | 'all'): ThreatKind[] {
  if (tapped === 'all') return [...ENEMY_KINDS];
  if (chosen.length === ENEMY_KINDS.length) return [tapped];
  const next = chosen.includes(tapped) ? chosen.filter((kind) => kind !== tapped) : [...chosen, tapped];
  return enemyKinds(next);
}

const MANY: Readonly<Record<ThreatKind, string>> = {
  ballistic: 'ballistic missiles',
  cruise: 'cruise missiles',
  drone: 'drones',
  rocket: 'rockets',
};

export function enemyLine(chosen: readonly ThreatKind[]): string {
  if (chosen.length === ENEMY_KINDS.length) return 'All kinds of weapons.';
  const names = enemyKinds(chosen).map((kind) => MANY[kind]);
  const last = names.pop() as string;
  if (names.length === 0) return `Only ${last}.`;
  const line = `${names.join(', ')} and ${last}.`;
  return line.charAt(0).toUpperCase() + line.slice(1);
}
