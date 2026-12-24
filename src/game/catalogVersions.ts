/**
 * Which version of the defaults a catalogue was written with, and how an older one is brought
 * up to date: a number or name the player never changed takes today's default.
 */
import { DEFAULT_CATALOG } from './catalog';
import { toKmh } from './catalogFields';
import type { Catalog } from './types';

/**
 * The version of this release's defaults (0.1.0 was 1, 0.2.0 was 2, 0.3.0 was 3). Once it has
 * shipped, a default changes only together with a higher version and a new table below.
 */
export const CATALOG_VERSION = 4;
/** The field at the top of every catalogue that is written. */
export const VERSION_KEY = 'defaultsVersion';
/** Copied text also says which unit its speeds are in; 0.1.0 wrote no such field. */
export const SPEED_UNIT = 'speedUnit';

export type OlderDefaults = Readonly<Record<number, Readonly<Record<string, number | string>>>>;

/**
 * For each older version, the defaults that differ from the next one: path and old value.
 * A default changed for version 4 is one more line under 3, with the value 0.3.0 had.
 */
export const OLDER_DEFAULTS: OlderDefaults = {
  1: {
    'defences.longRange.weapon.hitChance.cruise': 0.8,
    'defences.longRange.weapon.hitChance.drone': 0.7,
    'defences.longRange.weapon.hitChance.rocket': 0.15,
    'launchers.ballistic.speed': 1800,
    'launchers.cruise.speed': 240,
    'launchers.drone.speed': 55,
  },
  2: {},
  3: { 'defences.longRange.weapon.hitChance.ballistic': 0.45 },
};

/** A catalogue as it is written: with the version of today's defaults on top. */
export function stampCatalog(catalog: Catalog): object {
  return { [VERSION_KEY]: CATALOG_VERSION, ...catalog };
}

function isPlain(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** The value at a dotted path, or undefined. */
function at(root: unknown, path: string): unknown {
  let value = root;
  for (const part of path.split('.')) value = isPlain(value) && Object.hasOwn(value, part) ? value[part] : undefined;
  return value;
}

/** Speeds are compared as the player reads them, in whole km/h: that is what copied text holds. */
function same(path: string, a: unknown, b: unknown): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return a === b;
  return path.endsWith('.speed') ? toKmh(a) === toKmh(b) : Math.abs(a - b) < 1e-9;
}

/** The default a version had at a path. */
function defaultAt(older: OlderDefaults, version: number, path: string): unknown {
  for (let v = version; v < CATALOG_VERSION; v++) {
    const value = older[v]?.[path];
    if (value !== undefined) return value;
  }
  return at(DEFAULT_CATALOG, path);
}

/**
 * The older versions whose defaults may be in `data`, the input before it was sanitized into
 * `catalog`. None for a catalogue written by this version, or typed by hand.
 */
export function heldVersions(data: unknown, catalog: Catalog): number[] {
  if (!isPlain(data)) return [];
  if (Object.hasOwn(data, VERSION_KEY)) {
    const said = data[VERSION_KEY];
    return typeof said === 'number' && Number.isInteger(said) && said >= 1 && said < CATALOG_VERSION ? [said] : [];
  }
  const changed = Object.entries(OLDER_DEFAULTS[1] ?? {});
  // 0.1.0 and 0.2.0 wrote every number: a text without these was typed by hand.
  if (changed.some(([path]) => at(data, path) === undefined)) return [];
  const defences = at(data, 'defences');
  const byTwo =
    Object.hasOwn(data, SPEED_UNIT) ||
    (isPlain(defences) && Object.values(defences).some((d) => isPlain(d) && Object.hasOwn(d, 'sectorDeg')));
  if (!byTwo) return [1];
  // 0.2.0 kept the numbers of a 0.1.0 catalogue or save and wrote them out again in its own form.
  // Such a one still has most of 0.1.0's; a few old numbers put back by hand stay the player's.
  const left = changed.filter(([path, old]) => same(path, at(catalog, path), old)).length;
  return left * 2 > changed.length ? [1, 2] : [2];
}

/**
 * Gives today's default to every number and name that equals a default of a held version;
 * anything else is the player's and stays. Changes `catalog` in place: only for a fresh copy.
 */
export function upgradeCatalog(catalog: Catalog, held: readonly number[], older = OLDER_DEFAULTS): void {
  for (const path of new Set(Object.values(older).flatMap((table) => Object.keys(table)))) {
    const today = at(DEFAULT_CATALOG, path);
    const value = at(catalog, path);
    if (today === undefined || !held.some((v) => same(path, value, defaultAt(older, v, path)))) continue;
    const dot = path.lastIndexOf('.');
    (at(catalog, path.slice(0, dot)) as Record<string, unknown>)[path.slice(dot + 1)] = today;
  }
}
