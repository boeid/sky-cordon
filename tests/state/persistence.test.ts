import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, getCatalogValue } from '../../src/game';
import type { CatalogField } from '../../src/game';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../src/state';
import { HOME, MemoryStorage, duel, harness } from './helpers';

const field = (kind: string, key: string): CatalogField =>
  CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;

const cityHp = field('city', 'hp');

describe('catalogue', () => {
  it('edits, persists and resets numbers and names', () => {
    const storage = new MemoryStorage();
    const { store } = harness({ storage });
    expect(storage.map.size).toBe(0);
    store.setCatalogValue(cityHp, 250);
    store.setCatalogValue(cityHp, Number.NaN);
    store.setCatalogValue({ ...cityHp, key: 'nothing' }, 1);
    store.setCatalogName('site', 'city', '  Harbour town with a very long name  ');
    expect(getCatalogValue(store.catalog.value, cityHp)).toBe(250);
    expect(store.catalog.value.sites.city.name).toBe('Harbour town with a very');
    expect(DEFAULT_CATALOG.sites.city.hp).toBe(100);

    const again = harness({ storage }).store;
    expect(again.catalog.value).toEqual(store.catalog.value);
    again.resetCatalog();
    expect(again.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(storage.map.has(STORAGE_KEYS.catalog)).toBe(false);
  });

  it('exports and imports', () => {
    const { store } = harness();
    store.setCatalogValue(cityHp, 321);
    const text = store.exportCatalog();
    store.resetCatalog();
    expect(store.importCatalog(text)).toEqual([]);
    expect(store.catalog.value.sites.city.hp).toBe(321);
    expect(store.importCatalog('{"sites":{"city":{"hp":-5}}}')).toHaveLength(1);
    expect(store.catalog.value.sites.city.hp).toBe(1);
  });

  it.each(['', '{"sites":', 'null', '[1,2]', '"text"', '{"hello":1}', 'x'.repeat(300_000)])(
    'leaves the numbers alone when damaged text is imported (%#)',
    (text) => {
      const { store } = harness();
      store.setCatalogValue(cityHp, 321);
      const before = store.catalog.value;
      expect(store.importCatalog(text)).toHaveLength(1);
      expect(store.catalog.value).toBe(before);
    },
  );
});

describe('settings', () => {
  it('persist, however they are changed', () => {
    const storage = new MemoryStorage();
    const { store } = harness({ storage });
    expect(store.settings.value).toEqual(DEFAULT_SETTINGS);
    store.updateSettings({ quality: 'low', sound: false });
    expect(harness({ storage }).store.settings.value).toEqual({ ...DEFAULT_SETTINGS, quality: 'low', sound: false });
    store.settings.value = { ...store.settings.value, ranges: 'all' };
    expect(harness({ storage }).store.settings.value.ranges).toBe('all');
  });

  it('keep the panels as the player left them, open in settings stored before', () => {
    const storage = new MemoryStorage();
    storage.map.set(STORAGE_KEYS.settings, '{"quality":"low"}');
    const { store } = harness({ storage });
    expect(store.settings.value).toMatchObject({ inspectorOpen: true, paletteOpen: true, coachDone: false });
    store.updateSettings({ inspectorOpen: false, coachDone: true });
    store.updateSettings({ paletteOpen: false });
    expect(harness({ storage }).store.settings.value).toMatchObject({
      inspectorOpen: false,
      paletteOpen: false,
      coachDone: true,
    });
    storage.map.set(STORAGE_KEYS.settings, '{"inspectorOpen":"no","paletteOpen":0,"coachDone":1}');
    expect(harness({ storage }).store.settings.value).toEqual(DEFAULT_SETTINGS);
  });

  it('use sharp online imagery unless the player says not', () => {
    const storage = new MemoryStorage();
    expect(harness({ storage }).store.settings.value.onlineImagery).toBe(true);
    // Settings stored before there was such a choice.
    storage.map.set(STORAGE_KEYS.settings, '{"quality":"low","sound":false,"labels":false,"ranges":"all"}');
    const { store } = harness({ storage });
    expect(store.settings.value).toEqual({
      quality: 'low',
      sound: false,
      labels: false,
      ranges: 'all',
      onlineImagery: true,
      enemy: ['ballistic', 'cruise', 'drone', 'rocket'],
      inspectorOpen: true,
      paletteOpen: true,
      coachDone: false,
    });
    store.updateSettings({ onlineImagery: false });
    expect(harness({ storage }).store.settings.value.onlineImagery).toBe(false);
    store.updateSettings({ sound: true });
    expect(store.settings.value.onlineImagery).toBe(false);
    storage.map.set(STORAGE_KEYS.settings, '{"onlineImagery":"no"}');
    expect(harness({ storage }).store.settings.value.onlineImagery).toBe(true);
  });
});

describe('saved scenarios', () => {
  it('make a round trip with their catalogue', () => {
    const storage = new MemoryStorage();
    const first = duel(harness({ storage }));
    first.store.setCatalogValue(cityHp, 444);
    expect(first.store.saveScenario('  Valley  ')).toBe(true);
    expect(first.store.savedNames.value).toEqual(['Valley']);
    expect(first.store.scenario.value.name).toBe('Valley');
    const saved = first.store.scenario.value;

    const second = harness({ storage }).store;
    second.resetCatalog();
    expect(second.savedNames.value).toEqual(['Valley']);
    expect(second.loadSaved('Valley')).toBe(true);
    expect(second.scenario.value).toEqual(saved);
    expect(second.scenario.value).not.toHaveProperty('catalog');
    expect(second.catalog.value.sites.city.hp).toBe(444);
    expect(second.cameraCommand.value?.type).toBe('fitScenario');

    const id = second.place('site', 'power', HOME)!;
    expect(saved.sites.map((s) => s.id)).not.toContain(id);

    second.deleteSaved('Valley');
    expect(second.savedNames.value).toEqual([]);
    expect(harness({ storage }).store.savedNames.value).toEqual([]);
    expect(second.loadSaved('Valley')).toBe(false);
  });

  it('overwrite a save of the same name and refuse an empty one', () => {
    const { store } = duel();
    store.saveScenario('a');
    store.saveScenario('a');
    expect(store.savedNames.value).toEqual(['a']);
    expect(store.saveScenario('   ')).toBe(false);
  });
});

describe('bad stored data', () => {
  it('never throws', () => {
    const storage = new MemoryStorage();
    storage.map.set(STORAGE_KEYS.catalog, '{not json');
    storage.map.set(STORAGE_KEYS.settings, '{"quality":"ultra","sound":"yes"}');
    storage.map.set(STORAGE_KEYS.saves, '{"not":"a list"}');
    const { store } = harness({ storage });
    expect(store.catalog.value).toEqual(DEFAULT_CATALOG);
    expect(store.settings.value).toEqual(DEFAULT_SETTINGS);
    expect(store.savedNames.value).toEqual([]);
  });

  it.each(['{', 'null', '7', '{"version":2}', '{"version":1,"sites":{}}'])('refuses a broken save %s', (text) => {
    const storage = new MemoryStorage();
    storage.map.set(STORAGE_KEYS.saves, '["x"]');
    storage.map.set(STORAGE_KEYS.savePrefix + 'x', text);
    const { store } = harness({ storage });
    const before = store.scenario.value;
    expect(store.loadSaved('x')).toBe(false);
    expect(store.scenario.value).toBe(before);
    expect(store.notice.value?.text).toContain('cannot be read');
  });

  it('keeps what is usable in a damaged save', () => {
    const storage = new MemoryStorage();
    const damaged = {
      version: 1,
      seed: 'x',
      sites: [{ id: 'a', kind: 'city', pos: HOME }, { id: 'a', kind: 'city', pos: HOME }, null, { id: 'b', kind: 'moon' }],
      defences: [{ id: 'c', kind: 'gun', pos: { lon: 500, lat: 1 }, mode: 'wild' }],
      launchers: [
        {
          id: 'd',
          kind: 'drone',
          pos: HOME,
          orders: [
            { id: 'e', targetId: 'a', count: -4, startTime: 'soon', waypoints: [{ lon: 1 }, HOME] },
            { id: 'f', targetId: 'gone' },
          ],
        },
      ],
      catalog: 'rubbish',
    };
    storage.map.set(STORAGE_KEYS.saves, '["x"]');
    storage.map.set(STORAGE_KEYS.savePrefix + 'x', JSON.stringify(damaged));
    const { store } = harness({ storage });
    expect(store.loadSaved('x')).toBe(true);
    expect(store.scenario.value.sites).toHaveLength(1);
    expect(store.scenario.value.defences[0]).toMatchObject({ pos: { lon: 140, lat: 1 }, mode: 'auto' });
    expect(store.scenario.value.launchers[0]!.orders).toEqual([
      { id: 'e', targetId: 'a', count: 1, startTime: 0, interval: 5, waypoints: [HOME] },
    ]);
    expect(store.notice.value?.text).toContain('left out');
  });

  it('copes with storage that throws', () => {
    const refuse = (): never => {
      throw new Error('quota');
    };
    const storage = new MemoryStorage();
    storage.getItem = refuse;
    storage.setItem = refuse;
    storage.removeItem = refuse;
    const { store } = duel(harness({ storage }));
    store.setCatalogValue(cityHp, 5);
    expect(store.notice.value?.text).toContain('Could not save');
    store.updateSettings({ labels: false });
    expect(store.saveScenario('a')).toBe(false);
    expect(store.loadSaved('a')).toBe(false);
  });
});
