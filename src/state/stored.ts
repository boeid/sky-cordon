/** Reading what comes from storage or from the player. Nothing here throws on bad data. */
import { DEFAULT_CATALOG, ENEMY_KINDS, enemyKinds, normalDegrees } from '../game';
import type {
  LonLat,
  Scenario,
  ScenarioDefence,
  ScenarioLauncher,
  ScenarioSite,
  StrikeOrder,
} from '../game';
import { wrapLon } from './terrain';
import type { Settings } from './types';

export const MAX_UNITS_PER_GROUP = 200;
export const MAX_ORDERS_PER_LAUNCHER = 32;
export const MAX_WAYPOINTS = 32;
export const MAX_ORDER_COUNT = 1000;
export const MAX_START_S = 86_400;
export const MAX_INTERVAL_S = 3600;
export const MAX_NAME = 40;
const MAX_ID = 40;

/** The name of a plan that was never saved under one. The player does not see it. */
export const UNNAMED_PLAN = 'New scenario';
/** Where the plan that was replaced without being saved is kept: one place in the list. */
export const PREVIOUS_PLAN = 'Previous plan';

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  quality: 'medium',
  sound: true,
  labels: true,
  ranges: 'selected',
  onlineImagery: true,
  enemy: Object.freeze([...ENEMY_KINDS]),
  inspectorOpen: true,
  paletteOpen: true,
  coachDone: false,
});

type Plain = Record<string, unknown>;

export function isPlain(x: unknown): x is Plain {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

export function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** One tidy line, at most 40 characters. */
export function tidyName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const line = raw.slice(0, 1000).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
  return Array.from(line).slice(0, MAX_NAME).join('').trim();
}

/** A usable copy of a position, or null. */
export function readPos(raw: unknown): LonLat | null {
  if (!isPlain(raw)) return null;
  const { lon, lat } = raw;
  if (typeof lon !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
  return { lon: wrapLon(lon), lat };
}

/** `value` kept within the limits, or `fallback` when it is not a finite number. */
export function bounded(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeSettings(raw: unknown): Settings {
  const from = isPlain(raw) ? raw : {};
  const { quality, sound, labels, ranges, onlineImagery, enemy, inspectorOpen, paletteOpen, coachDone } = from;
  return {
    quality: quality === 'low' || quality === 'medium' || quality === 'high' ? quality : DEFAULT_SETTINGS.quality,
    sound: typeof sound === 'boolean' ? sound : DEFAULT_SETTINGS.sound,
    labels: typeof labels === 'boolean' ? labels : DEFAULT_SETTINGS.labels,
    ranges: ranges === 'selected' || ranges === 'all' ? ranges : DEFAULT_SETTINGS.ranges,
    onlineImagery: typeof onlineImagery === 'boolean' ? onlineImagery : DEFAULT_SETTINGS.onlineImagery,
    enemy: enemyKinds(enemy),
    inspectorOpen: typeof inspectorOpen === 'boolean' ? inspectorOpen : DEFAULT_SETTINGS.inspectorOpen,
    paletteOpen: typeof paletteOpen === 'boolean' ? paletteOpen : DEFAULT_SETTINGS.paletteOpen,
    coachDone: typeof coachDone === 'boolean' ? coachDone : DEFAULT_SETTINGS.coachDone,
  };
}

interface Reading {
  ids: Set<string>;
  dropped: number;
}

function readList<T>(raw: unknown, max: number, reading: Reading, read: (item: Plain) => T | null): T[] {
  const items: T[] = [];
  if (!Array.isArray(raw)) return items;
  for (const item of raw as unknown[]) {
    const made = items.length < max && isPlain(item) ? read(item) : null;
    if (made === null) reading.dropped++;
    else items.push(made);
  }
  return items;
}

/** A unit or order id not used before, or null. */
function takeId(raw: unknown, reading: Reading): string | null {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_ID || reading.ids.has(raw)) return null;
  reading.ids.add(raw);
  return raw;
}

/** The kind, when the catalogue has it. */
function kindIn<T extends object>(table: T, raw: unknown): (keyof T & string) | null {
  return typeof raw === 'string' && Object.hasOwn(table, raw) ? (raw as keyof T & string) : null;
}

function readSite(item: Plain, reading: Reading): ScenarioSite | null {
  const kind = kindIn(DEFAULT_CATALOG.sites, item['kind']);
  const pos = readPos(item['pos']);
  const id = kind && pos ? takeId(item['id'], reading) : null;
  if (!kind || !pos || id === null) return null;
  const name = tidyName(item['name']);
  return name ? { id, kind, pos, name } : { id, kind, pos };
}

function readDefence(item: Plain, reading: Reading): ScenarioDefence | null {
  const kind = kindIn(DEFAULT_CATALOG.defences, item['kind']);
  const pos = readPos(item['pos']);
  const id = kind && pos ? takeId(item['id'], reading) : null;
  if (!kind || !pos || id === null) return null;
  const unit: ScenarioDefence = { id, kind, pos, mode: item['mode'] === 'hold' ? 'hold' : 'auto' };
  for (const key of ['facingDeg', 'facing2Deg'] as const) {
    const facing = item[key];
    if (typeof facing === 'number' && Number.isFinite(facing)) unit[key] = normalDegrees(facing);
  }
  if (item['fan'] === 2) unit.fan = 2;
  return unit;
}

export function readWaypoints(raw: unknown): LonLat[] {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[])
    .slice(0, MAX_WAYPOINTS)
    .map(readPos)
    .filter((p): p is LonLat => p !== null);
}

function readOrder(item: Plain, targets: ReadonlySet<string>, reading: Reading): StrikeOrder | null {
  const { targetId } = item;
  if (typeof targetId !== 'string' || !targets.has(targetId)) return null;
  const id = takeId(item['id'], reading);
  if (id === null) return null;
  const order: StrikeOrder = {
    id,
    targetId,
    count: Math.round(bounded(item['count'], 1, MAX_ORDER_COUNT, 1)),
    startTime: bounded(item['startTime'], 0, MAX_START_S, 0),
    interval: bounded(item['interval'], 0, MAX_INTERVAL_S, 5),
  };
  const waypoints = readWaypoints(item['waypoints']);
  if (waypoints.length > 0) order.waypoints = waypoints;
  return order;
}

function readLauncher(item: Plain, targets: ReadonlySet<string>, reading: Reading): ScenarioLauncher | null {
  const kind = kindIn(DEFAULT_CATALOG.launchers, item['kind']);
  const pos = readPos(item['pos']);
  const id = kind && pos ? takeId(item['id'], reading) : null;
  if (!kind || !pos || id === null) return null;
  const orders = readList(item['orders'], MAX_ORDERS_PER_LAUNCHER, reading, (o) => readOrder(o, targets, reading));
  return { id, kind, pos, orders };
}

/**
 * A scenario the game can use, built from untrusted data: unusable items are
 * left out and counted. Null when the data is not a scenario at all. The
 * catalogue inside it, if any, is not read here (see `sanitizeCatalog`).
 */
export function sanitizeScenario(raw: unknown): { scenario: Scenario; dropped: number } | null {
  if (!isPlain(raw) || raw['version'] !== 1) return null;
  if (![raw['sites'], raw['defences'], raw['launchers']].every(Array.isArray)) return null;
  const reading: Reading = { ids: new Set(), dropped: 0 };
  const sites = readList(raw['sites'], MAX_UNITS_PER_GROUP, reading, (x) => readSite(x, reading));
  const defences = readList(raw['defences'], MAX_UNITS_PER_GROUP, reading, (x) => readDefence(x, reading));
  const targets = new Set([...sites, ...defences].map((x) => x.id));
  const launchers = readList(raw['launchers'], MAX_UNITS_PER_GROUP, reading, (x) => readLauncher(x, targets, reading));
  const scenario: Scenario = {
    version: 1,
    name: tidyName(raw['name']) || UNNAMED_PLAN,
    seed: Math.trunc(bounded(raw['seed'], -0x8000_0000, 0xffff_ffff, 1)),
    sites,
    defences,
    launchers,
  };
  return { scenario, dropped: reading.dropped };
}

/**
 * What makes two plans the same one: the units and the seed, however they are named. Rounded,
 * because reading a plan can change the last digit of an angle.
 */
export function planKey(plan: Scenario): string {
  const read = sanitizeScenario(plan)?.scenario;
  return read
    ? JSON.stringify([read.seed, read.sites, read.defences, read.launchers], (_key, value: unknown) =>
        typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value,
      )
    : '';
}
