import { describe, expect, it } from 'vitest';

import { lookPoint } from '../../src/ui/viewCenter';

const R = 6_378_137;

describe('the point the camera looks at', () => {
  it('is where the view ray meets the ground', () => {
    const point = lookPoint({ x: 0, y: 2 * R, z: 0 }, { x: 0, y: -1, z: 0 });
    expect(point?.lon).toBeCloseTo(90, 6);
    expect(point?.lat).toBeCloseTo(0, 6);
  });

  it('is below the camera when looking at the sky', () => {
    const point = lookPoint({ x: 2 * R, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(point).toEqual({ lon: 0, lat: 0 });
  });

  it('is null without a direction', () => {
    expect(lookPoint({ x: 2 * R, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
  });
});
