import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readToneMap, retouch } from '../src/scene/retouch';
import { STREAMED_SEA } from '../src/terrain/imageryPixels';
import type { RegionTone } from '../src/terrain/regionTone';

const SIZE = 32;
const TILE = { x: 5, y: 6, level: 7 };

/** Stands in for the browser: every picture has the pixels in `source`. */
let source: Uint8ClampedArray;
let options: unknown;

beforeEach(() => {
  source = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext = (): unknown => ({
        drawImage: () => undefined,
        getImageData: () => ({ width: SIZE, height: SIZE, data: new Uint8ClampedArray(source) }),
      });
    },
  );
  vi.stubGlobal('createImageBitmap', async (from: Blob | ImageData, how: unknown) => {
    if (from instanceof Blob) return { width: SIZE, height: SIZE, close: () => undefined };
    options = how;
    return from;
  });
});
afterEach(() => vi.unstubAllGlobals());

const middle = (picture: ImageBitmap): number[] => {
  const { data } = picture as unknown as ImageData;
  const p = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
  return [...data.slice(p, p + 3)];
};
const fill = (colour: readonly number[]): void => {
  for (let p = 0; p < source.length; p += 4) source.set(colour, p);
};

describe('retouch', () => {
  it('evens out the sea, also without a map of the regions', async () => {
    fill([12, 24, 48]);
    expect(middle(await retouch(new Blob(), TILE, null))).toEqual([...STREAMED_SEA]);
  });

  it('has the regions repaired, for the right tile and after the sea', async () => {
    fill([12, 24, 48]);
    const repair = vi.fn((data: Uint8ClampedArray) => void data.set([1, 2, 3], ((SIZE / 2) * SIZE + SIZE / 2) * 4));
    const picture = await retouch(new Blob(), TILE, { repair } as unknown as RegionTone);
    expect(repair).toHaveBeenCalledWith(expect.anything(), SIZE, SIZE, TILE);
    expect(middle(picture)).toEqual([1, 2, 3]);
    expect([...(picture as unknown as ImageData).data.slice(0, 3)]).toEqual([...STREAMED_SEA]);
  });

  it('gives the picture out upside down, as the graphics card takes it, with its exact colours', async () => {
    await retouch(new Blob(), TILE, null);
    expect(options).toEqual({ imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  });
});

describe('readToneMap', () => {
  it('does without a map that is missing or damaged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const look = { gamma: 1.3, saturation: 1.2 };
    await expect(readToneMap(null, look)).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
    await expect(readToneMap(new Blob(), look)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
