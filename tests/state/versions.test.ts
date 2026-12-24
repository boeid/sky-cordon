/** After an update a player keeps what they changed, and gets the new default for all the rest. */
import { describe, expect, it } from 'vitest';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  getCatalogValue,
  mulberry32,
  readCatalog,
  toDisplayValue,
  withCatalogValue,
} from '../../src/game';
import type { Catalog } from '../../src/game';
import { CATALOG_VERSION, OLDER_DEFAULTS, stampCatalog, upgradeCatalog } from '../../src/game/catalogVersions';
import { STORAGE_KEYS } from '../../src/state';
import { typedEntry } from '../../src/ui/editorValues';
// The complete defaults each release wrote. A default changed now without its line in the table fails here.
import v1 from '../game/fixtures/defaults-0.1.0.json';
import v2 from '../game/fixtures/defaults-0.2.0.json';
import v2Text from '../game/fixtures/defaults-0.2.0-text.json';
import v3 from '../game/fixtures/defaults-0.3.0.json';
import v3Text from '../game/fixtures/defaults-0.3.0-text.json';
import v4 from '../game/fixtures/defaults-0.4.0.json';
import v4Text from '../game/fixtures/defaults-0.4.0-text.json';
// Today's, as this version writes them: see 'the defaults of this version'.
import current from '../game/fixtures/defaults-current.json';
import { MemoryStorage, harness } from './helpers';

const LOADED = 'Loaded, with the unit numbers it was saved with';

type Data = Record<string, unknown>;

/** A copy with the values at these dotted paths replaced. */
function edited(data: unknown, changes: Record<string, unknown>): Data {
  const copy = JSON.parse(JSON.stringify(data)) as Data;
  for (const [path, value] of Object.entries(changes)) {
    const parts = path.split('.');
    const last = parts.pop()!;
    parts.reduce((x, part) => x[part] as Data, copy)[last] = value;
  }
  return copy;
}

const today = (changes: Record<string, unknown> = {}): Catalog => edited(DEFAULT_CATALOG, changes) as unknown as Catalog;

const text = (data: unknown): string => JSON.stringify(data, null, 2);

/** A game whose kept catalogue is this. */
function started(catalog: unknown) {
  const storage = new MemoryStorage();
  storage.map.set(STORAGE_KEYS.catalog, JSON.stringify(catalog));
  return harness({ storage });
}

/** Loads a saved scenario holding this catalogue, in a game that has its default numbers. */
function loaded(catalog: unknown) {
  const storage = new MemoryStorage();
  const scenario = { version: 1, name: 'Old', seed: 1, sites: [], defences: [], launchers: [], catalog };
  storage.map.set(STORAGE_KEYS.saves, '["Old"]');
  storage.map.set(STORAGE_KEYS.savePrefix + 'Old', JSON.stringify(scenario));
  const h = harness({ storage });
  expect(h.store.loadSaved('Old')).toBe(true);
  return h;
}

function pasted(copied: string) {
  const h = harness();
  expect(h.store.importCatalog(copied)).toEqual([]);
  return h;
}

/** 0.1.0's numbers as 0.2.0 wrote them after reading them: with its sectors. */
const carried = edited(
  v1,
  Object.fromEntries(
    Object.entries(v2.defences).map(([kind, spec]) => [`defences.${kind}.sectorDeg`, spec.sectorDeg]),
  ),
);

const RELEASES = [
  {
    release: '0.1.0',
    version: 1,
    stored: v1 as unknown,
    copied: v1 as unknown,
    droneSpeed: { stored: 70, copied: 70, read: 70 },
  },
  {
    release: '0.2.0',
    version: 2,
    stored: v2 as unknown,
    copied: v2Text as unknown,
    droneSpeed: { stored: 400 / 3.6, copied: 400, read: 400 / 3.6 },
  },
  {
    release: '0.3.0',
    version: 3,
    stored: v3 as unknown,
    copied: v3Text as unknown,
    droneSpeed: { stored: 70, copied: 252, read: 70 },
  },
  {
    release: '0.4.0',
    version: 4,
    stored: v4 as unknown,
    copied: v4Text as unknown,
    droneSpeed: { stored: 70, copied: 252, read: 70 },
  },
];

describe('the defaults of this version', () => {
  it('have a fixture for every older version', () => {
    // A higher version needs the release it replaces among those above.
    expect(RELEASES.map((r) => r.version)).toEqual([...Array(CATALOG_VERSION - 1).keys()].map((n) => n + 1));
  });

  it('are the ones written down for it', () => {
    const changed =
      'A default or the version changed. If the version in defaults-current.json has been released: raise ' +
      'CATALOG_VERSION, put the old value in OLDER_DEFAULTS and keep that file under the release\'s name. ' +
      'Then write today\'s defaults, stamped, to defaults-current.json.';
    expect(JSON.parse(JSON.stringify(stampCatalog(DEFAULT_CATALOG))), changed).toEqual(current);
  });
});

it('after 0.3.0 the long-range battery hits better, unless the player had set its chance', () => {
  const path = 'defences.longRange.weapon.hitChance.ballistic';
  expect(DEFAULT_CATALOG.defences.longRange.weapon?.hitChance.ballistic).toBe(0.95);
  for (const catalog of [v3, v3Text]) {
    expect(started(catalog).store.catalog.value.defences.longRange.weapon?.hitChance.ballistic).toBe(0.95);
    expect(started(edited(catalog, { [path]: 0.6 })).store.catalog.value).toEqual(today({ [path]: 0.6 }));
  }
});

describe.each(RELEASES)('after $release', ({ version, stored, copied, droneSpeed }) => {
  it('gives exactly today\'s defaults for its own defaults, however they were kept', () => {
    const kept = started(stored);
    expect(kept.store.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(kept.storage.map.has(STORAGE_KEYS.catalog)).toBe(false);

    const save = loaded(stored);
    expect(save.store.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(save.store.notice.value?.text).not.toBe(LOADED);
    expect(save.storage.map.has(STORAGE_KEYS.catalog)).toBe(false);

    expect(pasted(text(copied)).store.catalog.value).toEqual(DEFAULT_CATALOG);
  });

  it('keeps one edited number among the old defaults', () => {
    const changes = { 'sites.city.hp': 500 };
    const kept = started(edited(stored, changes));
    expect(kept.store.catalog.value).toEqual(today(changes));
    const rewritten = kept.storage.map.get(STORAGE_KEYS.catalog)!;
    expect(rewritten.startsWith(`{"defaultsVersion":${CATALOG_VERSION},`)).toBe(true);
    expect(harness({ storage: kept.storage }).store.catalog.value).toEqual(today(changes));

    const save = loaded(edited(stored, changes));
    expect(save.store.catalog.value).toEqual(today(changes));
    expect(save.store.notice.value?.text).toBe(LOADED);

    expect(pasted(text(edited(copied, changes))).store.catalog.value).toEqual(today(changes));
  });

  it('keeps an edited number where the default itself changed', () => {
    const chance = { 'defences.longRange.weapon.hitChance.cruise': 0.5 };
    const expected = today({ ...chance, 'launchers.drone.speed': droneSpeed.read });
    const catalog = edited(stored, { ...chance, 'launchers.drone.speed': droneSpeed.stored });
    expect(started(catalog).store.catalog.value).toEqual(expected);
    expect(loaded(catalog).store.catalog.value).toEqual(expected);
    const copy = edited(copied, { ...chance, 'launchers.drone.speed': droneSpeed.copied });
    expect(pasted(text(copy)).store.catalog.value).toEqual(expected);
  });

  it('spreads a total of missiles the player had set over the launchers', () => {
    const path = 'defences.mediumRange.weapon.ammo';
    // 4 is what a launcher holds today and 48 comes to an old default: neither is mistaken for one.
    for (const [total, each] of [[0, 0], [1, 1], [4, 1], [5, 2], [17, 5], [19, 5], [20, 5], [48, 12], [72, 18], [9999, 2500]] as const) {
      const expected = today({ [path]: each });
      expect(started(edited(stored, { [path]: total })).store.catalog.value, String(total)).toEqual(expected);
      expect(loaded(edited(stored, { [path]: total })).store.catalog.value, String(total)).toEqual(expected);
      expect(pasted(text(edited(copied, { [path]: total }))).store.catalog.value, String(total)).toEqual(expected);
    }
    // One kind's default is another kind's own number.
    const swapped = { 'defences.longRange.weapon.ammo': 8, 'defences.highAltitude.weapon.ammo': 12 };
    const spread = { 'defences.longRange.weapon.ammo': 2, 'defences.highAltitude.weapon.ammo': 3 };
    expect(started(edited(stored, swapped)).store.catalog.value).toEqual(today(spread));
  });

  it('keeps the bursts of a gun, and channels and reload times the player had set', () => {
    const changes = {
      'defences.gun.weapon.ammo': 50,
      'defences.gun.weapon.channels': 2,
      'defences.shortRange.weapon.channels': 3,
      'defences.shortRange.weapon.reloadS': 9,
    };
    expect(started(edited(stored, changes)).store.catalog.value).toEqual(today(changes));
    expect(pasted(text(edited(copied, changes))).store.catalog.value).toEqual(today(changes));
  });

  it('spreads a total once: what was read is written with the version of today', () => {
    const kept = started(edited(stored, { 'defences.longRange.weapon.ammo': 40 }));
    for (let again = 0; again < 3; again++) {
      const { store } = harness({ storage: kept.storage });
      expect(store.catalog.value).toEqual(today({ 'defences.longRange.weapon.ammo': 10 }));
      expect(pasted(store.exportCatalog()).store.catalog.value).toEqual(store.catalog.value);
    }
  });

  it('gives the oil refinery, which it did not have before 0.4.0, its default', () => {
    const refinery = { name: 'Oil refinery', hp: 90 };
    const changes = { 'sites.city.hp': 500 };
    if (version < 4) for (const data of [stored, copied]) expect(data).not.toHaveProperty('sites.refinery');
    expect(started(edited(stored, changes)).store.catalog.value.sites.refinery).toEqual(refinery);
    expect(loaded(edited(stored, changes)).store.catalog.value.sites.refinery).toEqual(refinery);
    expect(pasted(text(edited(copied, changes))).store.catalog.value.sites.refinery).toEqual(refinery);
  });

  it('keeps an edited name', () => {
    const changes = { 'defences.longRange.name': 'Old faithful' };
    expect(started(edited(stored, changes)).store.catalog.value).toEqual(today(changes));
    expect(loaded(edited(stored, changes)).store.catalog.value).toEqual(today(changes));
    expect(pasted(text(edited(copied, changes))).store.catalog.value).toEqual(today(changes));
  });

  it('keeps whichever single number was edited', () => {
    for (const field of CATALOG_FIELDS) {
      // Those before 0.4.0 had no oil refinery: see above.
      if (field.kind === 'refinery' && version < 4) continue;
      const old = getCatalogValue(stored as Catalog, field) as number | undefined;
      // 0.1.0 had no sectors, and none of them launchers.
      if (old === undefined) continue;
      const next = old + field.step <= field.max ? old + field.step : old - field.step;
      const read = readCatalog(withCatalogValue(stored as Catalog, field, next)).catalog;
      const total = field.key === 'weapon.ammo' && field.kind !== 'gun';
      const kept = total ? Math.ceil(next / 4) : next;
      expect(read, `${field.kind} ${field.key}`).toEqual(withCatalogValue(DEFAULT_CATALOG, field, kept));
    }
  });

  it('is not reported as changing the numbers when the game already has them', () => {
    const storage = new MemoryStorage();
    const first = harness({ storage });
    first.store.setCatalogValue(CATALOG_FIELDS.find((f) => f.kind === 'city' && f.key === 'hp')!, 500);
    const scenario = { version: 1, name: 'Old', seed: 1, sites: [], defences: [], launchers: [] };
    storage.map.set(STORAGE_KEYS.saves, '["Old"]');
    storage.map.set(
      STORAGE_KEYS.savePrefix + 'Old',
      JSON.stringify({ ...scenario, catalog: edited(stored, { 'sites.city.hp': 500 }) }),
    );
    const { store } = harness({ storage });
    const before = store.catalog.value;
    expect(store.loadSaved('Old')).toBe(true);
    expect(store.catalog.value).toBe(before);
    expect(store.notice.value?.text).not.toBe(LOADED);
  });
});

describe('0.1.0 numbers that 0.2.0 carried along', () => {
  const copy = {
    speedUnit: 'km/h',
    ...edited(carried, {
      'launchers.ballistic.speed': 6480,
      'launchers.cruise.speed': 864,
      'launchers.drone.speed': 198,
      'launchers.rocket.speed': 1980,
      ...Object.fromEntries(
        CATALOG_FIELDS.filter((f) => f.key === 'weapon.speed').map((f) => [
          `defences.${f.kind}.weapon.speed`,
          toDisplayValue(f, getCatalogValue(v1 as Catalog, f)),
        ]),
      ),
    }),
  };

  it('take today\'s defaults too', () => {
    expect(started(carried).store.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(loaded(carried).store.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(pasted(text(copy)).store.catalog.value).toEqual(DEFAULT_CATALOG);
  });

  it('leave an edit made in either version alone', () => {
    const changes = { 'sites.city.hp': 500, 'launchers.drone.speed': 70 };
    expect(started(edited(carried, changes)).store.catalog.value).toEqual(today(changes));
  });

  it('are not mistaken for a few old numbers put back by hand', () => {
    const changes = {
      'defences.longRange.weapon.hitChance.cruise': 0.8,
      'defences.longRange.weapon.hitChance.drone': 0.7,
      'defences.longRange.weapon.hitChance.rocket': 0.15,
    };
    expect(started(edited(v2, changes)).store.catalog.value).toEqual(today(changes));
  });
});

describe('within this version', () => {
  /** Stores, reloads, saves, loads, copies and pastes: each must give the very same numbers and names. */
  function roundTrip(storage: MemoryStorage, store: ReturnType<typeof harness>['store']): void {
    const expected = store.catalog.value;
    expect(harness({ storage }).store.catalog.value).toEqual(expected);

    expect(store.saveScenario('s')).toBe(true);
    const save = harness({ storage }).store;
    save.resetCatalog();
    expect(save.loadSaved('s')).toBe(true);
    expect(save.catalog.value).toEqual(expected);

    const copied = store.exportCatalog();
    expect(Object.keys(JSON.parse(copied) as Data)[0]).toBe('defaultsVersion');
    expect(pasted(copied).store.catalog.value).toEqual(expected);
  }

  it('keeps numbers that equal an old default', () => {
    const storage = new MemoryStorage();
    const { store } = harness({ storage });
    // All of 0.1.0's numbers, set by hand: nothing but the version tells it from one left behind.
    const fields = CATALOG_FIELDS.filter((f) => f.kind !== 'refinery' && getCatalogValue(v1 as Catalog, f) !== undefined);
    for (const field of fields) store.setCatalogValue(field, getCatalogValue(v1 as Catalog, field));
    for (const field of fields) {
      expect(getCatalogValue(store.catalog.value, field)).toBe(getCatalogValue(v1 as Catalog, field));
    }
    roundTrip(storage, store);
  });

  it('keeps every one of 100 random edits', () => {
    const storage = new MemoryStorage();
    const { store } = harness({ storage });
    const rng = mulberry32(7);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
    const kinds = (['site', 'defence', 'launcher'] as const).flatMap((group) =>
      [...new Set(CATALOG_FIELDS.filter((f) => f.group === group).map((f) => f.kind))].map((kind) => ({ group, kind })),
    );
    for (let n = 0; n < 100; n++) {
      if (rng() < 0.1) {
        const { group, kind } = pick(kinds);
        store.setCatalogName(group, kind, `${pick(['North', 'Old', 'Spare'])} ${n}`);
      } else {
        const field = pick(CATALOG_FIELDS);
        // What the player types: sometimes a number an older version had.
        let shown = field.min + (field.max - field.min) * rng() ** 4;
        if (rng() < 0.3 && field.key !== 'sectorDeg') shown = toDisplayValue(field, getCatalogValue(v1 as Catalog, field));
        else if (field.factor !== undefined) shown *= field.factor;
        store.setCatalogValue(field, typedEntry(field, String(shown))!);
      }
      roundTrip(storage, store);
    }
    expect(store.catalog.value).not.toEqual(DEFAULT_CATALOG);
  }, 60_000);
});

describe('reading a catalogue', () => {
  it('takes text typed by hand as it is', () => {
    const typed = { launchers: { drone: { speed: 55 } } };
    expect(readCatalog(typed).catalog.launchers.drone.speed).toBe(55);
    expect(readCatalog({ sectorDeg: 1, ...typed }).older).toBe(false);
  });

  it('believes the version a catalogue names', () => {
    const read = (defaultsVersion: unknown): number =>
      readCatalog({ defaultsVersion, launchers: { drone: { speed: 55 } } }).catalog.launchers.drone.speed;
    expect(read(1)).toBe(DEFAULT_CATALOG.launchers.drone.speed);
    // Not this version's default then, nor later: the player's own. Nor is it touched for an unusable version.
    for (const version of [2, 3, 99, 0, -1, 1.5, '1', null, {}]) expect(read(version), String(version)).toBe(55);
  });

  it('never throws on damaged or strange input', () => {
    const nasty = {
      get sites(): unknown {
        throw new Error('no');
      },
    };
    const inputs: unknown[] = [
      undefined, null, 0, Number.NaN, 'text', '', '{', '[]', '"text"', true, [], 10n, Symbol('x'), nasty,
      { defaultsVersion: 1 }, { defaultsVersion: 1, sites: null, defences: 'x' }, '{"defaultsVersion":1e999}',
      edited(v1, { defences: 5 }), edited(v1, { 'defences.longRange.weapon': null }),
      edited(v1, { 'launchers.drone.speed': 'fast', 'defences.gun': null }),
      edited(v2, { 'defences.longRange.weapon.hitChance': 3, speedUnit: 'mph' }),
    ];
    for (const input of inputs) {
      expect(() => readCatalog(input)).not.toThrow();
      expect(Object.keys(readCatalog(input).catalog)).toEqual(['sites', 'defences', 'launchers']);
    }
    for (const input of ['{', 'null', '7', '{"defaultsVersion":"x"}']) {
      const storage = new MemoryStorage();
      storage.map.set(STORAGE_KEYS.catalog, input);
      expect(harness({ storage }).store.catalog.value).toEqual(DEFAULT_CATALOG);
      // It is not taken for an old catalogue, so it is left where it is.
      expect(storage.map.get(STORAGE_KEYS.catalog)).toBe(input);
    }
  });
});

it('spreads only a total that is really there', () => {
  // The rest of this text takes today's four missiles on each launcher, and keeps them.
  const typed = { defaultsVersion: 4, defences: { longRange: { weapon: { ammo: 20, channels: 2 } }, shortRange: { weapon: { ammo: 'x' } } } };
  const { catalog, older } = readCatalog(typed);
  expect(older).toBe(true);
  expect(catalog).toEqual(today({ 'defences.longRange.weapon.ammo': 5 }));
  // Rounded to a whole number first, as it always was: this is the old default.
  expect(readCatalog(edited(v4, { 'defences.longRange.weapon.ammo': 12.4 })).catalog).toEqual(DEFAULT_CATALOG);
  // Written today, or typed without a version, it means each launcher.
  for (const version of [{ defaultsVersion: CATALOG_VERSION }, {}]) {
    const read = readCatalog({ ...version, defences: { longRange: { weapon: { ammo: 12 } } } }).catalog;
    expect(read.defences.longRange.weapon?.ammo).toBe(12);
  }
});

describe('the table of older defaults', () => {
  it('has a part for every older version, naming only values that the next one changed', () => {
    expect(Object.keys(OLDER_DEFAULTS).map(Number)).toEqual([...Array(CATALOG_VERSION - 1).keys()].map((n) => n + 1));
    for (const [version, table] of Object.entries(OLDER_DEFAULTS)) {
      for (const [path, old] of Object.entries(table)) {
        const now = path.split('.').reduce<unknown>((x, part) => (x as Data)[part], DEFAULT_CATALOG);
        expect(typeof now, path).toBe(typeof old);
        const later = Object.entries(OLDER_DEFAULTS).find(([v, t]) => Number(v) > Number(version) && path in t);
        expect(old, path).not.toBe(later ? later[1][path] : now);
      }
    }
  });

  it('is walked through version by version, for numbers and names', () => {
    const { name, hp } = DEFAULT_CATALOG.sites.city;
    const { damage } = DEFAULT_CATALOG.launchers.drone;
    // Made-up older defaults, none of them a number or name the game has today.
    const older = {
      1: { 'sites.city.name': 'Hamlet', 'launchers.drone.damage': 1001 },
      2: { 'sites.city.name': 'Village', 'sites.city.hp': 1002 },
    };
    const read = (held: number[], ...[city, points, hurt]: [string, number, number]): unknown[] => {
      const catalog = today({ 'sites.city.name': city, 'sites.city.hp': points, 'launchers.drone.damage': hurt });
      upgradeCatalog(catalog, held, older);
      return [catalog.sites.city.name, catalog.sites.city.hp, catalog.launchers.drone.damage];
    };
    // The damage changed after version 1 only; the hit points after version 2, so version 1 had them too.
    expect(read([1], 'Hamlet', 1002, 1001)).toEqual([name, hp, damage]);
    expect(read([2], 'Village', 1002, 1001)).toEqual([name, hp, 1001]);
    expect(read([1], 'Village', 1003, 1004)).toEqual(['Village', 1003, 1004]);
    expect(read([2], 'Hamlet', 1002.0000000001, 1001)).toEqual(['Hamlet', hp, 1001]);
    expect(read([], 'Village', 1002, 1001)).toEqual(['Village', 1002, 1001]);
  });
});
