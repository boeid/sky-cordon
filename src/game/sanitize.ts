/** Turns untrusted data into a catalogue the simulation can run with. */
import { DEFAULT_CATALOG } from './catalog';
import {
  CATALOG_FIELDS,
  GROUP_TABLES,
  cloneCatalog,
  fitValue,
  fromDisplayValue,
  getCatalogValue,
  putValue,
  toDisplayValue,
} from './catalogFields';
import { CATALOG_VERSION, SPEED_UNIT, VERSION_KEY, heldVersions, modernize } from './catalogVersions';
import type { Catalog, CatalogField } from './types';

const NAME_LENGTH = 24;
const MAX_PROBLEMS = 100;

type Plain = Record<string, unknown>;

function isPlain(x: unknown): x is Plain {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function own(x: unknown, key: string): unknown {
  return isPlain(x) && Object.hasOwn(x, key) ? x[key] : undefined;
}

class Notes {
  readonly list: string[] = [];

  add(text: string): void {
    if (this.list.length < MAX_PROBLEMS) this.list.push(text);
    else if (this.list.length === MAX_PROBLEMS) this.list.push('More problems were found and are not listed');
  }
}

/** Reports what the input has that the defaults do not. */
function noteUnknown(input: unknown, model: unknown, path: string, notes: Notes): void {
  if (input === undefined) return;
  if (!isPlain(model)) {
    // Numbers and names are checked where they are read; these two are decided by the kind.
    const fixed = path.endsWith('.type') || model === null;
    if (fixed && input !== model) notes.add(`${path} cannot be changed for this kind; dropped`);
    return;
  }
  if (!isPlain(input)) {
    notes.add(`${path || 'The catalogue'} is not an object; defaults used`);
    return;
  }
  for (const key of Object.keys(input)) {
    const at = path ? `${path}.${key.slice(0, 40)}` : key.slice(0, 40);
    if (!Object.hasOwn(model, key)) notes.add(`${at} is unknown; dropped`);
    else noteUnknown(input[key], model[key], at, notes);
  }
}

function readNumber(input: unknown, field: CatalogField, catalog: Catalog, unit: string, notes: Notes): void {
  let value: unknown = own(own(input, GROUP_TABLES[field.group]), field.kind);
  for (const part of field.key.split('.')) value = own(value, part);
  if (value === undefined) return; // missing: the default is already there
  const at = `${GROUP_TABLES[field.group]}.${field.kind}.${field.key}`;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    notes.add(`${at} is not a number; default used`);
    return;
  }
  const isSpeed = field.factor !== undefined;
  if (isSpeed && unit === '') return;
  const given = isSpeed && unit === 'km/h' ? fromDisplayValue(field, value) : value;
  const fitted = fitValue(field, given);
  if (fitted !== given) {
    // A speed is told to the player in km/h, whatever it was written in.
    const change = isSpeed
      ? `${toDisplayValue(field, given)} to ${toDisplayValue(field, fitted)} km/h`
      : `${value} to ${fitted}`;
    notes.add(`${at} changed from ${change}`);
  }
  putValue(catalog, field, fitted);
}

/** The input without the note of its version, which is not a number or name of the catalogue. */
function withoutVersion(data: unknown): unknown {
  if (!isPlain(data) || !Object.hasOwn(data, VERSION_KEY)) return data;
  const rest = { ...data };
  delete rest[VERSION_KEY];
  return rest;
}

/** The unit the input's speeds are in, `''` for one that cannot be read, and the input without the note of it. */
function speedUnit(data: unknown, notes: Notes): { unit: string; rest: unknown } {
  if (!isPlain(data) || !Object.hasOwn(data, SPEED_UNIT)) return { unit: 'm/s', rest: data };
  const { [SPEED_UNIT]: said, ...rest } = data;
  if (said === 'km/h' || said === 'm/s') return { unit: said, rest };
  notes.add(`${SPEED_UNIT} must be "km/h" or "m/s"; default speeds used`);
  return { unit: '', rest };
}

/** One line of at most 24 characters. */
function tidyName(raw: string): string {
  const line = raw.slice(0, 1000).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
  return Array.from(line).slice(0, NAME_LENGTH).join('').trim();
}

function readNames(input: unknown, catalog: Catalog, notes: Notes): void {
  for (const table of Object.values(GROUP_TABLES)) {
    const entries = catalog[table] as unknown as Record<string, Plain>;
    for (const [kind, entry] of Object.entries(entries)) {
      const raw = own(own(own(input, table), kind), 'name');
      if (raw === undefined) continue;
      const name = typeof raw === 'string' ? tidyName(raw) : '';
      if (name === '') notes.add(`${table}.${kind}.name is not usable; default used`);
      else {
        entry['name'] = name;
        if (name !== raw) notes.add(`${table}.${kind}.name shortened or tidied`);
      }
    }
  }
}

function parse(input: unknown, notes: Notes): unknown {
  if (typeof input !== 'string') return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    notes.add('The text is not valid JSON; defaults used');
    return undefined;
  }
}

/**
 * Accepts anything (an object, or JSON text a player pasted) and always returns a
 * complete catalogue within bounds. `problems` says what was changed or dropped;
 * numbers that are simply missing take their defaults without a note.
 */
export function sanitizeCatalog(input: unknown): { catalog: Catalog; problems: string[] } {
  const notes = new Notes();
  let catalog = cloneCatalog(DEFAULT_CATALOG);
  try {
    const parsed = parse(input, notes);
    if (parsed === null) notes.add('The catalogue is not an object; defaults used');
    else {
      // Without a unit the speeds are m/s, as stored.
      const { unit, rest } = speedUnit(withoutVersion(parsed), notes);
      noteUnknown(rest, DEFAULT_CATALOG, '', notes);
      for (const field of CATALOG_FIELDS) readNumber(rest, field, catalog, unit, notes);
      readNames(rest, catalog, notes);
    }
  } catch {
    // Only an object with misbehaving getters gets here; parsed JSON cannot.
    catalog = cloneCatalog(DEFAULT_CATALOG);
    notes.add('The catalogue could not be read; defaults used');
  }
  return { catalog, problems: notes.list };
}

/**
 * `sanitizeCatalog` for a catalogue that was kept, saved or pasted: one from an older version
 * also gets today's defaults wherever the player changed nothing, and `older` says it was one.
 */
export function readCatalog(input: unknown): { catalog: Catalog; problems: string[]; older: boolean } {
  const result = sanitizeCatalog(input);
  let held: number[] = [];
  try {
    const data: unknown = typeof input === 'string' ? JSON.parse(input) : input;
    held = heldVersions(data, result.catalog);
    modernize(result.catalog, data, held);
  } catch {
    // Damaged input stays as `sanitizeCatalog` read it.
  }
  return { ...result, older: held.length > 0 };
}

/**
 * The catalogue as text for the player to copy, with its speeds in whole km/h and
 * a note saying so. `readCatalog` reads it back.
 */
export function catalogText(catalog: Catalog): string {
  const shown = cloneCatalog(catalog);
  for (const field of CATALOG_FIELDS) {
    if (field.factor !== undefined) putValue(shown, field, toDisplayValue(field, getCatalogValue(catalog, field)));
  }
  return JSON.stringify({ [VERSION_KEY]: CATALOG_VERSION, [SPEED_UNIT]: 'km/h', ...shown }, null, 2);
}
