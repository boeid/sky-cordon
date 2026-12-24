/** What is selected in the air, through the end of a run and going back in time. */
import { describe, expect, it } from 'vitest';

import { at, duel, harness, HOME } from './helpers';

/** A run of the duel, played until something flies for Blue. */
async function firing() {
  const made = duel();
  const { store } = made;
  await store.startRun();
  while (store.sim.value!.interceptors.length === 0 && store.phase.value === 'run') store.advance(0.5);
  const shot = store.sim.value!.interceptors[0]!;
  const chosen = { type: 'interceptor', id: shot.id } as const;
  const inTheAir = (): boolean => store.sim.value!.interceptors.some((i) => i.id === chosen.id);
  return { ...made, chosen, inTheAir };
}

describe('a selected interceptor', () => {
  it('is let go of when the report comes up and when the run ends', async () => {
    const { store, chosen } = await firing();
    store.select(chosen);
    store.advance(10_000);
    expect(store.phase.value).toBe('report');
    expect(store.selection.value).toBeNull();

    await store.startRun();
    store.select(chosen);
    store.setCameraMode('follow');
    store.endRun();
    expect(store.selection.value).toBeNull();
    expect(store.cameraMode.value).toBe('free');
  });

  it('stays selected through going back before its launch, and is there again when played', async () => {
    const { store, chosen, inTheAir } = await firing();
    store.select(chosen);
    const launched = store.sim.value!.time;
    store.seek(0);
    expect(inTheAir()).toBe(false);
    expect(store.selection.value).toEqual(chosen);
    store.advance(launched);
    expect(inTheAir()).toBe(true);
  });

  it('is let go of when a new order takes another course before its launch', async () => {
    const { store, chosen, battery, inTheAir } = await firing();
    store.select(chosen);
    // An order while it is up changes nothing about which one it is, also after going back a little.
    store.advance(2);
    store.rewind(1);
    expect(inTheAir()).toBe(true);
    const reached = store.reached.value;
    store.setDefenceMode(battery, 'hold');
    expect(store.reached.value).toBeLessThan(reached);
    expect(store.selection.value).toEqual(chosen);

    store.seek(0);
    expect(inTheAir()).toBe(false);
    store.setDefenceMode(battery, 'hold');
    expect(store.selection.value).toBeNull();
  });

  it('is left alone by an order that changes nothing', async () => {
    const { store, chosen, battery } = await firing();
    store.select(chosen);
    store.seek(0);
    store.setDefenceMode(battery, 'auto');
    expect(store.selection.value).toEqual(chosen);
  });
});

describe('a selected threat', () => {
  /** The second drone of the duel, which comes after the first shot and so after its number. */
  async function secondDrone() {
    const made = duel();
    const { store, city } = made;
    const late = store.place('launcher', 'drone', at(22, 0))!;
    store.updateOrder(late, store.addOrder(late, city)!, { startTime: 60, count: 1 });
    await store.startRun();
    store.advance(6);
    const drone = store.sim.value!.threats[1]!;
    expect(drone.launcherId).toBe(made.red);
    const chosen = { type: 'threat', id: drone.id } as const;
    store.select(chosen);
    return { ...made, late, chosen };
  }

  it('is let go of when a new order takes another course before its launch', async () => {
    const { store, chosen, battery, late } = await secondDrone();
    store.seek(0);
    expect(store.selection.value).toEqual(chosen);
    store.setDefenceMode(battery, 'hold');
    expect(store.selection.value).toBeNull();
    // Without the shots in between, its number goes to the drone of the other launcher.
    store.advance(61);
    expect(store.sim.value!.threats.find((t) => t.id === chosen.id)?.launcherId).toBe(late);
  });

  it('stays selected through an order while it is in the air', async () => {
    const { store, chosen, battery } = await secondDrone();
    store.advance(2);
    store.rewind(1);
    expect(store.sim.value!.threats.some((t) => t.id === chosen.id)).toBe(true);
    const reached = store.reached.value;
    store.setDefenceMode(battery, 'hold');
    expect(store.reached.value).toBeLessThan(reached);
    expect(store.selection.value).toEqual(chosen);
  });
});

describe('an oil refinery', () => {
  it('is placed, saved and loaded like any other site', () => {
    const { store } = harness();
    const id = store.place('site', 'refinery', HOME)!;
    store.place('site', 'city', at(3));
    expect(store.saveScenario('Works')).toBe(true);
    store.newScenario();
    expect(store.loadSaved('Works')).toBe(true);
    expect(store.scenario.value.sites.map((s) => [s.id, s.kind])).toContainEqual([id, 'refinery']);
  });
});
