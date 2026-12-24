/**
 * The scene when the run's clock jumps (seek, rewind). The layers are real, with
 * real Cesium collections; only the viewer around them is a stand-in, so this
 * needs no WebGL. It checks what is shown, not how it is drawn.
 */
import { BillboardCollection, Cartesian3, PointPrimitiveCollection, PolylineCollection, SceneMode } from 'cesium';
import { describe, expect, it, vi } from 'vitest';

import type { SimEvent, Simulation } from '../../src/game';
import { EffectsLayer } from '../../src/scene/game/effects';
import { FlyingLayer, TAP_BIAS } from '../../src/scene/game/flying';
import type { Kit } from '../../src/scene/game/kit';
import { TimedMarks } from '../../src/scene/game/marks';
import { hitRadius, pickNearest } from '../../src/scene/game/pick';

// Cesium looks these DOM classes up when it sorts a line's material values; Node has none of them.
for (const name of ['HTMLCanvasElement', 'HTMLImageElement', 'ImageBitmap', 'OffscreenCanvas', 'HTMLVideoElement']) {
  vi.stubGlobal(name, class {});
}

function fakeKit() {
  const added: unknown[] = [];
  const kit = {
    viewer: {
      scene: {
        primitives: { add: <T>(item: T): T => (added.push(item), item), remove: () => true },
        // What a billboard clamped to the ground asks of its scene.
        frameState: { mode: SceneMode.SCENE3D },
        updateHeight: () => () => undefined,
        getHeight: () => 0,
      },
      camera: { positionWC: Cartesian3.fromDegrees(0, 0, 100_000) },
    },
    ground: { height: () => 0 },
    setIcon: () => undefined,
  } as unknown as Kit;
  const shown = <C extends BillboardCollection | PolylineCollection | PointPrimitiveCollection>(
    type: new (...args: never[]) => C,
  ): number => {
    let count = 0;
    for (const collection of added) {
      if (!(collection instanceof type)) continue;
      for (let i = 0; i < collection.length; i++) if (collection.get(i).show) count++;
    }
    return count;
  };
  return { kit, added, shown };
}

const at = { lon: 0, lat: 0, h: 0 };
const impact = (time: number, lon: number): SimEvent => ({
  type: 'impact',
  time,
  pos: { ...at, lon },
  threatId: 1,
  kind: 'drone',
  launcherId: 'l',
  targetId: 's',
  damage: [],
});
const runAt = (time: number) => ({ time }) as Simulation;

describe('marks that belong to a moment', () => {
  const make = (limit = 10) => {
    const removed: string[] = [];
    const marks = new TimedMarks<string>(limit, (item) => removed.push(item));
    const happened = (time: number) => {
      const out: string[] = [];
      marks.at(time, (item, yes) => yes && out.push(item));
      return out;
    };
    return { marks, removed, happened };
  };

  it('shows what has happened by the clock, also after seeking back and forth', () => {
    const { marks, happened } = make();
    marks.add('a', 10, () => 'a');
    marks.add('b', 20, () => 'b');
    expect(happened(5)).toEqual([]);
    expect(happened(10)).toEqual(['a']);
    expect(happened(30)).toEqual(['a', 'b']);
    expect(happened(15)).toEqual(['a']);
  });

  it('does not make an event that is played again a second time', () => {
    const { marks } = make();
    let made = 0;
    marks.add('a', 10, () => `${++made}`);
    marks.add('a', 10, () => `${++made}`);
    expect([made, marks.size]).toEqual([1, 1]);
  });

  it('forgets the course not taken, and the oldest when full', () => {
    const { marks, removed } = make(2);
    marks.add('b', 20, () => 'b');
    marks.add('a', 10, () => 'a');
    marks.add('c', 30, () => 'c');
    expect(removed).toEqual(['a']);
    marks.forgetAfter(20);
    expect([removed, marks.size]).toEqual([['a', 'c'], 1]);
    marks.clear();
    expect(marks.size).toBe(0);
  });
});

describe('effects across a jump', () => {
  it('drops what is in mid-air and shows scorch marks only for what has happened', () => {
    const { kit, shown, added } = fakeKit();
    const effects = new EffectsLayer(kit);
    effects.addSprites();
    // The first collection the layer makes holds the scorch marks.
    const scorches = added[0] as BillboardCollection;
    const scorchCount = () => {
      let n = 0;
      for (let i = 0; i < scorches.length; i++) if (scorches.get(i).show) n++;
      return n;
    };
    effects.follow(runAt(0));
    const run = runAt(50);
    effects.follow(run);
    effects.spawn([impact(20, 1), impact(40, 2)], 0);
    effects.update(1);
    expect(scorchCount()).toBe(2);
    expect(shown(BillboardCollection)).toBeGreaterThan(2);
    expect(shown(PolylineCollection)).toBeGreaterThan(0);

    effects.stopShortLived();
    (run as { time: number }).time = 30;
    effects.update(2);
    expect([scorchCount(), shown(BillboardCollection), shown(PolylineCollection)]).toEqual([1, 1, 0]);

    // Seeking forward again, nothing is emitted: the mark is still known.
    (run as { time: number }).time = 45;
    effects.update(3);
    expect(scorchCount()).toBe(2);

    // Played again: the same event makes no second mark.
    effects.spawn([impact(40, 2)], 4);
    expect(scorches.length).toBe(2);

    // A new order at 30 s: the later impact never happens.
    (run as { time: number }).time = 30;
    effects.forgetAfter(30);
    effects.stopShortLived();
    effects.update(5);
    expect(scorches.length).toBe(1);
  });
});

describe('flying objects across a jump', () => {
  const drone = (id: number, lon: number) => ({
    id,
    kind: 'drone' as const,
    pos: { lon, lat: 0, h: 2000 },
    headingDeg: 90,
    pitchDeg: 0,
    seen: true,
    targetId: 'x',
  });
  const run = { time: 0, threats: [drone(1, 0)], interceptors: [], debris: [{ ...drone(9, 1) }], sites: [], defences: [] };
  const sim = run as unknown as Simulation;

  it('starts the trails again and lets go of what is not there', () => {
    const { kit, shown } = fakeKit();
    const flying = new FlyingLayer(kit);
    for (let i = 0; i <= 5; i++) {
      run.time = i * 20;
      run.threats[0] = drone(1, i * 0.02);
      flying.update(sim, { type: 'threat', id: 1 }, i * 1000);
    }
    const trails = () => shown(PolylineCollection);
    // The trail and the line down to the ground.
    expect(trails()).toBe(2);
    expect(flying.tracked({ type: 'threat', id: 1 })).not.toBeNull();
    expect(shown(PointPrimitiveCollection)).toBe(1);

    // A short hop forward, within what the trail would otherwise join up.
    flying.reset();
    run.time = 130;
    run.threats[0] = drone(1, 0.5);
    flying.update(sim, { type: 'threat', id: 1 }, 6000);
    expect(trails()).toBe(1);

    // Back to before the launch.
    flying.reset();
    run.time = 0;
    run.threats.length = 0;
    run.debris.length = 0;
    flying.update(sim, { type: 'threat', id: 1 }, 7000);
    expect(flying.tracked({ type: 'threat', id: 1 })).toBeNull();
    expect([trails(), shown(PointPrimitiveCollection)]).toEqual([0, 0]);
    expect([...flying.candidates()]).toEqual([]);
  });
});

describe('a selected interceptor', () => {
  const object = (id: number, lon: number, h: number) => ({
    id,
    pos: { lon, lat: 0, h },
    headingDeg: 0,
    pitchDeg: 90,
    seen: true,
    targetId: 'x',
  });
  const threat = { ...object(1, 0.2, 3000), kind: 'drone' as const };
  const shot = { ...object(2, 0, 200), kind: 'gun' as const, threatId: 1 };
  const run = { time: 0, threats: [threat], interceptors: [shot], debris: [], sites: [], defences: [] };
  const sim = run as unknown as Simulation;

  /** The marks on screen, by where they are: they are in the layer's first collection of billboards. */
  const marks = (added: unknown[]) => {
    const list = added.find((c) => c instanceof BillboardCollection) as BillboardCollection;
    return Array.from({ length: list.length }, (_, i) => list.get(i)).map((mark) => (mark.show ? mark.position : null));
  };

  it('is ringed, has the sight on its threat in the air, and tells the camera to look there', () => {
    const { kit, added } = fakeKit();
    const flying = new FlyingLayer(kit);
    flying.update(sim, { type: 'interceptor', id: 2 }, 0);
    const own = flying.tracked({ type: 'interceptor', id: 2 })!;
    const prey = flying.tracked({ type: 'threat', id: 1 })!;
    expect(own.kind).toBe('interceptor');
    // Climbing straight up it has no heading of its own: the camera looks east, at the threat.
    expect(own.headingDeg).toBeCloseTo(90, 3);
    // The ring, the sight on the ground, the sight in the air.
    const [ring, ground, sight] = marks(added);
    expect(ring).toEqual(own.position);
    expect(ground).toBeNull();
    expect(sight).toEqual(prey.position);

    // The threat is gone a moment before the interceptor: no sight is left hanging.
    run.threats.length = 0;
    flying.update(sim, { type: 'interceptor', id: 2 }, 100);
    expect(marks(added)[2]).toBeNull();
    run.threats.push(threat);

    run.interceptors.length = 0;
    flying.update(sim, { type: 'interceptor', id: 2 }, 200);
    expect(marks(added)).toEqual([null, null, null]);
    expect(flying.tracked({ type: 'interceptor', id: 2 })).toBeNull();
    run.interceptors.push(shot);
  });

  it('is tracked only under its own type', () => {
    const { kit } = fakeKit();
    const flying = new FlyingLayer(kit);
    flying.update(sim, null, 0);
    expect(flying.tracked(null)).toBeNull();
    expect(flying.tracked({ type: 'threat', id: 2 })).toBeNull();
    expect(flying.tracked({ type: 'interceptor', id: 1 })).toBeNull();
    expect(flying.tracked({ type: 'site', id: 's1' })).toBeNull();
  });

  it('gives way to a threat or a unit close to it, under a finger', () => {
    const at = <T>(item: T, x: number, bias: number) => ({ item, x, y: 0, bias });
    const tap = (threatAt: number, shotAt: number) =>
      pickNearest(
        [at('interceptor', shotAt, TAP_BIAS.interceptor), at('threat', threatAt, TAP_BIAS.threat)],
        0,
        0,
        hitRadius('touch'),
      );
    // Right on the interceptor, its threat some way off but within reach of the finger.
    expect(tap(23, 0)).toBe('threat');
    expect(tap(27, 4)).toBe('threat');
    // Far enough apart to tell them.
    expect(tap(29, 0)).toBe('interceptor');
    expect(tap(60, 20)).toBe('interceptor');
    // A unit, such as the battery it has just left.
    const unit = (x: number) =>
      pickNearest([at('unit', x, 0), at('interceptor', 0, TAP_BIAS.interceptor)], 0, 0, hitRadius('touch'));
    expect(unit(10)).toBe('unit');
    expect(unit(20)).toBe('interceptor');
  });
});
