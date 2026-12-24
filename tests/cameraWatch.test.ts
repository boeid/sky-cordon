import { Cartesian3 } from 'cesium';
import { describe, expect, it } from 'vitest';

import { createCameraWatch } from '../src/scene/drawLoop';

describe('whether the camera moves', () => {
  const camera = () => ({
    position: new Cartesian3(4_600_000, 600_000, 4_900_000),
    direction: new Cartesian3(-0.6, 0, -0.8),
    up: new Cartesian3(-0.8, 0, 0.6),
  });

  it('leaves out the rounding of a camera at rest', () => {
    const at = camera();
    const moved = createCameraWatch(at);
    expect(moved()).toBe(true);
    expect(moved()).toBe(false);
    for (let i = 0; i < 100; i++) {
      at.direction = new Cartesian3(-0.6 + (i % 2) * 1.1e-16, 0, -0.8);
      at.position.x += (i % 2 ? 1 : -1) * 1e-9;
      expect(moved()).toBe(false);
    }
  });

  it('sees a pan, a turn and a slow glide', () => {
    const at = camera();
    const moved = createCameraWatch(at);
    moved();
    at.position.y += 0.01;
    expect(moved()).toBe(true);
    at.direction = new Cartesian3(-0.6, 1e-5, -0.8);
    expect(moved()).toBe(true);
    // Steps too small to count add up.
    let seen = 0;
    for (let i = 0; i < 100; i++) {
      at.position.z += 0.00003;
      if (moved()) seen++;
    }
    expect(seen).toBeGreaterThan(10);
  });
});
