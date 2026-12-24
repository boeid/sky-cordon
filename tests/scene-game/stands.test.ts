/** The launchers on the map. The layer is real, with real Cesium billboards; only the viewer around it is a stand-in. */
import { BillboardCollection, Cartesian3, SceneMode, SceneTransforms } from 'cesium';
import type { Cartesian2 } from 'cesium';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { destination, standPlaces } from '../../src/game';
import type { DefenceState, LonLat, ScenarioDefence, StandPlaces } from '../../src/game';
import type { IconId } from '../../src/scene/game/iconKeys';
import type { Kit } from '../../src/scene/game/kit';
import { hitRadius, pickNearest } from '../../src/scene/game/pick';
import { STAND_TAP_BIAS, nameFade, showDistance, standOpacity } from '../../src/scene/game/standPlaces';
import type { NameBox } from '../../src/scene/game/standPlaces';
import { StandsLayer } from '../../src/scene/game/stands';

const HOME: LonLat = { lon: 10, lat: 45 };

describe('when a launcher is drawn', () => {
  it('only shows clear of the symbol of its battery, and fades in', () => {
    expect([0, 34, 40, 46, 500].map((px) => standOpacity(px, 1200))).toEqual([0, 0, 0.5, 1, 1]);
    // Never cut off by the distance before it has faded out: at the very edge of the picture too.
    const scale = 792;
    expect((1200 * scale * 1.35) / (showDistance(scale) - 1200)).toBeLessThan(34);
  });

  it('shows with the others of its battery when it stands nearer', () => {
    expect([17, 20, 23].map((px) => standOpacity(px, 600))).toEqual([0, 0.5, 1]);
  });
});

it('a launcher behind any name is faint, and solid again beside and below it', () => {
  const names = [{ x: 300, top: 114, half: 60 }, { x: 500, top: 40, half: 20 }];
  expect(nameFade(350, 140, [])).toBe(1);
  for (const [x, y] of [[300, 120], [245, 118], [356, 125], [505, 45]] as const) expect(nameFade(x, y, names)).toBeCloseTo(0.3, 9);
  for (const [x, y] of [[364, 120], [230, 120], [300, 133], [300, 60], [500, 70]] as const) expect(nameFade(x, y, names)).toBe(1);
  expect(nameFade(360, 120, names)).toBeCloseTo(0.65, 9);
});

describe('the launchers on the map', () => {
  afterEach(() => vi.restoreAllMocks());

  const battery = (id: string, pos: LonLat = HOME): ScenarioDefence => ({ id, kind: 'longRange', pos, mode: 'auto' });
  const ring = (pos: LonLat, count = 4): LonLat[] => standPlaces(pos, count, () => true);
  const known = (...list: ScenarioDefence[]): StandPlaces => new Map(list.map((d) => [d.id, ring(d.pos)]));

  /** Looks straight down on `HOME`: 20 m to a pixel. */
  function map() {
    const collections: BillboardCollection[] = [];
    const icons = new Map<unknown, string>();
    const names: NameBox[] = [];
    const scene = {
      primitives: { add: (c: BillboardCollection) => (collections.push(c), c), remove: () => true },
      frameState: { mode: SceneMode.SCENE3D },
      updateHeight: () => () => undefined,
      getHeight: () => 0,
      canvas: { clientWidth: 900, clientHeight: 400 },
    };
    const kit = {
      viewer: { scene, camera: { positionWC: Cartesian3.fromDegrees(HOME.lon, HOME.lat, 9000), frustum: {} } },
      ground: { height: () => 0, now: () => 0 },
      setIcon: (billboard: unknown, id: IconId) => icons.set(billboard, id.type === 'mark' ? id.mark : ''),
    } as unknown as Kit;
    const middle = Cartesian3.fromDegrees(HOME.lon, HOME.lat);
    const east = destination(HOME, 90, 1000);
    const right = Cartesian3.normalize(Cartesian3.subtract(Cartesian3.fromDegrees(east.lon, east.lat), middle, new Cartesian3()), new Cartesian3());
    const up = Cartesian3.normalize(Cartesian3.cross(middle, right, new Cartesian3()), new Cartesian3());
    vi.spyOn(SceneTransforms, 'worldToWindowCoordinates').mockImplementation((_, place, result) => {
      const from = Cartesian3.subtract(place, middle, new Cartesian3());
      return Object.assign(result as Cartesian2, { x: 450 + Cartesian3.dot(from, right) / 20, y: 200 - Cartesian3.dot(from, up) / 20 });
    });
    const layer = new StandsLayer(kit, () => names);
    const billboards = () => Array.from({ length: collections[0]!.length }, (_, i) => collections[0]!.get(i));
    const shown = () => billboards().filter((b) => b.show).map((b) => ({ icon: icons.get(b), alpha: b.color.alpha }));
    return { layer, names, shown, billboards };
  }

  it('come as soon as the store knows them, and go with their battery', () => {
    const { layer, shown } = map();
    const d = battery('d');
    layer.sync([d], null, new Map(), null);
    layer.update();
    expect(shown()).toEqual([]);
    layer.sync([d], null, known(d), null);
    layer.update();
    expect(shown()).toEqual(Array(4).fill({ icon: 'stand', alpha: 1 }));
    layer.sync([], null, new Map(), null);
    layer.update();
    expect(shown()).toEqual([]);
  });

  it('have no symbols when there is only one: it is at the battery', () => {
    const { layer, billboards } = map();
    const d = battery('d');
    for (const count of [1, 2]) {
      layer.sync([d], null, new Map([['d', ring(HOME, count)]]), 'd');
      layer.update();
      expect(billboards()).toHaveLength(count === 1 ? 0 : 2);
    }
  });

  it('stay the same symbols when a run starts and ends', () => {
    const { layer, billboards } = map();
    const d = battery('d');
    layer.sync([d], null, known(d), null);
    layer.update();
    const moved = billboards().map((b) => vi.spyOn(b, 'position', 'set'));
    const live = { id: 'd', alive: true, stands: ring(HOME).map((p) => ({ pos: { ...p, h: 7 }, ammo: 4 })) } as unknown as DefenceState;
    for (const run of [[live], null]) {
      layer.sync([d], run, known(d), null);
      layer.update();
      expect(billboards()).toHaveLength(4);
      expect(billboards().every((b) => b.show)).toBe(true);
    }
    for (const set of moved) expect(set).not.toHaveBeenCalled();
  });

  it('are outlined while their battery is selected, empty ones too', () => {
    const { layer, shown } = map();
    const [d, e] = [battery('d'), battery('e', destination(HOME, 90, 4000))];
    const live = [d, e].map(({ id, pos }) => ({ id, alive: true, stands: ring(pos).map((p, i) => ({ pos: p, ammo: i })) }));
    layer.sync([d, e], live as unknown as DefenceState[], known(d, e), 'd');
    layer.update();
    expect(shown().map((s) => s.icon)).toEqual([
      'standChosenEmpty', 'standChosen', 'standChosen', 'standChosen',
      'standEmpty', 'stand', 'stand', 'stand',
    ]);
    layer.sync([d, e], null, known(d, e), 'e');
    layer.update();
    expect(shown().map((s) => s.icon)).toEqual([...Array(4).fill('stand'), ...Array(4).fill('standChosen')]);
  });

  it('are faint behind the name of another battery', () => {
    const { layer, names, shown } = map();
    const d = battery('d');
    layer.sync([d], null, known(d), null);
    // The first launcher is 1200 m to the north-east: 42 pixels right and up.
    names.push({ x: 540, top: 150, half: 60 });
    layer.update();
    expect(shown().map((s) => Math.round(s.alpha * 100) / 100)).toEqual([0.3, 1, 1, 1]);
  });

  it('come up over some frames when there are many, and it says so', () => {
    const { layer, shown } = map();
    const many = Array.from({ length: 20 }, (_, i) => battery(`d${i}`, destination(HOME, i * 18, 3000)));
    layer.sync(many, null, known(...many), null);
    let frames = 0;
    do {
      layer.update();
      frames++;
    } while (layer.building);
    expect(frames).toBe(4);
    expect(shown()).toHaveLength(80);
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
