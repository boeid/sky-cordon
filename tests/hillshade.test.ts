import { describe, expect, it } from 'vitest';

import { reliefExaggeration, shadeRelief } from '../src/terrain/hillshade';

const area = { north: 46.01, south: 46, west: 7, east: 7.01 };
const grid = (posts: number, height: (column: number, row: number) => number): Float32Array =>
  Float32Array.from({ length: posts * posts }, (_, i) => height(i % posts, Math.floor(i / posts)));

describe('shadeRelief', () => {
  it('leaves flat ground alone', () => {
    const pixels = shadeRelief(grid(5, () => 1200), 5, area);
    expect(pixels).toHaveLength(4 * 4 * 4);
    expect([...pixels].filter((_, i) => i % 4 === 3).every((alpha) => alpha === 0)).toBe(true);
  });

  it('darkens slopes that face south-east and lightens those that face north-west', () => {
    const facingSouthEast = shadeRelief(grid(5, (c, r) => 400 - 50 * (c + r)), 5, area);
    const facingNorthWest = shadeRelief(grid(5, (c, r) => 50 * (c + r)), 5, area);
    expect(facingSouthEast[0]).toBe(0);
    expect(facingSouthEast[3]).toBeGreaterThan(40);
    expect(facingNorthWest[0]).toBe(255);
    expect(facingNorthWest[3]).toBeGreaterThan(10);
  });

  it('gives an even slope the same tone right up to the edges', () => {
    const pixels = shadeRelief(grid(9, (c) => 30 * c), 9, area);
    const alphas = [...pixels].filter((_, i) => i % 4 === 3);
    expect(Math.max(...alphas) - Math.min(...alphas)).toBeLessThanOrEqual(1);
  });

  it('exaggerates coarse grids more, within limits', () => {
    expect(reliefExaggeration(10)).toBe(1);
    expect(reliefExaggeration(1000)).toBeGreaterThan(reliefExaggeration(100));
    expect(reliefExaggeration(1e9)).toBe(5);
  });
});
