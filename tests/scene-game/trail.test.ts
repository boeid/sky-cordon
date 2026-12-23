import { describe, expect, it } from 'vitest';

import { TrailBuffer } from '../../src/scene/game/trail';

const at = (x: number) => ({ x, y: 0, z: 0 });
const xs = (trail: TrailBuffer) => Array.from({ length: trail.length }, (_, i) => trail.at(i).x);

describe('trail buffer', () => {
  it('keeps the newest samples and no more than its capacity', () => {
    const trail = new TrailBuffer(3, 1);
    for (let t = 0; t < 10; t++) trail.add(at(t * 100), t);
    expect(xs(trail)).toEqual([700, 800, 900]);
  });

  it('takes a sample only once per interval, and not on the spot', () => {
    const trail = new TrailBuffer(8, 2);
    expect(trail.add(at(0), 0)).toBe(true);
    expect(trail.add(at(50), 1)).toBe(false);
    expect(trail.add(at(0.2), 2)).toBe(false);
    expect(trail.add(at(100), 2)).toBe(true);
    expect(xs(trail)).toEqual([0, 100]);
  });

  it('starts again after a skip or when the clock goes back', () => {
    const trail = new TrailBuffer(8, 1, 30);
    trail.add(at(0), 0);
    trail.add(at(10), 1);
    trail.add(at(5000), 200);
    expect(xs(trail)).toEqual([5000]);
    trail.add(at(10), 3);
    expect(xs(trail)).toEqual([10]);
  });

  it('spreads a fixed number of points from the oldest sample to the head', () => {
    const trail = new TrailBuffer(4, 1);
    trail.add(at(0), 0);
    trail.add(at(10), 1);
    const out = Array.from({ length: 5 }, () => at(0));
    expect(trail.resample(at(30), out)).toBe(true);
    expect(out[0]!.x).toBe(0);
    expect(out[4]!.x).toBe(30);
    for (let i = 1; i < out.length; i++) expect(out[i]!.x).toBeGreaterThan(out[i - 1]!.x);
  });

  it('has no line to draw while the head is all there is', () => {
    const trail = new TrailBuffer(4, 1);
    const out = [at(-1), at(-1)];
    expect(trail.resample(at(0), out)).toBe(false);
    trail.add(at(0), 0);
    expect(trail.resample(at(0), out)).toBe(false);
    expect(out[0]!.x).toBe(-1);
    trail.clear();
    expect(trail.length).toBe(0);
  });
});
