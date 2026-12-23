import { describe, expect, it } from 'vitest';

import { MERCATOR_MAX_LAT, rangeContains, tileRange, tileXToLon, tileYToLat } from '../src/terrain/mercator';
import { blendPolarHeight, HeightMosaic, SOUTH_POLE_HEIGHT, tilesTouching } from '../src/terrain/mosaic';
import { decodeTerrarium } from '../src/terrain/terrarium';
import { fakeTile } from './helpers/fakeTiles';

const tile = (z: number, x: number, y: number, size: number, heightAt: (lon: number, lat: number) => number) =>
  decodeTerrarium(fakeTile(z, x, y, size, heightAt));

describe('tileRange', () => {
  it('covers a box, wrapping across the antimeridian', () => {
    expect(tileRange({ west: -180, south: -85, east: 180, north: 85 }, 2)).toMatchObject({ x0: 0, columns: 4, y0: 0, rows: 4 });
    const range = tileRange({ west: 170, south: -10, east: -170, north: 10 }, 4);
    expect(range).toMatchObject({ x0: 15, columns: 2, y0: 7, rows: 2 });
    expect(rangeContains(range, 15, 7)).toBe(true);
    expect(rangeContains(range, 0, 8)).toBe(true);
    expect(rangeContains(range, 1, 8)).toBe(false);
    expect(rangeContains(range, 0, 9)).toBe(false);
  });

  it('does not count a tile the box only touches', () => {
    expect(tileRange({ west: 0, south: 0, east: 90, north: 10 }, 2)).toMatchObject({ x0: 2, columns: 1 });
  });
});

describe('HeightMosaic', () => {
  const slope = (lon: number, lat: number) => 10 * lon + 7 * lat;

  it('interpolates across the edge between two tiles', () => {
    const mosaic = new HeightMosaic();
    mosaic.add({ z: 8, x: 128, y: 120 }, tile(8, 128, 120, 16, slope));
    mosaic.add({ z: 8, x: 129, y: 120 }, tile(8, 129, 120, 16, slope));
    const lat = tileYToLat(120.5, 8);
    const edge = tileXToLon(129, 8);
    for (const lon of [edge - 0.02, edge, edge + 0.02]) {
      expect(mosaic.sample(lon, lat)).toBeCloseTo(slope(lon, lat), 1);
    }
  });

  it('prefers the finest tile that covers a point, whatever the tile size', () => {
    const mosaic = new HeightMosaic();
    mosaic.add({ z: 4, x: 8, y: 7 }, tile(4, 8, 7, 8, () => 100));
    mosaic.add({ z: 2, x: 2, y: 1 }, tile(2, 2, 1, 8, () => 5)); // coarser
    expect(mosaic.sample(10, 10)).toBeCloseTo(100, 5);
    expect(mosaic.sample(40, 10)).toBeCloseTo(5, 5);
    expect(mosaic.sample(-100, 10)).toBeUndefined();
    expect(mosaic.tileCount).toBe(2);
  });

  it('carries the edge row past the Mercator limit and fades to the polar height', () => {
    expect(blendPolarHeight(1234, 84)).toBe(1234);
    expect(blendPolarHeight(1234, -90)).toBe(SOUTH_POLE_HEIGHT);
    expect(blendPolarHeight(1234, 90)).toBe(0);
    expect(blendPolarHeight(1000, -MERCATOR_MAX_LAT - 0.001)).toBeCloseTo(1000, 0);
    const mosaic = new HeightMosaic();
    mosaic.add({ z: 0, x: 0, y: 0 }, tile(0, 0, 0, 16, () => 800));
    expect(mosaic.sample(0, -86)).toBeGreaterThan(800);
    expect(mosaic.sample(0, -89.9)).toBe(SOUTH_POLE_HEIGHT);
    expect(mosaic.sample(123, 89.9)).toBe(0);
  });

  it('asks for the neighbouring tile only within half a pixel of an edge', () => {
    const lat = [tileYToLat(5.5, 4)];
    const ids = (lon: number) => tilesTouching([lon], lat, 4, 256).map((id) => id.x);
    expect(ids(tileXToLon(3.5, 4))).toEqual([3]);
    expect(ids(tileXToLon(4, 4))).toEqual([3, 4]);
    expect(ids(-180)).toEqual([15, 0]);
  });
});
