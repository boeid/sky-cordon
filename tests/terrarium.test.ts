import { describe, expect, it } from 'vitest';

import {
  decodeTerrarium,
  formatTileUrl,
  metresToTerrarium,
  sampleHeightGrid,
  sourceRegionForTile,
  TerrariumTileFetcher,
  terrariumToMetres,
  zoomOffsetFor,
  type HeightTile,
  type RgbaPixels,
} from '../src/terrain/terrarium';

/** Builds RGBA pixels that encode the given height function, evaluated at pixel indices. */
function encodeTile(size: number, heightAt: (x: number, y: number) => number): RgbaPixels {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b] = metresToTerrarium(heightAt(x, y));
      data.set([r, g, b, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

/** A height tile whose value is linear in continuous pixel coordinates: h(u, v) = a*u + b*v + c. */
function linearTile(size: number, a: number, b: number, c: number): HeightTile {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      heights[y * size + x] = a * (x + 0.5) + b * (y + 0.5) + c;
    }
  }
  return { width: size, height: size, heights };
}

describe('terrarium encoding', () => {
  it('decodes the documented formula: R * 256 + G + B / 256 - 32768', () => {
    expect(terrariumToMetres(128, 0, 0)).toBe(0);
    expect(terrariumToMetres(0, 0, 0)).toBe(-32768);
    expect(terrariumToMetres(255, 255, 255)).toBe(32767 + 255 / 256);
    expect(terrariumToMetres(162, 144, 0)).toBe(8848); // Mount Everest
    expect(terrariumToMetres(126, 82, 128)).toBe(-429.5); // Dead Sea shore
    expect(terrariumToMetres(128, 0, 64)).toBe(0.25);
  });

  it('round-trips through the encoder to within half a step (1/512 m)', () => {
    for (const metres of [-10994, -429.5, -0.004, 0, 0.3, 1, 372.2, 4807.81, 8848.86, 32767.99]) {
      const [r, g, b] = metresToTerrarium(metres);
      for (const channel of [r, g, b]) {
        expect(Number.isInteger(channel) && channel >= 0 && channel <= 255).toBe(true);
      }
      expect(Math.abs(terrariumToMetres(r, g, b) - metres)).toBeLessThanOrEqual(1 / 512);
    }
    expect(metresToTerrarium(1e9)).toEqual([255, 255, 255]);
    expect(metresToTerrarium(-1e9)).toEqual([0, 0, 0]);
  });

  it('decodes RGBA pixels row by row and ignores alpha', () => {
    const pixels: RgbaPixels = {
      width: 2,
      height: 2,
      data: new Uint8ClampedArray([128, 0, 0, 255, 128, 1, 0, 0, 127, 255, 128, 255, 162, 144, 0, 255]),
    };
    const tile = decodeTerrarium(pixels);
    expect(tile.width).toBe(2);
    expect(tile.height).toBe(2);
    expect(Array.from(tile.heights)).toEqual([0, 1, -0.5, 8848]);
  });

  it('can raise everything below a floor (flat sea)', () => {
    const tile = decodeTerrarium(encodeTile(4, (x, y) => (x - 2) * 100 + y), 0);
    expect(Math.min(...tile.heights)).toBe(0);
    expect(tile.heights[3]).toBe(100); // x = 3, y = 0
    expect(tile.heights[0]).toBe(0); // x = 0 would be -200
  });

  it('rejects a pixel buffer that is too short', () => {
    expect(() => decodeTerrarium({ width: 4, height: 4, data: new Uint8ClampedArray(10) })).toThrow(RangeError);
  });
});

describe('tile addressing', () => {
  it('fills in URL templates', () => {
    expect(formatTileUrl('https://host/terrarium/{z}/{x}/{y}.png', 12, 2130, 1454)).toBe('https://host/terrarium/12/2130/1454.png');
    expect(formatTileUrl('terrain/{z}/{x}/{y}.png', 0, 0, 0)).toBe('terrain/0/0/0.png');
    expect(formatTileUrl('t/{z}/{x}/{y}.png?again={z}', 3, 1, 2)).toBe('t/3/1/2.png?again=3');
  });

  it('chooses a zoom offset of one source pixel per heightmap interval', () => {
    expect(zoomOffsetFor(256, 65)).toBe(2);
    expect(zoomOffsetFor(512, 65)).toBe(3);
    expect(zoomOffsetFor(64, 65)).toBe(0);
    expect(zoomOffsetFor(32, 65)).toBe(0); // never negative
    expect(zoomOffsetFor(256, 33)).toBe(3);
  });

  it('cuts a terrain tile out of its ancestor', () => {
    // Level 5 tile (13, 9) lies in zoom 3 tile (3, 2), second column and second row of its 4 x 4 grid.
    expect(sourceRegionForTile(5, 13, 9, 256, 2, 12)).toEqual({ z: 3, x: 3, y: 2, originX: 64, originY: 64, size: 64 });
    // The first levels all come from the single zoom 0 tile.
    expect(sourceRegionForTile(0, 0, 0, 256, 2, 12)).toEqual({ z: 0, x: 0, y: 0, originX: 0, originY: 0, size: 256 });
    expect(sourceRegionForTile(1, 1, 0, 256, 2, 12)).toEqual({ z: 0, x: 0, y: 0, originX: 128, originY: 0, size: 128 });
    expect(sourceRegionForTile(2, 3, 2, 256, 2, 12)).toEqual({ z: 0, x: 0, y: 0, originX: 192, originY: 128, size: 64 });
    // Without an offset (64 px bundled tiles) the tile maps onto itself.
    expect(sourceRegionForTile(4, 9, 6, 64, 0, 6)).toEqual({ z: 4, x: 9, y: 6, originX: 0, originY: 0, size: 64 });
    // Past the deepest source zoom the region keeps shrinking inside the last available tile.
    expect(sourceRegionForTile(16, 34101, 23270, 256, 2, 12)).toEqual({
      z: 12,
      x: 2131,
      y: 1454,
      originX: 80,
      originY: 96,
      size: 16,
    });
  });

  it('covers a source tile exactly with its 16 terrain tiles', () => {
    const seen = new Set<string>();
    for (let y = 8; y < 12; y++) {
      for (let x = 12; x < 16; x++) {
        const region = sourceRegionForTile(5, x, y, 256, 2, 12);
        expect([region.z, region.x, region.y, region.size]).toEqual([3, 3, 2, 64]);
        seen.add(`${region.originX},${region.originY}`);
      }
    }
    expect(seen.size).toBe(16);
    expect(seen.has('0,0') && seen.has('192,192')).toBe(true);
  });
});

describe('sampleHeightGrid', () => {
  it('reproduces a linear surface exactly at interior posts', () => {
    const tile = linearTile(256, 10, 3, -50);
    const posts = 65;
    const grid = sampleHeightGrid(tile, 64, 128, 64, posts);
    expect(grid.length).toBe(posts * posts);
    for (const [i, j] of [
      [0, 0],
      [64, 0],
      [0, 64],
      [64, 64],
      [17, 40],
    ] as const) {
      // Post (i, j) sits at continuous pixel coordinate (64 + i, 128 + j).
      expect(grid[j * posts + i]).toBeCloseTo(10 * (64 + i) + 3 * (128 + j) - 50, 3);
    }
  });

  it('puts the first and last posts on the region edges and clamps at the tile border', () => {
    const tile = linearTile(256, 1, 0, 0); // h = u
    const grid = sampleHeightGrid(tile, 0, 0, 256, 65);
    // The west edge (u = 0) lies half a pixel outside the first pixel centre: clamped to that pixel's value.
    expect(grid[0]).toBeCloseTo(0.5, 5);
    expect(grid[1]).toBeCloseTo(4, 5); // u = 4
    expect(grid[32]).toBeCloseTo(128, 5); // the tile centre
    expect(grid[64]).toBeCloseTo(255.5, 5); // east edge, clamped to the last pixel
  });

  it('gives neighbouring tiles inside one source tile identical edge posts (no cracks)', () => {
    const size = 256;
    const heights = new Float32Array(size * size);
    for (let i = 0; i < heights.length; i++) {
      heights[i] = Math.sin(i * 0.37) * 500 + Math.cos(i * 0.011) * 1500; // rough terrain
    }
    const tile: HeightTile = { width: size, height: size, heights };
    const posts = 65;
    const west = sampleHeightGrid(tile, 64, 64, 64, posts);
    const east = sampleHeightGrid(tile, 128, 64, 64, posts);
    const south = sampleHeightGrid(tile, 64, 128, 64, posts);
    for (let k = 0; k < posts; k++) {
      expect(west[k * posts + (posts - 1)]).toBe(east[k * posts]); // shared north-south edge
      expect(west[(posts - 1) * posts + k]).toBe(south[k]); // shared east-west edge
    }
  });

  it('resamples a 64 px tile onto 65 posts and can reuse an output buffer', () => {
    const tile = linearTile(64, 2, -1, 7);
    const out = new Float32Array(65 * 65);
    const grid = sampleHeightGrid(tile, 0, 0, 64, 65, out);
    expect(grid).toBe(out);
    expect(grid[30 * 65 + 20]).toBeCloseTo(2 * 20 - 30 + 7, 4);
  });
});

describe('TerrariumTileFetcher', () => {
  function countingLoader(delayed = false) {
    const calls: string[] = [];
    const loadPixels = async (url: string): Promise<RgbaPixels> => {
      calls.push(url);
      if (delayed) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // Encode the zoom level in the heights so tests can tell tiles apart.
      const zoom = Number(url.split('/')[1]);
      return encodeTile(4, () => zoom * 100);
    };
    return { calls, loadPixels };
  }

  it('loads through the URL template and decodes', async () => {
    const { calls, loadPixels } = countingLoader();
    const fetcher = new TerrariumTileFetcher({ urlTemplate: 'tiles/{z}/{x}/{y}.png', loadPixels });
    const tile = await fetcher.fetch(3, 5, 2);
    expect(calls).toEqual(['tiles/3/5/2.png']);
    expect(tile.width).toBe(4);
    expect(tile.heights[0]).toBe(300);
    expect(fetcher.peek(3, 5, 2)).toBe(tile);
    expect(fetcher.stats).toEqual({ hits: 0, loads: 1, failures: 0, evictions: 0 });
  });

  it('shares one load between concurrent requests and serves repeats from memory', async () => {
    const { calls, loadPixels } = countingLoader(true);
    const fetcher = new TerrariumTileFetcher({ urlTemplate: 'tiles/{z}/{x}/{y}.png', loadPixels });
    const first = fetcher.fetch(2, 1, 1);
    expect(fetcher.pendingCount).toBe(1);
    expect(fetcher.has(2, 1, 1)).toBe(true);
    expect(fetcher.peek(2, 1, 1)).toBeUndefined(); // still loading
    const second = fetcher.fetch(2, 1, 1);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(fetcher.pendingCount).toBe(0);
    expect(await fetcher.fetch(2, 1, 1)).toBe(a);
    expect(calls.length).toBe(1);
    expect(fetcher.stats.hits).toBe(2);
  });

  it('evicts the least recently used tile', async () => {
    const { calls, loadPixels } = countingLoader();
    const fetcher = new TerrariumTileFetcher({ urlTemplate: 'tiles/{z}/{x}/{y}.png', loadPixels, maxEntries: 2 });
    await fetcher.fetch(1, 0, 0);
    await fetcher.fetch(1, 1, 0);
    await fetcher.fetch(1, 0, 0); // touch: (1,1,0) is now the oldest
    await fetcher.fetch(1, 1, 1); // evicts (1,1,0)
    expect(fetcher.size).toBe(2);
    expect(fetcher.has(1, 0, 0)).toBe(true);
    expect(fetcher.has(1, 1, 0)).toBe(false);
    expect(fetcher.has(1, 1, 1)).toBe(true);
    expect(fetcher.stats.evictions).toBe(1);
    await fetcher.fetch(1, 1, 0); // has to be loaded again
    expect(calls.length).toBe(4);
  });

  it('applies the height floor while decoding', async () => {
    const loadPixels = async (): Promise<RgbaPixels> => encodeTile(2, (x) => (x === 0 ? -3000 : 250));
    const fetcher = new TerrariumTileFetcher({ urlTemplate: '{z}/{x}/{y}', loadPixels, minHeight: 0 });
    expect(Array.from((await fetcher.fetch(0, 0, 0)).heights)).toEqual([0, 250, 0, 250]);
  });

  it('rejects out-of-range tiles without loading anything', async () => {
    const { calls, loadPixels } = countingLoader();
    const fetcher = new TerrariumTileFetcher({ urlTemplate: 'tiles/{z}/{x}/{y}.png', loadPixels });
    await expect(fetcher.fetch(2, 4, 0)).rejects.toThrow(RangeError);
    await expect(fetcher.fetch(2, 0, -1)).rejects.toThrow(RangeError);
    await expect(fetcher.fetch(-1, 0, 0)).rejects.toThrow(RangeError);
    await expect(fetcher.fetch(1.5, 0, 0)).rejects.toThrow(RangeError);
    expect(calls.length).toBe(0);
  });

  it('remembers a failure for a while, then tries again', async () => {
    let now = 1000;
    let failing = true;
    const calls: string[] = [];
    const loadPixels = async (url: string): Promise<RgbaPixels> => {
      calls.push(url);
      if (failing) {
        throw new Error('HTTP 503');
      }
      return encodeTile(2, () => 42);
    };
    const fetcher = new TerrariumTileFetcher({
      urlTemplate: 'tiles/{z}/{x}/{y}.png',
      loadPixels,
      failureTtlMs: 30_000,
      now: () => now,
    });

    await expect(fetcher.fetch(4, 3, 3)).rejects.toThrow('HTTP 503');
    expect(fetcher.has(4, 3, 3)).toBe(false); // failures are not cached as tiles
    expect(fetcher.pendingCount).toBe(0);

    // Within the window: fails at once, without another request.
    now += 10_000;
    await expect(fetcher.fetch(4, 3, 3)).rejects.toThrow('HTTP 503');
    expect(calls.length).toBe(1);

    // After the window: a new attempt, which now succeeds.
    failing = false;
    now += 30_000;
    expect((await fetcher.fetch(4, 3, 3)).heights[0]).toBe(42);
    expect(calls.length).toBe(2);
    expect(fetcher.stats.failures).toBe(1);
  });

  it('wraps non-Error rejections and can be cleared', async () => {
    const loadPixels = (): Promise<RgbaPixels> => Promise.reject('offline');
    const fetcher = new TerrariumTileFetcher({ urlTemplate: '{z}/{x}/{y}', loadPixels });
    await expect(fetcher.fetch(0, 0, 0)).rejects.toThrow('offline');
    fetcher.clear();
    expect(fetcher.size).toBe(0);
    // Cleared: the failure is forgotten too, so the loader is asked again.
    await expect(fetcher.fetch(0, 0, 0)).rejects.toThrow('offline');
    expect(fetcher.stats.loads).toBe(2);
  });
});
