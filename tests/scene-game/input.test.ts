import { describe, expect, it } from 'vitest';

import { hitFilter, tapAction } from '../../src/scene/game/actions';
import { hitRadius, pickNearest } from '../../src/scene/game/pick';
import { TAP_MAX_MS, TapDetector, tapSlop } from '../../src/scene/game/tap';
import type { PointerSample } from '../../src/scene/game/tap';

const press = (over: Partial<PointerSample> = {}): PointerSample => ({
  id: 1,
  x: 100,
  y: 100,
  time: 1000,
  type: 'touch',
  button: 0,
  primary: true,
  ...over,
});

describe('tap or drag', () => {
  it('a short press that hardly moves is a tap', () => {
    const taps = new TapDetector();
    taps.down(press());
    taps.move(1, 100 + tapSlop('touch') - 1, 100);
    expect(taps.up(1, 105, 102, 1200)).toMatchObject({ x: 105, y: 102, type: 'touch' });
  });

  it('a drag is not, even if it comes back', () => {
    const taps = new TapDetector();
    taps.down(press());
    taps.move(1, 160, 100);
    taps.move(1, 100, 100);
    expect(taps.up(1, 100, 100, 1200)).toBeNull();
  });

  it('a finger may wander more than a mouse', () => {
    for (const [type, expected] of [['mouse', null], ['touch', 'tap']] as const) {
      const taps = new TapDetector();
      taps.down(press({ type }));
      expect(taps.up(1, 108, 100, 1100) === null ? null : 'tap').toBe(expected);
    }
  });

  it('a long press, a pinch and a right click are not taps', () => {
    const taps = new TapDetector();
    taps.down(press());
    expect(taps.up(1, 100, 100, 1000 + TAP_MAX_MS + 1)).toBeNull();

    taps.down(press());
    taps.down(press({ id: 2, x: 200, primary: false }));
    expect(taps.up(2, 200, 100, 1050)).toBeNull();
    expect(taps.up(1, 100, 100, 1060)).toBeNull();

    taps.down(press({ type: 'mouse', button: 2 }));
    expect(taps.up(1, 100, 100, 1050)).toBeNull();
  });

  it('recovers after a cancelled or lost pointer', () => {
    const taps = new TapDetector();
    taps.down(press());
    taps.cancel(1);
    expect(taps.up(1, 100, 100, 1050)).toBeNull();
    taps.down(press({ id: 7 })); // its "up" never comes
    taps.down(press({ id: 8 }));
    expect(taps.up(8, 100, 100, 1050)).not.toBeNull();
  });
});

describe('picking', () => {
  const at = (item: string, x: number, bias?: number) => ({ item, x, y: 0, ...(bias !== undefined && { bias }) });

  it('takes the nearest within the radius', () => {
    expect(pickNearest([at('far', 25), at('near', 10), at('out', 80)], 0, 0, 30)).toBe('near');
    expect(pickNearest([at('out', 31)], 0, 0, 30)).toBeNull();
    expect(pickNearest([], 0, 0, 30)).toBeNull();
  });

  it('lets a bias decide between near ties, but not widen the radius', () => {
    expect(pickNearest([at('unit', 10), at('threat', 15, 8)], 0, 0, 30)).toBe('threat');
    expect(pickNearest([at('threat', 35, 8)], 0, 0, 30)).toBeNull();
  });

  it('gives fingers a bigger target than a mouse', () => {
    expect(hitRadius('touch')).toBeGreaterThan(hitRadius('mouse'));
  });
});

describe('what a tap does', () => {
  const ground = { lon: 1, lat: 2 };
  const city = { type: 'site', id: 's1' } as const;
  const threat = { type: 'threat', id: 4 } as const;

  it('places and moves on the ground, whatever is under it', () => {
    const tool = { type: 'place', group: 'defence', kind: 'gun' } as const;
    expect(hitFilter(tool)).toBeNull();
    expect(tapAction(tool, null, ground)).toEqual({ type: 'place', group: 'defence', kind: 'gun', pos: ground });
    expect(tapAction(tool, null, null)).toEqual({ type: 'none' });
    expect(tapAction({ type: 'move', id: 'd1' }, null, ground)).toEqual({ type: 'move', id: 'd1', pos: ground });
  });

  it('picks only Blue units as a target', () => {
    const tool = { type: 'pickTarget', launcherId: 'l1' } as const;
    const filter = hitFilter(tool)!;
    expect(filter(city)).toBe(true);
    expect(filter(threat)).toBe(false);
    expect(filter({ type: 'launcher', id: 'l1' })).toBe(false);
    expect(tapAction(tool, city, null)).toEqual({ type: 'order', launcherId: 'l1', targetId: 's1' });
    expect(tapAction(tool, null, null)).toEqual({ type: 'needTarget' });
  });

  it('otherwise selects what was hit, or nothing', () => {
    expect(tapAction({ type: 'none' }, threat, null)).toEqual({ type: 'select', selection: threat });
    expect(tapAction({ type: 'none' }, null, ground)).toEqual({ type: 'select', selection: null });
  });
});
