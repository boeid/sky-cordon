/** Stepping, typing and clamping of the numbers in the unit editor and the strike orders. Pure. */
import { CATALOG_FIELDS, displayBounds, fromDisplayValue, toDisplayValue } from '../game';
import type { CatalogField, CatalogGroup } from '../game';

export type Bounds = Pick<CatalogField, 'min' | 'max' | 'step'>;

/** These count things. */
const WHOLE_KEYS = new Set(['weapon.launchers', 'weapon.ammo', 'weapon.channels', 'maxPerOrder', 'cost']);

/** Rounds away binary noise such as 0.30000000000000004. */
const tidy = (value: number): number => Number(value.toFixed(6));

export function clampToField(field: Bounds & { key?: string }, value: number): number {
  const inside = Math.min(field.max, Math.max(field.min, value));
  return field.key !== undefined && WHOLE_KEYS.has(field.key) ? Math.round(inside) : tidy(inside);
}

/** `value` moved by `times` steps up (+1) or down (-1), kept inside the bounds. */
export function stepValue(
  field: Bounds & { key?: string },
  value: number,
  direction: 1 | -1,
  times = 1,
): number {
  return clampToField(field, value + direction * field.step * times);
}

/** What was typed, clamped; null when it is not a number. A comma works as the decimal mark. */
export function parseEntry(field: Bounds & { key?: string }, text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (clean === '') return null;
  const value = Number(clean);
  return Number.isFinite(value) ? clampToField(field, value) : null;
}

/** The step of a speed stepper in a unit's panel. The unit editor steps by 1. */
export const PANEL_SPEED_STEP_KMH = 10;

/** A catalogue field as the player edits it: a speed in km/h, anything else as stored. */
const shownBounds = (field: CatalogField): Bounds & { key: string } => ({ ...displayBounds(field), key: field.key });

/**
 * The value to store after stepping a catalogue field. `stored` and the answer are
 * as the catalogue keeps them; the step (`step`, or the field's own) is in the unit shown.
 */
export function stepEntry(
  field: CatalogField,
  stored: number,
  direction: 1 | -1,
  times = 1,
  step?: number,
): number {
  const bounds = { ...shownBounds(field), ...(step !== undefined && { step }) };
  return fromDisplayValue(field, stepValue(bounds, toDisplayValue(field, stored), direction, times));
}

/** The value to store for what was typed into a catalogue field; null when it is not a number. */
export function typedEntry(field: CatalogField, text: string): number | null {
  const shown = parseEntry(shownBounds(field), text);
  if (shown === null) return null;
  // Speeds are whole km/h.
  return fromDisplayValue(field, field.factor === undefined ? shown : Math.round(shown));
}

/** How much faster a held stepper button goes after `repeats` repeats. */
export function holdMultiplier(repeats: number): number {
  if (repeats < 12) return 1;
  if (repeats < 30) return 10;
  return 50;
}

/**
 * The number that sets how fast a kind's rockets or missiles fly: a launcher's
 * own speed, or the speed of a battery's interceptors. Null for a kind that
 * fires neither.
 */
export function speedField(group: CatalogGroup, kind: string): CatalogField | null {
  const key = group === 'launcher' ? 'speed' : group === 'defence' ? 'weapon.speed' : null;
  return CATALOG_FIELDS.find((f) => f.group === group && f.kind === kind && f.key === key) ?? null;
}
