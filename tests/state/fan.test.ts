import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, bearing, toKmh } from '../../src/game';
import type { SimEvent } from '../../src/game';
import { STORAGE_KEYS, sanitizeScenario } from '../../src/state';
import type { Store } from '../../src/state';
import { HOME, MemoryStorage, at, harness } from './helpers';

const field = (kind: string, key: string) => CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;
const unit = (store: Store, id: string) => store.scenario.value.defences.find((d) => d.id === id)!;
/** Lets a coverage request finish. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A city with a long-range battery south of it. */
function fan() {
  const h = harness();
  const city = h.store.place('site', 'city', HOME)!;
  const battery = h.store.place('defence', 'longRange', at(3, 180))!;
  return { ...h, city, battery };
}

describe('placing a fan defence', () => {
  it('faces it away from the sites when there is no Red', () => {
    const { store, battery } = fan();
    expect(unit(store, battery).facingDeg).toBeCloseTo(180, 3);
  });

  it('faces it towards the middle of the Red launchers', () => {
    const { store } = fan();
    store.place('launcher', 'ballistic', at(300, 90));
    const high = store.place('defence', 'highAltitude', HOME)!;
    expect(unit(store, high).facingDeg).toBeCloseTo(90, 3);
  });

  it('faces it north when there is nothing else', () => {
    const { store } = harness();
    const id = store.place('defence', 'longRange', HOME)!;
    expect(unit(store, id).facingDeg).toBe(0);
  });

  it('gives no facing to a unit that sees all round', () => {
    const { store } = fan();
    for (const kind of ['radar', 'mediumRange', 'shortRange', 'gun'] as const) {
      const id = store.place('defence', kind, at(1))!;
      expect(unit(store, id)).not.toHaveProperty('facingDeg');
    }
  });

  it('goes by the catalogue in use', () => {
    const { store } = fan();
    store.setCatalogValue(field('radar', 'sectorDeg'), 90);
    store.setCatalogValue(field('longRange', 'sectorDeg'), 360);
    expect(unit(store, store.place('defence', 'radar', at(2, 0))!).facingDeg).toBeCloseTo(0, 3);
    expect(unit(store, store.place('defence', 'longRange', at(2, 0))!)).not.toHaveProperty('facingDeg');
  });
});

describe('setFacing', () => {
  it('turns the unit, bringing the angle into 0..360 and replacing the scenario', () => {
    const { store, battery } = fan();
    const before = store.scenario.value;
    expect(store.setFacing(battery, -90)).toBe(true);
    expect(unit(store, battery).facingDeg).toBe(270);
    expect(store.scenario.value).not.toBe(before);
    expect(store.setFacing(battery, 725)).toBe(true);
    expect(unit(store, battery).facingDeg).toBe(5);
    expect(store.setFacing(battery, 360)).toBe(true);
    expect(unit(store, battery).facingDeg).toBe(0);
  });

  it('refuses a unit that is not there and an angle that is not a number', () => {
    const { store, city, battery } = fan();
    const before = store.scenario.value;
    expect(store.setFacing('nothing', 10)).toBe(false);
    expect(store.setFacing(city, 10)).toBe(false);
    expect(store.setFacing(battery, Number.NaN)).toBe(false);
    expect(store.scenario.value).toBe(before);
  });

  it('works only while planning', async () => {
    const { store, city, battery } = fan();
    const red = store.place('launcher', 'ballistic', at(300))!;
    store.addOrder(red, city);
    expect(await store.startRun()).toBe(true);
    const before = store.scenario.value;
    expect(store.setFacing(battery, 45)).toBe(false);
    expect(store.notice.value?.text).toBe('Stop the run before editing');
    store.advance(10_000);
    expect(store.phase.value).toBe('report');
    expect(store.setFacing(battery, 45)).toBe(false);
    expect(store.scenario.value).toBe(before);
    store.endRun();
    expect(store.setFacing(battery, 45)).toBe(true);
  });

  it('disarms the face tool when its unit is removed', () => {
    const { store, battery } = fan();
    store.setTool({ type: 'face', id: battery });
    store.removeUnit(battery);
    expect(store.tool.value).toEqual({ type: 'none' });
  });

  /** The bearings of the two ends of the arc on display. */
  const edges = (store: Store): number[] => {
    const outline = store.coverage.value!.outline;
    const here = outline[0]!;
    return [bearing(here, outline[1]!), bearing(here, outline.at(-2)!)];
  };

  it('redraws the coverage on display, and only that unit its own', async () => {
    const { store, battery, loads } = fan();
    store.setFacing(battery, 90);
    await store.showCoverage(battery, 1000);
    expect(store.coverage.value!.outline[0]).toEqual(store.coverage.value!.outline.at(-1));
    expect(edges(store)[0]).toBeCloseTo(30, 3);
    expect(edges(store)[1]).toBeCloseTo(150, 3);
    store.setFacing(battery, 270);
    await settle();
    expect(store.coverage.value).toMatchObject({ defenceId: battery, heightM: 1000 });
    expect(edges(store)[0]).toBeCloseTo(210, 3);
    expect(edges(store)[1]).toBeCloseTo(330, 3);
    const other = store.place('defence', 'highAltitude', HOME)!;
    const loaded = loads.length;
    const shown = store.coverage.value;
    store.setFacing(other, 10);
    await settle();
    expect(loads).toHaveLength(loaded);
    expect(store.coverage.value).toBe(shown);
  });

  it('turns a coverage that is still being worked out', async () => {
    const { store, battery } = fan();
    const waiting = store.showCoverage(battery, 1000);
    store.setFacing(battery, 90);
    await waiting;
    await settle();
    expect(edges(store)[0]).toBeCloseTo(30, 3);
    expect(store.busy.value).toBeNull();
  });

  it('does not bring back a coverage that was hidden', async () => {
    const { store, battery } = fan();
    await store.showCoverage(battery, 1000);
    store.hideCoverage();
    store.setFacing(battery, 90);
    await settle();
    expect(store.coverage.value).toBeNull();
  });
});

describe('quick start and saved scenarios', () => {
  it('turns every fan of the ready-made defence', async () => {
    const { store } = harness();
    expect(await store.quickStart(HOME, 'medium', 3)).toBe(true);
    const turned = store.scenario.value.defences.filter((d) => d.facingDeg !== undefined);
    expect(turned.map((d) => d.kind)).toEqual(['longRange', 'highAltitude']);
  });

  it('keeps the facing through saving and loading', () => {
    const { store, storage, battery } = fan();
    store.setFacing(battery, 123.5);
    expect(store.saveScenario('turned')).toBe(true);
    const again = harness({ storage }).store;
    expect(again.loadSaved('turned')).toBe(true);
    expect(unit(again, battery).facingDeg).toBe(123.5);
  });

  it('loads old saves and tidies odd facings', () => {
    const one = (facingDeg?: unknown) => {
      const d = { id: 'd', kind: 'longRange', pos: HOME, mode: 'auto', ...(facingDeg !== undefined && { facingDeg }) };
      const raw = { version: 1, name: 'x', seed: 1, sites: [], defences: [d], launchers: [] };
      return sanitizeScenario(raw)!.scenario.defences[0]!;
    };
    expect(one()).toEqual({ id: 'd', kind: 'longRange', pos: HOME, mode: 'auto' });
    expect(one('east')).not.toHaveProperty('facingDeg');
    expect(one(null)).not.toHaveProperty('facingDeg');
    expect(one(-30).facingDeg).toBe(330);
  });

  it('loads a catalogue stored before there were sectors', () => {
    const storage = new MemoryStorage();
    storage.map.set(STORAGE_KEYS.catalog, '{"defences":{"longRange":{"weapon":{"hitChance":{"drone":0.7}}}}}');
    const { store } = harness({ storage });
    expect(store.catalog.value.defences.longRange.sectorDeg).toBe(120);
    expect(store.catalog.value.defences.longRange.weapon?.hitChance.drone).toBe(0.7);
  });
});

describe('speeds typed in km/h', () => {
  it('read back the same after being stored, saved and copied as text', () => {
    const speed = field('cruise', 'speed');
    for (const kmh of [10, 198, 870, 6480, 36_000]) {
      const storage = new MemoryStorage();
      const { store } = harness({ storage });
      store.setCatalogValue(speed, kmh / 3.6);
      store.saveScenario('s');
      const again = harness({ storage }).store;
      expect(toKmh(again.catalog.value.launchers.cruise.speed)).toBe(kmh);
      again.resetCatalog();
      again.loadSaved('s');
      expect(toKmh(again.catalog.value.launchers.cruise.speed)).toBe(kmh);
      const text = again.exportCatalog();
      expect(text).toContain('"speedUnit": "km/h"');
      again.resetCatalog();
      expect(again.importCatalog(text)).toEqual([]);
      expect(toKmh(again.catalog.value.launchers.cruise.speed)).toBe(kmh);
    }
  });
});

describe('rewind with a fan', () => {
  it('replays exactly what it saw the first time', async () => {
    const { store, city, battery } = fan();
    store.setFacing(battery, 100);
    for (const from of [90, 200]) {
      const red = store.place('launcher', 'ballistic', at(300, from))!;
      store.addOrder(red, city);
    }
    expect(await store.startRun()).toBe(true);
    const seen: SimEvent[] = [];
    store.onEvents((batch) => seen.push(...batch));
    store.advance(60);
    const half = seen.length;
    store.advance(10_000);
    const rest = seen.slice(half);
    store.seek(60);
    seen.length = 0;
    store.advance(10_000);
    expect(seen).toEqual(rest);
    expect(unit(store, battery).facingDeg).toBe(100);
  });
});

describe('the two fans of a unit', () => {
  it('look opposite ways when it is placed', () => {
    const { store, battery } = fan();
    const { facingDeg, facing2Deg } = unit(store, battery);
    expect(facingDeg).toBeCloseTo(180, 3);
    expect(facing2Deg).toBeCloseTo(0, 3);
    expect(unit(store, battery).fan).toBeUndefined();
  });

  it('are chosen and pointed one by one while planning', () => {
    const { store, battery } = fan();
    store.setFacing(battery, 90);
    store.setFan(battery, 2);
    store.setFacing(battery, 200);
    expect(unit(store, battery)).toMatchObject({ facingDeg: 90, fan: 2 });
    expect(unit(store, battery).facing2Deg).toBe(200);
    store.setFan(battery, 1);
    store.setFacing(battery, 100);
    expect(unit(store, battery)).toMatchObject({ facingDeg: 100, facing2Deg: 200, fan: 1 });
  });

  it('leave a unit of an old save looking the other way when its first fan is turned', () => {
    const { store, storage } = fan();
    const old = { version: 1, name: 'old', seed: 1, sites: [], launchers: [], defences: [{ id: 'd', kind: 'longRange', pos: HOME, mode: 'auto', facingDeg: 30 }] };
    storage.map.set(`${STORAGE_KEYS.savePrefix}old`, JSON.stringify(old));
    store.loadSaved('old');
    store.setFacing('d', 90);
    expect(unit(store, 'd')).toMatchObject({ facingDeg: 90, facing2Deg: 210 });
  });

  it('cannot be chosen for a unit that sees all round, or as a third one', () => {
    const { store, battery } = fan();
    const radar = store.place('defence', 'radar', at(2))!;
    const before = store.scenario.value;
    store.setFan(radar, 2);
    store.setFan('nobody', 2);
    store.setFan(battery, 1);
    store.setFan(battery, 3 as 2);
    expect(store.scenario.value).toBe(before);
  });

  it('are kept through saving and loading, and odd values are dropped', () => {
    const { store, storage, battery } = fan();
    store.setFacing(battery, 12);
    store.setFan(battery, 2);
    store.setFacing(battery, 34);
    store.saveScenario('two');
    const again = harness({ storage }).store;
    again.loadSaved('two');
    expect(unit(again, battery)).toMatchObject({ facingDeg: 12, facing2Deg: 34, fan: 2 });
    const odd = (more: object) =>
      sanitizeScenario({ version: 1, name: 'x', seed: 1, sites: [], launchers: [], defences: [{ id: 'd', kind: 'longRange', pos: HOME, mode: 'auto', ...more }] })!
        .scenario.defences[0]!;
    for (const more of [{ fan: 3 }, { fan: '2' }, { fan: 1 }, { facing2Deg: 'west' }]) {
      expect(odd(more)).toEqual({ id: 'd', kind: 'longRange', pos: HOME, mode: 'auto' });
    }
    expect(odd({ facing2Deg: -10 }).facing2Deg).toBe(350);
  });

  it('take the coverage on display along', async () => {
    const { store, battery } = fan();
    store.setFacing(battery, 90);
    const middle = (): number => {
      const { outline } = store.coverage.value!;
      return (bearing(outline[0]!, outline[1]!) + 60) % 360;
    };
    await store.showCoverage(battery, 1000);
    expect(middle()).toBeCloseTo(90, 3);
    store.setFan(battery, 2);
    await settle();
    expect(middle()).toBeCloseTo(0, 3);
  });
});

describe('changing fans during a run', () => {
  /** Missiles from the west, and a battery whose first fan looks east and the second west. */
  async function wrongWay() {
    const h = fan();
    const { store, city, battery } = h;
    store.setFacing(battery, 90);
    store.setFan(battery, 2);
    store.setFacing(battery, 270);
    store.setFan(battery, 1);
    const red = store.place('launcher', 'ballistic', at(300, 270))!;
    store.addOrder(red, city);
    expect(await store.startRun()).toBe(true);
    const seen: SimEvent[] = [];
    store.onEvents((batch) => seen.push(...batch));
    const live = () => store.sim.value!.defences.find((d) => d.id === battery)!;
    return { ...h, seen, live };
  }
  const fired = (events: readonly SimEvent[]) => events.filter((e) => e.type === 'interceptorLaunched').length;

  it('is an order like any other: it starts at once, is over after ten seconds and leaves the plan alone', async () => {
    const { store, battery, live, seen } = await wrongWay();
    store.advance(30);
    store.setFan(battery, 2);
    expect(live()).toMatchObject({ fan: 2, switching: 10 });
    store.advance(10);
    expect(live()).toMatchObject({ fan: 2, switching: 0 });
    store.advance(10_000);
    expect(fired(seen)).toBeGreaterThan(0);
    store.endRun();
    expect(unit(store, battery).fan).toBe(1);
  });

  it('is done again at its time when the run is played again from before it', async () => {
    const { store, battery, live, seen } = await wrongWay();
    store.advance(30);
    store.setFan(battery, 2);
    store.advance(10_000);
    const shots = fired(seen);
    expect(shots).toBeGreaterThan(0);
    store.seek(20);
    expect(live()).toMatchObject({ fan: 1, switching: 0 });
    store.seek(34);
    expect(live().fan).toBe(2);
    expect(live().switching).toBeCloseTo(6, 9);
    store.seek(0);
    seen.length = 0;
    store.advance(10_000);
    expect(fired(seen)).toBe(shots);
  });

  it('cuts off what had been played later only when it changes something', async () => {
    const { store, battery } = await wrongWay();
    store.advance(60);
    store.seek(30);
    store.setFan(battery, 1);
    expect(store.reached.value).toBe(60);
    store.setFan(battery, 2);
    expect(store.reached.value).toBe(30);
  });

  it('turns the coverage on display, also when the run is taken back', async () => {
    const { store, battery } = await wrongWay();
    await store.showCoverage(battery, 1000);
    const middle = (): number => {
      const { outline } = store.coverage.value!;
      return (bearing(outline[0]!, outline[1]!) + 60) % 360;
    };
    expect(middle()).toBeCloseTo(90, 3);
    store.advance(5);
    store.setFan(battery, 2);
    await settle();
    expect(middle()).toBeCloseTo(270, 3);
    store.seek(1);
    await settle();
    expect(middle()).toBeCloseTo(90, 3);
  });
});
