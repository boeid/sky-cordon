import { describe, expect, it } from 'vitest';

import { validateScenario } from '../../src/game';
import { HOME, at, duel, harness } from './helpers';

describe('editing', () => {
  it('starts with an empty plan', () => {
    const { store } = harness();
    expect(store.phase.value).toBe('plan');
    expect(store.scenario.value).toMatchObject({ version: 1, sites: [], defences: [], launchers: [] });
    expect(store.sim.value).toBeNull();
    expect(store.busy.value).toBeNull();
    expect(store.notice.value).toBeNull();
  });

  it('places units with short unique ids and replaces the scenario each time', () => {
    const { store } = harness();
    const empty = store.scenario.value;
    const city = store.place('site', 'city', HOME)!;
    const gun = store.place('defence', 'gun', at(1))!;
    const red = store.place('launcher', 'cruise', at(200))!;
    expect(store.scenario.value).not.toBe(empty);
    expect(empty.sites).toHaveLength(0);
    expect(new Set([city, gun, red]).size).toBe(3);
    expect(Math.max(city.length, gun.length, red.length)).toBeLessThan(5);
    expect(store.scenario.value.defences[0]).toEqual({ id: gun, kind: 'gun', pos: at(1), mode: 'auto' });
    expect(store.scenario.value.launchers[0]).toMatchObject({ id: red, orders: [] });
    expect(store.selection.value).toEqual({ type: 'launcher', id: red });
    expect(validateScenario(store.scenario.value)).toEqual([]);
  });

  it('never hands out an id twice', () => {
    const { store } = harness();
    const first = store.place('site', 'city', HOME)!;
    store.removeUnit(first);
    expect(store.place('site', 'city', HOME)).not.toBe(first);
  });

  it('refuses a kind that does not belong to the group, and a bad position', () => {
    const { store } = harness();
    expect(store.place('site', 'gun', HOME)).toBeNull();
    expect(store.place('defence', 'toString' as never, HOME)).toBeNull();
    expect(store.place('site', 'city', { lon: Number.NaN, lat: 0 })).toBeNull();
    expect(store.place('site', 'city', { lon: 0, lat: 91 })).toBeNull();
    expect(store.scenario.value.sites).toHaveLength(0);
  });

  it('moves a unit, keeping its id', () => {
    const { store, city, battery } = duel();
    const before = store.scenario.value;
    expect(store.moveUnit(battery, at(3, 0))).toBe(true);
    expect(store.scenario.value.defences[0]).toMatchObject({ id: battery, pos: at(3, 0) });
    expect(store.scenario.value.sites).toBe(before.sites);
    expect(before.defences[0]!.pos).toEqual(at(2, 180));
    expect(store.moveUnit('nothing', HOME)).toBe(false);
    expect(store.moveUnit(city, { lon: 0, lat: 100 })).toBe(false);
  });

  it('removes a unit together with the orders that target it', () => {
    const { store, city, battery, red } = duel();
    store.addOrder(red, battery);
    store.setTool({ type: 'pickTarget', launcherId: red });
    store.select({ type: 'site', id: city });
    expect(store.removeUnit(city)).toBe(true);
    expect(store.scenario.value.sites).toHaveLength(0);
    expect(store.scenario.value.launchers[0]!.orders.map((o) => o.targetId)).toEqual([battery]);
    expect(store.selection.value).toBeNull();
    expect(store.tool.value).toEqual({ type: 'pickTarget', launcherId: red });
    expect(store.removeUnit(red)).toBe(true);
    expect(store.tool.value).toEqual({ type: 'none' });
    expect(store.removeUnit(red)).toBe(false);
  });

  it('changes a defence mode while planning', () => {
    const { store, battery } = duel();
    store.setDefenceMode(battery, 'hold');
    expect(store.scenario.value.defences[0]!.mode).toBe('hold');
  });

  it('starts a new scenario', () => {
    const { store } = duel();
    const seed = store.scenario.value.seed;
    store.newScenario();
    expect(store.scenario.value).toMatchObject({ sites: [], defences: [], launchers: [] });
    expect(store.scenario.value.seed).not.toBe(seed);
    expect(store.selection.value).toBeNull();
  });
});

describe('orders', () => {
  it('adds an order with sensible defaults', () => {
    const { store, city, order } = duel();
    expect(store.scenario.value.launchers[0]!.orders).toEqual([
      { id: order, targetId: city, count: 2, startTime: 0, interval: 5 },
    ]);
  });

  it('refuses a target outside reach, with a notice', () => {
    const { store } = harness();
    const city = store.place('site', 'city', HOME)!;
    const near = store.place('launcher', 'ballistic', at(20))!;
    expect(store.addOrder(near, city)).toBeNull();
    expect(store.notice.value?.text).toContain('Out of reach');
    expect(store.scenario.value.launchers[0]!.orders).toHaveLength(0);
    const seq = store.notice.value!.seq;
    store.addOrder(near, city);
    expect(store.notice.value!.seq).toBeGreaterThan(seq);
  });

  it('refuses a target that is not there', () => {
    const { store, red } = duel();
    expect(store.addOrder(red, 'nothing')).toBeNull();
    expect(store.addOrder(red, red)).toBeNull();
    expect(store.addOrder('nothing', 'nothing')).toBeNull();
  });

  it('updates an order within limits', () => {
    const { store, red, order } = duel();
    expect(store.updateOrder(red, order, { count: 500, startTime: -3, interval: 2.5 })).toBe(true);
    expect(store.scenario.value.launchers[0]!.orders[0]).toMatchObject({ count: 16, startTime: 0, interval: 2.5 });
    store.updateOrder(red, order, { count: Number.NaN, waypoints: [at(10, 45)] });
    expect(store.scenario.value.launchers[0]!.orders[0]).toMatchObject({ count: 16, waypoints: [at(10, 45)] });
    store.updateOrder(red, order, { waypoints: undefined });
    expect(store.scenario.value.launchers[0]!.orders[0]).not.toHaveProperty('waypoints');
    expect(store.updateOrder(red, 'nothing', { count: 1 })).toBe(false);
  });

  it('refuses a change that takes the route out of reach, but not other edits', () => {
    const { store, red, order } = duel();
    expect(store.updateOrder(red, order, { waypoints: [at(900, 90)] })).toBe(false);
    store.moveUnit(red, at(3));
    expect(store.updateOrder(red, order, { count: 3 })).toBe(true);
  });

  it('removes an order', () => {
    const { store, red, order } = duel();
    store.removeOrder(red, order);
    expect(store.scenario.value.launchers[0]!.orders).toHaveLength(0);
  });
});

describe('small actions', () => {
  it('counts camera requests and keeps settings', () => {
    const { store } = harness();
    store.flyTo(1, 2, 3000);
    const first = store.cameraCommand.value!;
    expect(first).toMatchObject({ type: 'flyTo', lon: 1, lat: 2, height: 3000 });
    store.fitScenario();
    expect(store.cameraCommand.value!.type).toBe('fitScenario');
    expect(store.cameraCommand.value!.seq).toBeGreaterThan(first.seq);
    store.fitScenario(1200);
    expect(store.cameraCommand.value).toMatchObject({ type: 'fitScenario', groundM: 1200 });
    store.setCameraMode('topDown');
    store.setTimeScale(16);
    store.setTimeScale(3 as never);
    expect(store.cameraMode.value).toBe('topDown');
    expect(store.timeScale.value).toBe(16);
  });
});
