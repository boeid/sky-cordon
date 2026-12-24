/** Where the launchers of the plan's batteries stand: told once, for planning and the run alike. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CATALOG_FIELDS, flatTerrain, standPlaces } from '../../src/game';
import type { HeightField, LonLat } from '../../src/game';
import { contains } from '../../src/state';
import type { Bounds, Store } from '../../src/state';
import { HOME, MemoryStorage, at, harness } from './helpers';

/** The sea begins 300 m east of `HOME`. */
const COAST = at(0.3).lon;
const fine: HeightField = { heightAt: (lon) => (lon < COAST ? 3 : 0) };
/** What the run has: the coast is 900 m further out. */
const coarse: HeightField = { heightAt: (lon) => (lon < at(1.2).lon ? 3 : 0) };
const ring = (pos: LonLat, count = 4): LonLat[] => standPlaces(pos, count, () => true);
const shore = (pos: LonLat, count = 4): LonLat[] => standPlaces(pos, count, (p) => p.lon < COAST);

/** A store whose heights around batteries come when the test says so. */
function slow(options: Parameters<typeof harness>[0] = {}) {
  const asked: { box: Bounds; come: (heights?: HeightField) => Promise<void>; fail: () => Promise<void> }[] = [];
  const h = harness({
    ...options,
    loadHeightField: (box) => {
      if (box.north - box.south > 0.4) return Promise.resolve(coarse);
      return new Promise((resolve, reject) => {
        const after = async (): Promise<void> => {
          for (let i = 0; i < 20; i++) await Promise.resolve();
        };
        asked.push({
          box,
          come: (heights = fine) => (resolve(heights), after()),
          fail: () => (reject(new Error('offline')), after()),
        });
      });
    },
  });
  return { ...h, asked };
}

const placeOf = (store: Store, id: string) => store.stands.value.get(id);
const inRun = (store: Store, id: string): LonLat[] =>
  store.sim.value!.defences.find((d) => d.id === id)!.stands.map(({ pos }) => ({ lon: pos.lon, lat: pos.lat }));
const battery = (store: Store, pos: LonLat = HOME): string => store.place('defence', 'mediumRange', pos)!;
/** Something to run: a site, and a launcher with an order. */
function enemy(store: Store): void {
  const city = store.place('site', 'city', at(5, 270))!;
  store.addOrder(store.place('launcher', 'drone', at(30, 270))!, city);
}
function launchers(store: Store, count: number): void {
  store.setCatalogValue(CATALOG_FIELDS.find((f) => f.kind === 'mediumRange' && f.key === 'weapon.launchers')!, count);
}

describe('while planning', () => {
  it('they are known as soon as the heights around the battery are there', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    store.place('defence', 'gun', at(1));
    store.place('defence', 'radar', at(2));
    expect(placeOf(store, id)).toBeUndefined();
    expect(asked).toHaveLength(1);
    for (const p of ring(HOME)) expect(contains(asked[0]!.box, p.lon, p.lat)).toBe(true);
    await asked[0]!.come();
    expect(placeOf(store, id)).toEqual(shore(HOME));
    expect([...store.stands.value.keys()]).toEqual([id]);
  });

  it('stay the same, whatever else is done', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    await asked[0]!.come();
    const first = placeOf(store, id);
    const other = battery(store, at(3, 270));
    await asked[1]!.come(flatTerrain(10));
    store.moveUnit(other, at(4, 270));
    await asked[2]!.come(flatTerrain(10));
    store.setFacing(id, 90);
    store.removeUnit(other);
    expect(placeOf(store, id)).toBe(first);
    expect(store.stands.value.size).toBe(1);
    expect(asked).toHaveLength(3);
  });

  it('follow a battery that is moved, and are known at once where it has stood before', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    await asked[0]!.come();
    const first = placeOf(store, id);
    store.moveUnit(id, at(8, 270));
    expect(placeOf(store, id)).toBeUndefined();
    // Moved on before the heights of the second place have come.
    store.moveUnit(id, at(16, 270));
    await asked[1]!.come();
    expect(placeOf(store, id)).toBeUndefined();
    await asked[2]!.come();
    expect(placeOf(store, id)).toEqual(ring(at(16, 270)));
    store.moveUnit(id, HOME);
    expect(placeOf(store, id)).toBe(first);
    expect(asked).toHaveLength(3);
  });

  it('follow the number of launchers', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    await asked[0]!.come();
    launchers(store, 7);
    expect(placeOf(store, id)).toBeUndefined();
    await asked[1]!.come();
    expect(placeOf(store, id)).toEqual(shore(HOME, 7));
    // One alone is at the battery: nothing to ask for.
    launchers(store, 1);
    expect(placeOf(store, id)).toEqual([HOME]);
    launchers(store, 4);
    expect(placeOf(store, id)).toEqual(shore(HOME));
    expect(asked).toHaveLength(2);
  });

  it('share the heights with neighbours, and are asked for a few at a time', async () => {
    const { store, asked } = slow();
    const plan = store.scenario.value;
    const defence = (id: string, pos: LonLat) => ({ id, kind: 'mediumRange' as const, mode: 'auto' as const, pos });
    // Ten places 100 km apart, with five batteries at each.
    const list = Array.from({ length: 50 }, (_, i) => defence(`d${i}`, at((i % 5) * 3, 0, at(100 * Math.floor(i / 5), 180))));
    store.scenario.value = { ...plan, defences: list };
    expect(asked).toHaveLength(6);
    await asked[0]!.come();
    expect(store.stands.value.size).toBe(5);
    expect(asked).toHaveLength(7);
    // Those that are gone from the plan are not asked for any more.
    store.scenario.value = { ...plan, defences: list.slice(0, 15) };
    for (const load of asked.slice(1)) await load.come();
    expect(asked).toHaveLength(7);
    expect(store.stands.value.size).toBe(15);
  });

  it('are those of the plan on the screen when another one is loaded meanwhile', async () => {
    const { store, asked } = slow();
    const old = battery(store, at(200, 270));
    store.saveScenario('west');
    store.newScenario();
    battery(store);
    store.loadSaved('west');
    await asked[1]!.come();
    expect(store.stands.value.size).toBe(0);
    await asked[0]!.come();
    expect([...store.stands.value]).toEqual([[old, ring(at(200, 270))]]);
  });

  it('are worked out for the plan kept from the last time', async () => {
    const storage = new MemoryStorage();
    const id = battery(slow({ storage }).store);
    const { store, asked } = slow({ storage });
    await asked[0]!.come();
    expect(placeOf(store, id)).toEqual(shore(HOME));
  });

  it('are on the ring when there are no heights, in the run too', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    enemy(store);
    await asked[0]!.fail();
    expect(placeOf(store, id)).toEqual(ring(HOME));
    expect(await store.startRun()).toBe(true);
    expect(inRun(store, id)).toEqual(ring(HOME));
  });
});

describe('a run', () => {
  afterEach(() => vi.useRealTimers());

  it('takes them as they were, and so does the next one', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    enemy(store);
    await asked[0]!.come();
    const planned = placeOf(store, id);
    expect(planned).not.toEqual(ring(HOME));
    for (let i = 0; i < 2; i++) {
      expect(await store.startRun()).toBe(true);
      expect(inRun(store, id)).toEqual(planned);
      store.advance(20);
      store.seek(5);
      expect(inRun(store, id)).toEqual(planned);
      store.endRun();
      expect(placeOf(store, id)).toBe(planned);
    }
  });

  it('waits for them', async () => {
    const { store, asked } = slow();
    const id = battery(store);
    enemy(store);
    const started = store.startRun();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.phase.value).toBe('plan');
    // Moved while the heights were loading: those of the new place are waited for as well.
    store.moveUnit(id, at(0.1));
    await asked[0]!.come();
    expect(store.phase.value).toBe('plan');
    await asked[1]!.come();
    expect(await started).toBe(true);
    expect(inRun(store, id)).toEqual(shore(at(0.1)));
    expect(placeOf(store, id)).toEqual(shore(at(0.1)));
  });

  it('does not wait for the heights around a battery that is gone', async () => {
    const { store, asked } = slow();
    const gone = battery(store, at(200, 270));
    enemy(store);
    const id = battery(store);
    store.removeUnit(gone);
    await asked[1]!.come();
    let started = false;
    void store.startRun().then((ok) => (started = ok));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(true);
    expect(inRun(store, id)).toEqual(shore(HOME));
  });

  it('does not wait for long: its own heights tell them then, for good', async () => {
    vi.useFakeTimers();
    const { store, asked } = slow();
    const id = battery(store);
    enemy(store);
    const started = store.startRun();
    await vi.advanceTimersByTimeAsync(2900);
    expect(store.phase.value).toBe('plan');
    await vi.advanceTimersByTimeAsync(200);
    expect(await started).toBe(true);
    const places = placeOf(store, id);
    expect(places).toEqual(standPlaces(HOME, 4, (p) => coarse.heightAt(p.lon, p.lat) > 0));
    expect(inRun(store, id)).toEqual(places);
    await asked[0]!.come();
    store.endRun();
    expect(placeOf(store, id)).toBe(places);
  });
});
