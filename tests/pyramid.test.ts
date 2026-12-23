import { describe, expect, it } from 'vitest';

import { NetworkGate } from '../src/terrain/networkGate';
import { meshPosts, TerrainPyramid, type TerrainPyramidOptions } from '../src/terrain/pyramid';
import type { TheaterDemSpec, TileSetSpec } from '../src/terrain/sources';
import { HttpStatusError, TerrariumTileFetcher, type PixelLoader } from '../src/terrain/terrarium';
import { fakeTile, parseTileUrl } from './helpers/fakeTiles';

const REMOTE: TileSetSpec = { urlTemplate: 'remote/{z}/{x}/{y}.png', tileSize: 256, minZoom: 0, maxZoom: 12 };
const BUNDLED: TileSetSpec = { urlTemplate: 'bundled/{z}/{x}/{y}.png', tileSize: 64, minZoom: 0, maxZoom: 5 };
const THEATER: TheaterDemSpec = {
  urlTemplate: 'theater/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 6,
  maxZoom: 12,
  bounds: { west: 10, south: 45, east: 11, north: 46 },
};

/** Heights that say which source and zoom they came from: source base + zoom. */
const BASE = { theater: 1000, remote: 2000, bundled: 3000 } as const;
type Source = keyof typeof BASE;

interface Setup {
  fail?: (source: Source, z: number) => Error | 'hang' | undefined;
  theaters?: boolean;
  remote?: boolean;
  bundled?: boolean;
}

function setup({ fail, theaters = true, remote = true, bundled = true }: Setup = {}) {
  const calls: string[] = [];
  const load: PixelLoader = (url) => {
    calls.push(url);
    const { source, z, x, y } = parseTileUrl(url);
    const failure = fail?.(source as Source, z);
    if (failure === 'hang') {
      return new Promise(() => undefined);
    }
    return failure ? Promise.reject(failure) : Promise.resolve(fakeTile(z, x, y, 8, () => BASE[source as Source] + z));
  };
  const fetcher = (spec: TileSetSpec, loadPixels: PixelLoader = load) =>
    new TerrariumTileFetcher({ urlTemplate: spec.urlTemplate, loadPixels });
  const gate = new NetworkGate();
  const options: TerrainPyramidOptions = { theaters: theaters ? [{ spec: THEATER, fetcher: fetcher(THEATER) }] : [] };
  if (bundled) {
    options.bundled = { spec: BUNDLED, fetcher: fetcher(BUNDLED) };
  }
  if (remote) {
    options.remote = { spec: REMOTE, fetcher: fetcher(REMOTE, gate.watch(load)), gate };
  }
  return { pyramid: new TerrainPyramid(options), calls, gate };
}

/** The mesh tile of a level that contains a point. */
function meshTileAt(level: number, lon: number, lat: number): [number, number] {
  const span = 180 / 2 ** level;
  return [Math.floor((lon + 180) / span), Math.floor((90 - lat) / span)];
}

async function centreHeight(pyramid: TerrainPyramid, level: number, lon: number, lat: number): Promise<number> {
  const [x, y] = meshTileAt(level, lon, lat);
  const heights = await pyramid.heightGrid(level, x, y, 65);
  return heights![32 * 65 + 32]!;
}

const offline = () => new TypeError('Failed to fetch');

describe('meshPosts', () => {
  it('covers the globe from pole to pole and shares edges exactly', () => {
    const west = meshPosts(0, 0, 0, 65);
    expect([west.lons[0], west.lons[64], west.lats[0], west.lats[64]]).toEqual([-180, 0, 90, -90]);
    expect(meshPosts(0, 1, 0, 65).lons[64]).toBe(-180);
    expect(meshPosts(7, 10, 3, 65).lons[64]).toBe(meshPosts(7, 11, 3, 65).lons[0]);
    expect(meshPosts(7, 10, 3, 65).lats[64]).toBe(meshPosts(7, 10, 4, 65).lats[0]);
  });
});

describe('TerrainPyramid', () => {
  it('takes coarse levels from the bundled tiles without touching the network', async () => {
    const { pyramid, calls } = setup();
    for (let level = 0; level <= 4; level++) {
      expect(await centreHeight(pyramid, level, 10.5, 45.5)).toBe(BASE.bundled + level + 1);
    }
    expect(calls.every((url) => url.startsWith('bundled/'))).toBe(true);
  });

  it('takes detail from the theater inside its tiles and from the service elsewhere', async () => {
    const { pyramid } = setup();
    expect(await centreHeight(pyramid, 9, 10.5, 45.5)).toBe(BASE.theater + 8);
    expect(await centreHeight(pyramid, 9, 40, 45.5)).toBe(BASE.remote + 8);
    expect(await centreHeight(pyramid, 13, 10.5, 45.5)).toBe(BASE.theater + 12);
  });

  it('upsamples the nearest parent when a tile is missing', async () => {
    const { pyramid } = setup({ fail: (source, z) => (source === 'remote' && z > 7 ? new HttpStatusError(404, 'x') : undefined) });
    expect(await centreHeight(pyramid, 11, 40, 45.5)).toBe(BASE.remote + 7);
  });

  it('falls back to the bundled tiles when offline, and stops asking', async () => {
    const { pyramid, calls, gate } = setup({ fail: (source) => (source === 'remote' ? offline() : undefined), theaters: false });
    expect(await centreHeight(pyramid, 9, 40, 45.5)).toBe(BASE.bundled + 5);
    expect(await centreHeight(pyramid, 9, 50, 45.5)).toBe(BASE.bundled + 5);
    expect(await centreHeight(pyramid, 5, 60, 45.5)).toBe(BASE.bundled + 5);
    expect(gate.open).toBe(false);
    expect(calls.filter((url) => url.startsWith('remote/')).length).toBeLessThanOrEqual(3);
  });

  it('never rejects: with nothing at all the ground is at sea level', async () => {
    const { pyramid } = setup({ fail: () => new Error('nothing') });
    for (const level of [0, 3, 8, 13]) {
      expect(await centreHeight(pyramid, level, 40, 45.5)).toBe(0);
    }
  });

  it('works with no bundled tiles (service only)', async () => {
    const { pyramid } = setup({ bundled: false, theaters: false });
    expect(await centreHeight(pyramid, 0, 40, 45.5)).toBe(BASE.remote + 0);
    expect(await centreHeight(pyramid, 9, 40, 45.5)).toBe(BASE.remote + 8);
  });

  it('puts a mesh tile off while too many downloads are in flight', () => {
    const { pyramid } = setup({ fail: (source) => (source === 'remote' ? 'hang' : undefined), theaters: false });
    let deferred = 0;
    for (let i = 0; i < 20; i++) {
      const [x, y] = meshTileAt(9, -100 + i * 7, 30);
      deferred += pyramid.heightGrid(9, x, y, 65) === undefined ? 1 : 0;
    }
    expect(deferred).toBeGreaterThan(5);
  });

  it('says where there is data beyond the parent', () => {
    const bundledOnly = setup({ remote: false }).pyramid;
    expect(bundledOnly.hasData(4, 0, 0)).toBe(true);
    expect(bundledOnly.hasData(5, 0, 0)).toBe(false);
    expect(bundledOnly.hasData(9, ...meshTileAt(9, 10.5, 45.5))).toBe(true);
    expect(bundledOnly.hasData(14, ...meshTileAt(14, 10.5, 45.5))).toBe(false);
    const online = setup().pyramid;
    expect(online.hasData(13, ...meshTileAt(13, 40, 0))).toBe(true);
    expect(online.hasData(14, ...meshTileAt(14, 40, 0))).toBe(false);
    expect(online.maxDetail).toBe(12);
  });
});

describe('NetworkGate', () => {
  it('closes after repeated network failures and opens again later', async () => {
    let time = 0;
    const gate = new NetworkGate(2, 1000, () => time);
    let error: Error = new HttpStatusError(404, 'x');
    const load = gate.watch(() => Promise.reject(error));
    await expect(load('a')).rejects.toThrow();
    await expect(load('a')).rejects.toThrow();
    expect(gate.open).toBe(true); // a missing tile says nothing about the connection
    error = new TypeError('Failed to fetch');
    await expect(load('a')).rejects.toThrow();
    await expect(load('a')).rejects.toThrow();
    expect(gate.open).toBe(false);
    time = 1000;
    expect(gate.open).toBe(true);
  });
});
