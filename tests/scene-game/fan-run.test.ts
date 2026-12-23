/** What the map shows of the fans follows a run, forwards and back. */
import { describe, expect, it } from 'vitest';

import { fanKey, pointerDeg, ringSpecs } from '../../src/scene/game/rings';
import type { Store } from '../../src/state';
import { HOME, at, harness } from '../state/helpers';

/** A long-range battery whose first fan looks east and second north, under a slow attack. */
async function running() {
  const { store } = harness();
  const city = store.place('site', 'city', HOME)!;
  const battery = store.place('defence', 'longRange', at(3, 180))!;
  const red = store.place('launcher', 'ballistic', at(400, 90))!;
  store.addOrder(red, city);
  store.setFacing(battery, 90);
  store.setFan(battery, 2);
  store.setFacing(battery, 0);
  store.setFan(battery, 1);
  expect(await store.startRun()).toBe(true);
  return { store, battery };
}

function shown(store: Store, id: string) {
  const [scenario, catalog] = [store.scenario.peek(), store.catalog.peek()];
  const defences = store.sim.peek()!.defences;
  const rings = ringSpecs(scenario, catalog, null, 'selected', { defences, watch: true });
  return {
    key: fanKey(defences),
    pointer: pointerDeg(scenario, catalog, defences, id),
    fans: rings.map((r) => [r.fan!.number, r.fan!.look]),
  };
}

describe('the fans on the map during a run', () => {
  it('follow a change of fan, and go back with the run', async () => {
    const { store, battery } = await running();
    store.advance(2);
    const before = shown(store, battery);
    expect([before.pointer, before.fans]).toEqual([90, [[1, 'watch']]]);

    store.setFan(battery, 2);
    const changing = shown(store, battery);
    expect([changing.pointer, changing.fans]).toEqual([null, [[2, 'off']]]);
    expect(changing.key).not.toBe(before.key);
    // Time passing within the change redraws nothing.
    store.advance(5);
    expect(shown(store, battery).key).toBe(changing.key);

    store.advance(5);
    const after = shown(store, battery);
    expect([after.pointer, after.fans]).toEqual([0, [[2, 'watch']]]);
    expect(after.key).not.toBe(changing.key);

    store.seek(1);
    expect(shown(store, battery)).toEqual(before);
    // And forwards again, the change is made again.
    store.advance(3);
    expect(shown(store, battery).key).toBe(changing.key);
  });
});
