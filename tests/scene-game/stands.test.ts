import { describe, expect, it } from 'vitest';

import { bearing, createSimulation, destination, groundDistance } from '../../src/game';
import type { HeightField, LonLat } from '../../src/game';
import { hitRadius, pickNearest } from '../../src/scene/game/pick';
import { PlanPlaces, STAND_TAP_BIAS, nameFade, showDistance, standOpacity } from '../../src/scene/game/standPlaces';

const HOME: LonLat = { lon: 10, lat: 45 };
const NEAR = 10_000;

/** A globe whose tiles can be exchanged under the launchers. */
function globe(first: HeightField['heightAt']) {
  const ground = {
    heightAt: first as (lon: number, lat: number) => number | undefined,
    tiles: true,
    looks: 0,
    height(lon: number, lat: number) {
      this.looks++;
      return this.heightAt(lon, lat);
    },
    settled() {
      return this.tiles;
    },
  };
  const plan = new PlanPlaces(ground);
  const ask = (now = 0, distanceM = NEAR, pos = HOME, count = 4) => {
    plan.beginFrame();
    return plan.get('d', pos, count, distanceM, now);
  };
  return { ground, plan, ask };
}

const away = (places: readonly LonLat[] | null): number[] => (places ?? []).map((p) => Math.round(groundDistance(HOME, p)));
/** The sea begins this far east of the battery. */
const coast = (eastM: number, landM = 30): HeightField['heightAt'] => {
  const edge = destination(HOME, 90, eastM).lon;
  return (lon) => (lon < edge ? landM : 0);
};

describe('when a launcher is drawn', () => {
  it('only shows clear of the symbol of its battery, and fades in', () => {
    expect([0, 34, 40, 46, 500].map(standOpacity)).toEqual([0, 0, 0.5, 1, 1]);
    // Never cut off by the distance before it has faded out: at the very edge of the picture too.
    const scale = 792;
    expect((1200 * scale * 1.35) / (showDistance(scale) - 1200)).toBeLessThan(34);
  });
});

it('a launcher behind the name of its battery is faint, and solid again beside and below it', () => {
  const name = { top: 14, half: 60 };
  expect(nameFade(50, 40, null)).toBe(1);
  for (const [dx, dy] of [[0, 20], [-55, 18], [56, 25]] as const) expect(nameFade(dx, dy, name)).toBeCloseTo(0.3, 9);
  for (const [dx, dy] of [[64, 20], [-70, 20], [0, 33], [0, -40], [40, 60]] as const) expect(nameFade(dx, dy, name)).toBe(1);
  expect(nameFade(60, 20, name)).toBeCloseTo(0.65, 9);
});

describe('where launchers stand while planning', () => {
  it('is where a run puts them, inland, at a coast and on a low shore', () => {
    for (const heightAt of [(): number => 100, coast(500), coast(300, 5), coast(500, 0.4), (): number => 0]) {
      const { ask } = globe(heightAt);
      const scenario = { version: 1 as const, name: '', seed: 1, sites: [], launchers: [], defences: [{ id: 'd', kind: 'longRange' as const, pos: HOME, mode: 'auto' as const }] };
      const run = createSimulation(scenario, { heightAt }).defences[0]!.stands.map((s) => ({ lon: s.pos.lon, lat: s.pos.lat }));
      expect(ask()).toEqual(run);
    }
    // The sea as it is drawn is not quite flat.
    const { ask } = globe((lon, lat) => coast(500)(lon, lat) || 0.002);
    expect(away(ask())).toEqual([700, 700, 1200, 1200]);
  });

  it('does not wait for map tiles where all is plainly land', () => {
    const { ground, ask } = globe(() => 100);
    ground.tiles = false;
    expect(away(ask())).toEqual([1200, 1200, 1200, 1200]);
  });

  it('waits for them at a coast, but not for ever', () => {
    const { ground, ask } = globe(coast(500));
    ground.tiles = false;
    expect(ask(0)).toBeNull();
    expect(ask(3000)).toBeNull();
    ground.tiles = true;
    expect(away(ask(3100))).toEqual([700, 700, 1200, 1200]);

    const slow = globe(coast(500));
    slow.ground.tiles = false;
    slow.ground.heightAt = () => undefined;
    expect(slow.ask(0)).toBeNull();
    // Nothing at all is known: as if on land.
    expect(away(slow.ask(4100))).toEqual([1200, 1200, 1200, 1200]);
  });

  it('keeps a place while the map changes under it', () => {
    const { ground, ask } = globe(coast(500));
    const first = ask();
    for (const [i, east] of [900, 100, 700, 50].entries()) {
      ground.tiles = i % 2 === 0;
      ground.heightAt = coast(east);
      expect(ask(i * 5000, NEAR / (1 + i / 2))).toBe(first);
    }
  });

  it('looks once more from much nearer, when all tiles are there', () => {
    const { ground, ask } = globe(coast(800));
    const first = ask(0, 30_000);
    ground.heightAt = coast(500);
    ground.tiles = false;
    expect(ask(1, 5000)).toBe(first);
    ground.tiles = true;
    const second = ask(2, 5000);
    expect(away(second)).toEqual([700, 700, 1200, 1200]);
    const looks = ground.looks;
    expect(ask(3, 4000)).toBe(second);
    expect(ground.looks).toBe(looks);
    // Looked at again, with nothing new: the very same list, so nothing is drawn afresh.
    expect(ask(4, 1500)).toBe(second);
    expect(ground.looks).toBeGreaterThan(looks);
  });

  it('follows its battery, a new number of launchers, and a battery that comes into view again', () => {
    const { ground, plan, ask } = globe(() => 100);
    const first = ask()!;
    const there = destination(HOME, 90, 5000);
    const moved = ask(1, NEAR, there)!;
    moved.forEach((p, i) => expect(bearing(there, p)).toBeCloseTo(bearing(HOME, first[i]!), 1));
    expect(ask(2, NEAR, there, 8)).toHaveLength(8);
    expect(ask(3, NEAR, there, 1)).toEqual([there]);
    const before = ask(4);
    ground.heightAt = coast(500);
    expect(ask(5)).toBe(before);
    plan.leave('d');
    expect(away(ask(6))).toEqual([700, 700, 1200, 1200]);
  });

  it('takes over what a run says, and keeps it', () => {
    const { ground, plan, ask } = globe(() => 100);
    const first = ask()!;
    plan.learn('d', HOME, first.map((p) => ({ ...p })));
    // Nothing new: the very same list, so nothing is drawn afresh.
    expect(ask()).toBe(first);
    const said = first.map((p, i) => (i === 0 ? HOME : p));
    plan.learn('d', HOME, said);
    ground.heightAt = coast(500);
    plan.leave('d');
    plan.forget();
    expect(ask(1, 10)).toBe(said);
    plan.keepOnly(new Set());
    expect(away(ask(2))).toEqual([700, 700, 1200, 1200]);
  });

  it('spreads the work for many batteries over some frames', () => {
    const { ground, plan } = globe(coast(500));
    const cities = Array.from({ length: 200 }, (_, i) => ({ id: `d${i}`, pos: { lon: HOME.lon, lat: HOME.lat + i / 10 } }));
    let most = 0;
    let frames = 0;
    for (let left = 200; left > 0 && frames < 100; frames++) {
      const looks = ground.looks;
      plan.beginFrame();
      left = cities.filter((c) => plan.get(c.id, c.pos, 4, NEAR, frames) === null).length;
      most = Math.max(most, ground.looks - looks);
    }
    expect(frames).toBe(25);
    expect(most).toBeLessThan(200);
  });
});

describe('a tap', () => {
  it('means the unit next to a launcher, and the launcher before the interceptor leaving it', () => {
    const tap = (...items: [string, number, number][]) =>
      pickNearest(items.map(([item, x, bias]) => ({ item, x, y: 0, bias })), 0, 0, hitRadius('touch'));
    /** `TAP_BIAS.interceptor` of flying.ts, which cannot be read without Cesium. */
    const INTERCEPTOR = -16;
    expect(tap(['stand', 0, STAND_TAP_BIAS])).toBe('stand');
    expect(tap(['stand', 4, STAND_TAP_BIAS], ['gun', 8, 0])).toBe('gun');
    expect(tap(['stand', 2, STAND_TAP_BIAS], ['interceptor', 0, INTERCEPTOR])).toBe('stand');
  });
});
