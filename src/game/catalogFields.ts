/** Metadata for every editable number of the catalogue. */
import { DEFAULT_CATALOG } from './catalog';
import type { Catalog, CatalogField, CatalogGroup, DefenceKind, SiteKind, ThreatKind } from './types';

type FieldShape = Omit<CatalogField, 'group' | 'kind'>;

// ---------------------------------------------------------------- speeds
// The catalogue keeps metres per second; the player reads and types whole km/h.
// Every conversion between the two is one of the functions below.

export const KMH_PER_MS = 3.6;

/** A speed in m/s as the whole number of km/h the player reads. */
export function toKmh(metresPerSecond: number): number {
  return Math.round(metresPerSecond * KMH_PER_MS);
}

/** A speed in km/h as the m/s to store. Not rounded, so that `toKmh` gives the same number back. */
export function fromKmh(kmh: number): number {
  return kmh / KMH_PER_MS;
}

/** The unit to write next to a field's value. */
export function displayUnit(field: CatalogField): string {
  return field.displayUnit ?? field.unit;
}

/** A stored value as the player sees it: whole km/h for a speed, unchanged otherwise. */
export function toDisplayValue(field: CatalogField, stored: number): number {
  return field.factor === undefined ? stored : Math.round(stored * field.factor);
}

/** What the player typed, as the value to store (`withCatalogValue` still applies the bounds). */
export function fromDisplayValue(field: CatalogField, shown: number): number {
  return field.factor === undefined ? shown : shown / field.factor;
}

/**
 * The bounds and step of a field in its display unit, for steppers and typed
 * entry. A speed's bounds are whole km/h and its step is 1 km/h.
 */
export function displayBounds(field: CatalogField): { min: number; max: number; step: number } {
  const { min, max, step, factor } = field;
  if (factor === undefined) return { min, max, step };
  return { min: Math.ceil(min * factor - 1e-9), max: Math.floor(max * factor + 1e-9), step: 1 };
}

const f = (key: string, label: string, unit: string, min: number, max: number, step: number): FieldShape => ({
  key, label, unit, min, max, step,
});
const distanceKm = (key: string, label: string): FieldShape => f(key, label, 'km', 0.1, 20_000, 0.1);
const heightKm = (key: string, label: string): FieldShape => f(key, label, 'km', 0, 20_000, 0.01);
const rate = (key: string, label: string): FieldShape => f(key, label, 'm/s', 1, 10_000, 1);
/** Stored in m/s, read and typed in km/h. */
const speed = (key: string, label: string): FieldShape => ({ ...rate(key, label), displayUnit: 'km/h', factor: KMH_PER_MS });
const chance = (kind: ThreatKind): FieldShape =>
  f(`weapon.hitChance.${kind}`, `Hit chance: ${kind}`, '', 0, 1, 0.01);

const HP = f('hp', 'Hit points', 'hp', 1, 100_000, 1);

const SENSOR: readonly FieldShape[] = [
  HP,
  f('mastM', 'Sensor mast height', 'm', 0, 1000, 1),
  distanceKm('sensorKm', 'Sensor range'),
  f('sectorDeg', 'Sensor sector', 'deg', 10, 360, 1),
  f('fanSwitchS', 'Fan switch time', 's', 0, 600, 1),
  f('cost', 'Cost', 'points', 0, 1000, 1),
];

const weapon = (burst: boolean): readonly FieldShape[] => [
  distanceKm('weapon.rangeKm', 'Weapon range'),
  heightKm('weapon.minTargetKm', 'Lowest target height'),
  heightKm('weapon.maxTargetKm', 'Highest target height'),
  f('weapon.reloadS', burst ? 'Time per burst' : 'Reload time', 's', 0.1, 3600, 0.1),
  ...(burst ? [] : [f('weapon.launchers', 'Launchers', '', 1, 8, 1)]),
  f('weapon.ammo', burst ? 'Bursts' : 'Missiles per launcher', '', 0, 9999, 1),
  f('weapon.channels', 'Channels', '', 1, 32, 1),
  chance('ballistic'),
  chance('cruise'),
  chance('drone'),
  chance('rocket'),
];

const MISSILE: readonly FieldShape[] = [
  speed('weapon.speed', 'Interceptor speed'),
  f('weapon.turnDegS', 'Turn rate', '°/s', 1, 360, 1),
];

const LAUNCHER: readonly FieldShape[] = [
  distanceKm('minReachKm', 'Shortest reach'),
  distanceKm('maxReachKm', 'Longest reach'),
  speed('speed', 'Speed'),
  f('damage', 'Damage', 'hp', 0, 100_000, 1),
  f('blastM', 'Blast radius', 'm', 1, 50_000, 1),
  f('maxPerOrder', 'Most per order', '', 1, 1000, 1),
];

const ARC: readonly FieldShape[] = [
  f('flight.apexRatio', 'Apex as a share of distance', '', 0, 1, 0.01),
  distanceKm('flight.maxApexKm', 'Highest apex'),
  f('flight.scatterM', 'Scatter radius', 'm', 0, 50_000, 1),
];

const LOW: readonly FieldShape[] = [
  f('flight.clearanceM', 'Height above ground', 'm', 5, 20_000, 1),
  rate('flight.climbRate', 'Climb rate'),
];

/** Values that count things are kept whole. */
const WHOLE = new Set(['weapon.launchers', 'weapon.ammo', 'weapon.channels', 'maxPerOrder', 'cost']);

const kindsOf = <K extends string>(table: Readonly<Record<K, unknown>>): K[] => Object.keys(table) as K[];

function defenceShapes(kind: DefenceKind): readonly FieldShape[] {
  const type = DEFAULT_CATALOG.defences[kind].weapon?.type;
  if (!type) return SENSOR;
  return type === 'gun' ? [...SENSOR, ...weapon(true)] : [...SENSOR, ...weapon(false), ...MISSILE];
}

function launcherShapes(kind: ThreatKind): readonly FieldShape[] {
  return [...LAUNCHER, ...(DEFAULT_CATALOG.launchers[kind].flight.type === 'arc' ? ARC : LOW)];
}

function fieldsFor(
  group: CatalogGroup,
  kind: SiteKind | DefenceKind | ThreatKind,
  shapes: readonly FieldShape[],
): CatalogField[] {
  return shapes.map((shape) => ({ group, kind, ...shape }));
}

/** One entry for each editable number of each kind, in display order. */
export const CATALOG_FIELDS: readonly CatalogField[] = [
  ...kindsOf(DEFAULT_CATALOG.sites).flatMap((k) => fieldsFor('site', k, [HP])),
  ...kindsOf(DEFAULT_CATALOG.defences).flatMap((k) => fieldsFor('defence', k, defenceShapes(k))),
  ...kindsOf(DEFAULT_CATALOG.launchers).flatMap((k) => fieldsFor('launcher', k, launcherShapes(k))),
];

export const GROUP_TABLES = { site: 'sites', defence: 'defences', launcher: 'launchers' } as const;

/** The part of the catalogue a field is in, and its name there. */
function locate(catalog: Catalog, field: CatalogField): { holder: Record<string, unknown>; name: string } {
  const table = catalog[GROUP_TABLES[field.group]] as unknown as Record<string, Record<string, unknown>>;
  const path = field.key.split('.');
  const name = path.pop() as string;
  let holder = table[field.kind] as Record<string, unknown>;
  for (const part of path) holder = holder[part] as Record<string, unknown>;
  return { holder, name };
}

export function getCatalogValue(catalog: Catalog, field: CatalogField): number {
  const { holder, name } = locate(catalog, field);
  return holder[name] as number;
}

/** The nearest allowed value; `value` must be finite. */
export function fitValue(field: CatalogField, value: number): number {
  const inside = Math.min(field.max, Math.max(field.min, value));
  return WHOLE.has(field.key) ? Math.round(inside) : inside;
}

/** A separate copy that can be changed without touching the original. */
export function cloneCatalog(catalog: Catalog): Catalog {
  const copy = (x: unknown): unknown =>
    x !== null && typeof x === 'object'
      ? Object.fromEntries(Object.entries(x).map(([key, value]) => [key, copy(value)]))
      : x;
  return copy(catalog) as Catalog;
}

/** Changes a number in place; only for catalogues made by `cloneCatalog`. */
export function putValue(catalog: Catalog, field: CatalogField, value: number): void {
  const { holder, name } = locate(catalog, field);
  holder[name] = value;
}

/** A copy of the catalogue with one number changed, kept inside its bounds. A value that is not finite is ignored. */
export function withCatalogValue(catalog: Catalog, field: CatalogField, value: number): Catalog {
  const copy = cloneCatalog(catalog);
  if (Number.isFinite(value)) putValue(copy, field, fitValue(field, value));
  return copy;
}
