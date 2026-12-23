import { describe, expect, it } from 'vitest';

import { declutter } from '../../src/scene/game/declutter';

const box = (x: number, y: number, priority = 1) => ({ x, y, width: 60, height: 15, priority });

describe('declutter with icons in the way', () => {
  it('hides a label that would run over the icon of another unit', () => {
    const boxes = [box(100, 116), box(120, 140)];
    const icon = { x: 120, y: 124, half: 10, owner: 1 };
    expect(declutter(boxes, [icon])).toEqual([false, true]);
  });

  it('ignores the icon of the label itself, and icons further away', () => {
    const icons = [
      { x: 100, y: 112, half: 10, owner: 0 },
      { x: 300, y: 112, half: 10, owner: 1 },
    ];
    expect(declutter([box(100, 116), box(300, 116)], icons)).toEqual([true, true]);
  });
});
