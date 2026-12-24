import { describe, expect, it } from 'vitest';

import { ENEMY_KINDS, flatTerrain } from '../../src/game';
import type { Scenario } from '../../src/game';
import { STORAGE_KEYS } from '../../src/state';
import { PREVIOUS_PLAN } from '../../src/state/stored';
import { HOME, MemoryStorage, at, duel, harness } from './helpers';
import type { Harness } from './helpers';

const units = (s: Scenario) => [s.sites, s.defences, s.launchers];
const kept = (h: Harness): Scenario => JSON.parse(h.storage.map.get(STORAGE_KEYS.plan)!) as Scenario;
const saved = (h: Harness, name: string): Scenario =>
  JSON.parse(h.storage.map.get(STORAGE_KEYS.savePrefix + name)!) as Scenario;
const again = (h: Harness): Harness => harness({ storage: h.storage });
const kinds = (s: Scenario): string[] => [...new Set(s.launchers.map((l) => l.kind))].sort();

describe('the choice of enemy weapons', () => {
  it('is all four at first and in old settings, and is kept', () => {
    const h = harness();
    expect(h.store.settings.value.enemy).toEqual(ENEMY_KINDS);
    h.store.updateSettings({ enemy: ['ballistic'] });
    expect(again(h).store.settings.value.enemy).toEqual(['ballistic']);
    h.storage.map.set(STORAGE_KEYS.settings, '{"quality":"low"}');
    expect(again(h).store.settings.value.enemy).toEqual(ENEMY_KINDS);
  });

  it.each(['[]', '["laser"]', '"ballistic"', 'null', '7', '{}'])('is never empty, also when %s was stored', (enemy) => {
    const h = harness();
    h.storage.map.set(STORAGE_KEYS.settings, `{"enemy":${enemy}}`);
    expect(again(h).store.settings.value.enemy).toEqual(ENEMY_KINDS);
  });

  it('drops what it does not know from a stored list', () => {
    const h = harness();
    h.storage.map.set(STORAGE_KEYS.settings, '{"enemy":["rocket","laser","drone","rocket"]}');
    expect(again(h).store.settings.value.enemy).toEqual(['drone', 'rocket']);
  });

  it('is what a quick start and a generated attack send', async () => {
    const { store } = harness();
    store.updateSettings({ enemy: ['ballistic'] });
    expect(await store.quickStart(HOME, 'medium', 2)).toBe(true);
    expect(kinds(store.scenario.value)).toEqual(['ballistic']);
    store.updateSettings({ enemy: ['drone', 'rocket'] });
    expect(await store.generateAttack('medium')).toBe(true);
    expect(kinds(store.scenario.value)).toEqual(['drone', 'rocket']);
    store.updateSettings({ enemy: ENEMY_KINDS });
    await store.quickStart(HOME, 'medium', 2);
    expect(kinds(store.scenario.value)).toEqual(['ballistic', 'cruise', 'drone', 'rocket']);
  }, 60_000);

  it('keeps the launchers the player placed, of any kind', async () => {
    const h = duel();
    h.store.updateSettings({ enemy: ['ballistic'] });
    expect(await h.store.generateAttack('easy')).toBe(true);
    expect(kinds(h.store.scenario.value)).toEqual(['ballistic', 'drone']);
  });

  it('is not added beyond the room there is, which the next start would drop', async () => {
    const { store } = duel();
    for (let i = 1; i < 200; i++) store.place('launcher', 'drone', at(20, i));
    const before = store.scenario.value;
    expect(await store.generateAttack('hard')).toBe(false);
    expect(store.scenario.value).toBe(before);
    expect(store.notice.value?.text).toContain('No room for more than 200 Red launchers');
  });

  it('is told when nothing of it can reach', async () => {
    const h = harness();
    const rocket = { ...h.store.catalog.value.launchers.rocket, minReachKm: 50, maxReachKm: 40 };
    h.store.catalog.value = { ...h.store.catalog.value, launchers: { ...h.store.catalog.value.launchers, rocket } };
    h.store.updateSettings({ enemy: ['rocket'] });
    expect(await h.store.quickStart(HOME, 'easy', 1)).toBe(true);
    expect(h.store.scenario.value.launchers).toEqual([]);
    expect(h.store.notice.value?.text).toContain('No enemy weapon can reach');
  });
});

describe('the plan that is kept', () => {
  it('is there again at the next start, after every change', () => {
    const h = harness();
    expect(h.storage.map.has(STORAGE_KEYS.plan)).toBe(false);
    const city = h.store.place('site', 'city', HOME)!;
    expect(kept(h).sites).toHaveLength(1);
    const long = h.store.place('defence', 'longRange', at(3, 180))!;
    h.store.setFacing(long, 33);
    h.store.setFan(long, 2);
    h.store.setDefenceMode(long, 'hold');
    const red = h.store.place('launcher', 'drone', at(20))!;
    const order = h.store.addOrder(red, city)!;
    h.store.updateOrder(red, order, { count: 4 });
    h.store.moveUnit(city, at(1));

    const next = again(h);
    expect(next.store.scenario.value).toEqual(h.store.scenario.value);
    expect(next.store.phase.value).toBe('plan');
    // New units get ids of their own.
    const added = next.store.place('site', 'power', at(5))!;
    expect([city, long, red, order]).not.toContain(added);
    next.store.removeUnit(long);
    expect(again(h).store.scenario.value.defences).toEqual([]);
  });

  it('is kept after a quick start, a generated attack, a new plan, saving and loading', async () => {
    const h = harness();
    await h.store.quickStart(HOME, 'easy', 4);
    expect(units(kept(h))).toEqual(units(h.store.scenario.value));
    await h.store.generateAttack('easy');
    expect(units(kept(h))).toEqual(units(h.store.scenario.value));
    h.store.saveScenario('Valley');
    expect(kept(h).name).toBe('Valley');
    h.store.newScenario();
    expect(kept(h).sites).toEqual([]);
    h.store.loadSaved('Valley');
    expect(kept(h).name).toBe('Valley');
    expect(kept(h).sites).toHaveLength(3);
  });

  it('is not touched by a run', async () => {
    const h = duel();
    const long = h.store.place('defence', 'longRange', at(3, 90))!;
    const before = h.storage.map.get(STORAGE_KEYS.plan);
    const plan = h.store.scenario.value;
    await h.store.startRun();
    h.store.setDefenceMode(long, 'hold');
    h.store.setFan(long, 2);
    h.store.advance(100_000);
    h.store.rewind(30);
    h.store.endRun();
    expect(h.store.scenario.value).toBe(plan);
    expect(h.storage.map.get(STORAGE_KEYS.plan)).toBe(before);
  });

  it.each([
    '{',
    '',
    'null',
    '7',
    '"plan"',
    '[]',
    '{"version":2,"sites":[],"defences":[],"launchers":[]}',
    '{"version":1,"sites":{}}',
    `${'['.repeat(100_000)}${']'.repeat(100_000)}`,
  ])('starts empty when what was kept is damaged (%#)', (text) => {
    const storage = new MemoryStorage();
    storage.map.set(STORAGE_KEYS.plan, text);
    const { store } = harness({ storage });
    expect(units(store.scenario.value)).toEqual([[], [], []]);
    expect(store.notice.value).toBeNull();
    store.place('site', 'city', HOME);
    expect(harness({ storage }).store.scenario.value.sites).toHaveLength(1);
  });

  it('keeps what is usable of a partly damaged one', () => {
    const storage = new MemoryStorage();
    const damaged = { version: 1, sites: [{ id: 'a', kind: 'city', pos: HOME }, { kind: 'moon' }], defences: [7], launchers: [] };
    storage.map.set(STORAGE_KEYS.plan, JSON.stringify(damaged));
    expect(harness({ storage }).store.scenario.value.sites).toHaveLength(1);
  });

  it('tells the player once when the device refuses to store', () => {
    const storage = new MemoryStorage();
    storage.setItem = () => {
      throw new Error('quota');
    };
    const { store } = harness({ storage });
    const city = store.place('site', 'city', HOME)!;
    expect(store.notice.value?.text).toContain('Could not save');
    const first = store.notice.value!.seq;
    for (let i = 1; i < 5; i++) store.moveUnit(city, at(i));
    store.updateSettings({ labels: false });
    store.updateSettings({ enemy: ['drone'] });
    expect(store.notice.value!.seq).toBe(first);
    // Saving by hand still says that it did not work, every time.
    store.saveScenario('a');
    expect(store.notice.value!.seq).toBeGreaterThan(first);
  });

  it('tells the player once when the storage lasts no longer than the page', () => {
    const storage = Object.assign(new MemoryStorage(), { temporary: true });
    const { store } = harness({ storage });
    expect(store.notice.value).toBeNull();
    store.place('site', 'city', HOME);
    const first = store.notice.value!;
    expect(first.text).toContain('Could not save');
    store.place('site', 'city', at(1));
    expect(store.notice.value).toBe(first);
    // Not "Saved": it will be gone.
    expect(store.saveScenario('a')).toBe(true);
    expect(store.notice.value?.text).toBe('"a" is kept only until the game closes');
  });
});

describe('the previous plan', () => {
  it('keeps a plan that a new one replaces', () => {
    const h = duel();
    const mine = h.store.scenario.value;
    h.store.newScenario();
    expect(h.store.savedNames.value).toEqual([PREVIOUS_PLAN]);
    expect(h.store.loadSaved(PREVIOUS_PLAN)).toBe(true);
    expect(units(h.store.scenario.value)).toEqual(units(mine));
    expect(h.store.scenario.value.seed).toBe(mine.seed);
  });

  it('keeps a plan that a quick start replaces, and one that loading replaces', async () => {
    const h = duel();
    h.store.saveScenario('Saved');
    const city = h.store.scenario.value.sites[0]!.id;
    h.store.moveUnit(city, at(1));
    const moved = units(h.store.scenario.value);
    await h.store.quickStart(HOME, 'easy', 1);
    expect(h.store.savedNames.value).toEqual([PREVIOUS_PLAN, 'Saved']);
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(moved);

    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(2));
    const game = units(h.store.scenario.value);
    h.store.loadSaved('Saved');
    // One place, written over.
    expect(h.store.savedNames.value).toEqual([PREVIOUS_PLAN, 'Saved']);
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(game);
  });

  it('swaps the two plans when the previous one is loaded', () => {
    const h = duel();
    const first = units(h.store.scenario.value);
    h.store.newScenario();
    h.store.place('site', 'harbour', HOME);
    const second = units(h.store.scenario.value);
    h.store.loadSaved(PREVIOUS_PLAN);
    expect(units(h.store.scenario.value)).toEqual(first);
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(second);
  });

  it('is not pushed out by quick starts the player has not changed, also in a later start', async () => {
    let h: Harness = duel();
    const mine = units(h.store.scenario.value);
    await h.store.quickStart(HOME, 'easy', 1);
    await h.store.quickStart(HOME, 'easy', 2);
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(mine);
    h = again(h);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(mine);
    // One the player has changed is a plan like any other.
    await h.store.quickStart(HOME, 'easy', 3);
    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(1));
    const changed = units(h.store.scenario.value);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(changed);
  });

  it('is not pushed out by a quick start that only got another attack', async () => {
    let h: Harness = duel();
    const mine = units(h.store.scenario.value);
    await h.store.quickStart(HOME, 'easy', 1);
    await h.store.generateAttack('hard');
    await h.store.quickStart(HOME, 'easy', 2);
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(mine);
    // Also with more than one attack, and in a later start.
    await h.store.generateAttack('easy');
    await h.store.generateAttack('medium');
    h = again(h);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(mine);
    // One in which the player has moved something stays theirs, whatever attack it gets.
    await h.store.quickStart(HOME, 'easy', 3);
    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(1));
    await h.store.generateAttack('easy');
    const changed = units(h.store.scenario.value);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(changed);
  }, 60_000);

  it('is a quick start when there is no plan of the player to keep, and gives way to one', async () => {
    const h = harness();
    await h.store.quickStart(HOME, 'easy', 1);
    await h.store.quickStart(HOME, 'easy', 2);
    const second = units(h.store.scenario.value);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(second);
    duel(h);
    const mine = units(h.store.scenario.value);
    // Loaded again it is still a quick start, and the player's plan takes its place.
    h.store.loadSaved(PREVIOUS_PLAN);
    h.store.newScenario();
    expect(units(saved(h, PREVIOUS_PLAN))).toEqual(mine);
  });

  it('is left alone when the plan has no units or is saved as it is', () => {
    const h = harness();
    h.store.newScenario();
    expect(h.store.savedNames.value).toEqual([]);
    duel(h);
    h.store.saveScenario('a');
    h.store.newScenario();
    expect(h.store.savedNames.value).toEqual(['a']);
    h.store.newScenario();
    expect(h.store.savedNames.value).toEqual(['a']);
  });

  it('is not written again for a plan that was loaded, also in a later start', async () => {
    const h = harness();
    // Fan bearings and positions that reading may change in the last digit.
    await h.store.quickStart(HOME, 'hard', 3);
    h.store.saveScenario('a');
    h.store.saveScenario('b');
    const next = again(h);
    next.store.loadSaved('a');
    again(next).store.newScenario();
    next.store.loadSaved('b');
    next.store.newScenario();
    expect(next.store.savedNames.value).toEqual(['a', 'b']);
  });

  it('keeps its own unit numbers', () => {
    const h = duel();
    h.store.saveScenario('a');
    const hp = () => h.store.catalog.value.sites.city.hp;
    const sites = h.store.catalog.value.sites;
    h.store.catalog.value = { ...h.store.catalog.value, sites: { ...sites, city: { ...sites.city, hp: 7 } } };
    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(1));
    h.store.loadSaved('a');
    expect(hp()).toBe(100);
    h.store.loadSaved(PREVIOUS_PLAN);
    expect(hp()).toBe(7);
  });

  it('keeps unit numbers changed since the plan was saved, when loading another brings its own', () => {
    const h = duel();
    h.store.saveScenario('a');
    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(1));
    h.store.saveScenario('b');
    const rename = (name: string) => h.store.setCatalogName('defence', 'gun', name);
    const name = () => h.store.catalog.value.defences.gun.name;
    const usual = name();
    rename('Mine');
    h.store.loadSaved('a');
    expect(name()).toBe(usual);
    h.store.loadSaved(PREVIOUS_PLAN);
    expect(name()).toBe('Mine');

    // Also when the same plan was saved without any numbers.
    h.store.deleteSaved(PREVIOUS_PLAN);
    const bare = STORAGE_KEYS.savePrefix + 'b';
    const { catalog: _, ...plan } = JSON.parse(h.storage.map.get(bare)!) as Record<string, unknown>;
    h.storage.map.set(bare, JSON.stringify(plan));
    h.store.loadSaved('a');
    h.store.loadSaved(PREVIOUS_PLAN);
    expect(name()).toBe('Mine');

    // Plans that were saved with numbers of their own can be changed for each other without it.
    h.store.deleteSaved(PREVIOUS_PLAN);
    h.store.saveScenario('c');
    h.store.loadSaved('a');
    h.store.loadSaved('c');
    expect(name()).toBe('Mine');
    expect(h.store.savedNames.value).toEqual(['a', 'b', 'c']);
  });

  it('has room of its own when the list is full', () => {
    const h = duel();
    for (let i = 0; i < 100; i++) h.store.saveScenario(`s${i}`);
    expect(h.store.saveScenario('one more')).toBe(false);
    h.store.moveUnit(h.store.scenario.value.sites[0]!.id, at(1));
    h.store.newScenario();
    expect(h.store.savedNames.value).toHaveLength(101);
    expect(again(h).store.savedNames.value).toEqual(h.store.savedNames.value);
    // Writing over a save of the player's own still works.
    duel(h);
    expect(h.store.saveScenario('s5')).toBe(true);
  });
});

describe('a saved plan', () => {
  it('has its counts, and none when it cannot be read', () => {
    const h = duel();
    h.store.saveScenario('a');
    expect(h.store.savedCounts('a')).toEqual({ sites: 1, defences: 1, launchers: 1 });
    h.storage.map.set(STORAGE_KEYS.savePrefix + 'a', '{');
    expect(h.store.savedCounts('a')).toBeNull();
    expect(h.store.savedCounts('nothing')).toBeNull();
  });

  it('is loaded under the name it is listed with', () => {
    const h = duel(harness({ terrain: flatTerrain(10) }));
    h.store.saveScenario('a');
    const data = { ...saved(h, 'a'), name: undefined };
    h.storage.map.set(STORAGE_KEYS.savePrefix + 'a', JSON.stringify(data));
    h.store.loadSaved('a');
    expect(h.store.scenario.value.name).toBe('a');
  });
});
