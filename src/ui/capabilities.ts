/** What each unit can do, in words and numbers taken from the catalogue. Pure. */
import { facingOf, normalDegrees, sectorOf, toKmh } from '../game';
import type { Catalog, DefenceSpec, Facings, ThreatKind } from '../game';
import type { UnitGroup, UnitKind } from '../state/types';
import { formatNumber, formatPercent } from './format';
import { THREAT_KINDS, THREAT_SHORT } from './labels';
import { missiles } from './stands';

/** A stored speed (m/s) as the player reads it. */
export function speedText(metresPerSecond: number): string {
  return `${toKmh(metresPerSecond)} km/h`;
}

export interface CanHit {
  kind: ThreatKind;
  name: string;
  /** The hit chance in percent, or "no". */
  text: string;
  hits: boolean;
}

/** One entry for each kind of threat, for a unit with a weapon. */
export function canHit(weapon: NonNullable<DefenceSpec['weapon']>): CanHit[] {
  return THREAT_KINDS.map((kind) => {
    const chance = weapon.hitChance[kind];
    const hits = chance > 0;
    // A chance too small to show as a whole percent is still not "no": the battery fires.
    const text = !hits ? 'no' : Math.round(chance * 100) === 0 ? '<1%' : formatPercent(chance);
    return { kind, name: THREAT_SHORT[kind], text, hits };
  });
}

/** The short line under a unit's name in the palette. */
export function capabilityLine(catalog: Catalog, group: UnitGroup, kind: UnitKind): string {
  if (group === 'site') {
    const site = catalog.sites[kind as keyof Catalog['sites']];
    return `${formatNumber(site.hp)} hit points`;
  }
  if (group === 'launcher') {
    const launcher = catalog.launchers[kind as keyof Catalog['launchers']];
    return `${speedText(launcher.speed)}, up to ${formatNumber(launcher.maxReachKm)} km`;
  }
  const defence = catalog.defences[kind as keyof Catalog['defences']];
  const { weapon } = defence;
  if (!weapon) return `no weapon, sees ${formatNumber(defence.sensorKm)} km`;
  const hits = canHit(weapon)
    .filter((c) => c.hits)
    .map((c) => c.name.toLowerCase());
  const line = hits.length > 0 ? `hits ${hits.join(', ')}` : 'hits nothing';
  if (weapon.type !== 'missile') return line;
  return `${line}, ${weapon.launchers > 1 ? `${weapon.launchers} \u00d7 ` : ''}${missiles(weapon.ammo)}`;
}

/** The sector of a unit whose radar sees a fan, and the facing of its chosen fan; null when it sees all round. */
export function fanText(
  spec: Pick<DefenceSpec, 'sectorDeg'>,
  unit: Facings,
): { sector: string; facing: string } | null {
  const fan = sectorOf(spec, unit);
  if (!fan) return null;
  return { sector: `${formatNumber(fan.sectorDeg, 0)}\u00b0`, facing: `${Math.round(fan.facingDeg) % 360}\u00b0` };
}

/** How far one tap on a turn button turns the fan. */
export const TURN_STEP_DEG = 15;

/** The facing of the chosen fan after a turn: a positive `byDeg` is to the right (clockwise). */
export function turnedFacing(unit: Facings, byDeg: number): number {
  return normalDegrees(facingOf(unit, unit.fan ?? 1) + byDeg);
}
