import { describe, expect, it } from 'vitest';

import { chooseZoom, loadHeightField, type LoadHeightFieldOptions } from '../src/terrain/heightField';
import { tileRange, type Bounds } from '../src/terrain/mercator';
import type { TheaterDemSpec, TileSetSpec } from '../src/terrain/sources';
import { HttpStatusError, type PixelLoader } from '../src/terrain/terrarium';
import { fakeTile, parseTileUrl } from './helpers/fakeTiles';

const REMOTE: TileSetSpec = { urlTemplate: 'remote/{z}/{x}/{y}.png', tileSize: 256, minZoom: 0, maxZoom: 12 };
const BUNDLED: TileSetSpec = { urlTemplate: 'bundled/{z}/{x}/{y}.png', tileSize: 64, minZoom: 0, maxZoom: 5 };
const THEATER: TheaterDemSpec = {
  urlTemplate: 'theater/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 6,
  maxZoom: 12,
  bounds: { west: 10, south: 45, east: 10.4, north: 45.4 },
};

/** A gently sloping surface, so that bilinear interpolation reproduces it closely. */
const surface = (lon: number, lat: number): number => 500 + 100 * (lon - 10) + 50 * (lat - 45);

/** Each source is offset so a height says where it came from. */
const OFFSET = { theater: 1000, remote: 2000, bundled: 3000 } as const;

type Source = keyof typeof OFFSET;

function fakeFetcher(failures: Partial<Record<Source, (z: number) => Error | 'hang' | undefined>> = {}) {
  const calls: string[] = [];
  const fetchTile: PixelLoader = (url) => {
    calls.push(url);
    const { source, z, x, y } = parseTileUrl(url);
    const failure = failures[source as Source]?.(z);
    if (failure === 'hang') {
      return new Promise(() => undefined);
    }
    if (failure) {
      return Promise.reject(failure);
    }
    // Bundled tiles span many degrees: hold them at one value so the check does not depend on their resolution.
    const heightAt = source === 'bundled' ? () => 700 : surface;
    return Promise.resolve(fakeTile(z, x, y, 32, (lon, lat) => heightAt(lon, lat) + OFFSET[source as Source]));
  };
  const count = (source: Source): number => calls.filter((url) => url.startsWith(`${source}/`)).length;
  return { calls, fetchTile, count };
}

function options(fetchTile: PixelLoader, extra: LoadHeightFieldOptions = {}): LoadHeightFieldOptions {
  return { fetchTile, theaters: [THEATER], remote: REMOTE, bundled: BUNDLED, ...extra };
}

const INSIDE: Bounds = { west: 10.1, south: 45.1, east: 10.2, north: 45.2 };
const OUTSIDE: Bounds = { west: 20, south: 45, east: 20.2, north: 45.2 };
const offline = () => new TypeError('Failed to fetch');

describe('loadHeightField', () => {
  it('gives known heights at known points, from the theater DEM where the area overlaps a theater', async () => {
    const fake = fakeFetcher();
    const field = await loadHeightField(INSIDE, options(fake.fetchTile));
    expect(field.zoom).toBe(12);
    for (const [lon, lat] of [
      [10.1, 45.1],
      [10.15, 45.17],
      [10.2, 45.2],
      [10.1234, 45.1987],
    ] as const) {
      expect(field.heightAt(lon, lat)).toBeCloseTo(surface(lon, lat) + OFFSET.theater, 0);
    }
    expect(fake.count('remote')).toBe(0);
    expect(fake.count('bundled')).toBe(0);
    expect(field.tiles.theater).toBeGreaterThan(0);
  });

  it('uses the remote service outside theaters', async () => {
    const fake = fakeFetcher();
    const field = await loadHeightField(OUTSIDE, options(fake.fetchTile));
    expect(field.heightAt(20.1, 45.1)).toBeCloseTo(surface(20.1, 45.1) + OFFSET.remote, 0);
    expect(fake.count('theater')).toBe(0);
    expect(fake.count('bundled')).toBe(0);
  });

  it('is 0 outside the loaded area', async () => {
    const field = await loadHeightField(OUTSIDE, options(fakeFetcher().fetchTile));
    expect(field.heightAt(25, 45.1)).toBe(0);
    expect(field.heightAt(20.1, 50)).toBe(0);
    expect(field.heightAt(-160, -45)).toBe(0);
    expect(field.heightAt(Number.NaN, 45.1)).toBe(0);
  });

  it('answers on the edges of the area even when they fall on tile edges', async () => {
    const bounds = { west: 22.5, south: 0, east: 45, north: 40 }; // all but the north side are tile edges
    const field = await loadHeightField(bounds, options(fakeFetcher().fetchTile));
    for (const [lon, lat] of [
      [22.5, 0],
      [45, 40],
      [45, 0],
      [22.5, 40],
    ] as const) {
      expect(field.heightAt(lon, lat)).toBeGreaterThan(0);
    }
  });

  it('falls back from theater to remote to bundled', async () => {
    // Theater tiles unreadable: the service fills in.
    const noTheater = fakeFetcher({ theater: () => new Error('missing') });
    const viaRemote = await loadHeightField(INSIDE, options(noTheater.fetchTile));
    expect(viaRemote.heightAt(10.15, 45.15)).toBeCloseTo(surface(10.15, 45.15) + OFFSET.remote, 0);
    const first = (source: string) => noTheater.calls.findIndex((url) => url.startsWith(source));
    expect(first('theater/')).toBeLessThan(first('remote/'));
    expect(noTheater.count('bundled')).toBe(0);

    // Offline outside theaters: the bundled global tiles.
    const noNetwork = fakeFetcher({ remote: offline });
    const viaBundled = await loadHeightField(OUTSIDE, options(noNetwork.fetchTile));
    expect(viaBundled.heightAt(20.1, 45.1)).toBeCloseTo(700 + OFFSET.bundled, 0);
    expect(viaBundled.tiles.bundled).toBeGreaterThan(0);
    expect(viaBundled.tiles.missing).toBe(0);
    const order = noNetwork.calls.map((url) => parseTileUrl(url).source);
    expect(order.indexOf('remote')).toBeLessThan(order.indexOf('bundled'));
  });

  it('prefers a coarser theater tile to the bundled set when offline', async () => {
    const fake = fakeFetcher({ remote: offline, theater: (z) => (z > 9 ? new Error('missing') : undefined) });
    const field = await loadHeightField(INSIDE, options(fake.fetchTile));
    expect(field.heightAt(10.15, 45.15)).toBeCloseTo(surface(10.15, 45.15) + OFFSET.theater, 0);
    expect(fake.count('bundled')).toBe(0);
  });

  it('stops using the network after the first network failure', async () => {
    const fake = fakeFetcher({ remote: offline });
    const field = await loadHeightField({ west: 20, south: 44, east: 22, north: 46 }, options(fake.fetchTile));
    const covering = field.tiles.bundled;
    expect(covering).toBeGreaterThan(20);
    // Only the loads already in flight when the first one failed.
    expect(fake.count('remote')).toBeLessThanOrEqual(8);
  });

  it('keeps using the network after a tile that is merely missing', async () => {
    const fake = fakeFetcher({ remote: () => new HttpStatusError(404, 'x') });
    const field = await loadHeightField({ west: 20, south: 44, east: 22, north: 46 }, options(fake.fetchTile));
    expect(fake.count('remote')).toBe(field.tiles.bundled);
  });

  it('times out a network that never answers, per tile and overall', async () => {
    const fake = fakeFetcher({ remote: () => 'hang' });
    const started = Date.now();
    const field = await loadHeightField(OUTSIDE, options(fake.fetchTile, { tileTimeoutMs: 40, timeoutMs: 5000 }));
    expect(Date.now() - started).toBeLessThan(1500);
    expect(field.heightAt(20.1, 45.1)).toBeCloseTo(700 + OFFSET.bundled, 0);

    const overall = Date.now();
    await loadHeightField(OUTSIDE, options(fake.fetchTile, { tileTimeoutMs: 60_000, timeoutMs: 60 }));
    expect(Date.now() - overall).toBeLessThan(1500);
  });

  it('reads as 0 when nothing at all can be loaded', async () => {
    const fake = fakeFetcher({ remote: offline, bundled: () => new Error('gone'), theater: () => new Error('gone') });
    const field = await loadHeightField(INSIDE, options(fake.fetchTile));
    expect(field.heightAt(10.15, 45.15)).toBe(0);
    expect(field.tiles.missing).toBeGreaterThan(0);
  });

  it('handles an area that crosses the antimeridian', async () => {
    const fake = fakeFetcher();
    const acrossDateLine = (lon: number) => 1000 + 100 * ((((lon % 360) + 360) % 360) - 180);
    const fetchTile: PixelLoader = (url) => {
      const { z, x, y } = parseTileUrl(url);
      fake.calls.push(url);
      return Promise.resolve(fakeTile(z, x, y, 32, acrossDateLine));
    };
    const field = await loadHeightField({ west: 179.8, south: -17, east: -179.8, north: -16.6 }, options(fetchTile));
    for (const lon of [179.8, 179.9, 179.999, 180, -180, -179.999, -179.9, -179.8]) {
      expect(field.heightAt(lon, -16.8)).toBeCloseTo(acrossDateLine(lon), 0);
    }
    const columns = new Set(fake.calls.map((url) => parseTileUrl(url).x));
    expect(columns.has(0)).toBe(true);
    expect(columns.has(2 ** field.zoom - 1)).toBe(true);
    expect(fake.calls.length).toBeLessThanOrEqual(64);
    expect(field.heightAt(0, -16.8)).toBe(0);
  });

  it('chooses the deepest zoom that keeps the covering tiles at or under the cap', async () => {
    for (const bounds of [
      INSIDE,
      { west: 0, south: 30, east: 3, north: 33 },
      { west: -20, south: -10, east: 40, north: 55 },
      { west: 150, south: -60, east: -150, north: 60 },
      { west: -180, south: -90, east: 180, north: 90 },
    ]) {
      const zoom = chooseZoom(bounds, 64);
      const tiles = tileRange(bounds, zoom);
      expect(tiles.columns * tiles.rows).toBeLessThanOrEqual(64);
      if (zoom < 12) {
        const deeper = tileRange(bounds, zoom + 1);
        expect(deeper.columns * deeper.rows).toBeGreaterThan(64);
      }
      const fake = fakeFetcher();
      const field = await loadHeightField(bounds, options(fake.fetchTile, { theaters: [] }));
      expect(field.zoom).toBe(zoom);
      expect(new Set(fake.calls).size).toBeLessThanOrEqual(64);
    }
    const fake = fakeFetcher();
    await loadHeightField({ west: 0, south: 30, east: 3, north: 33 }, options(fake.fetchTile, { maxTiles: 4 }));
    expect(fake.calls.length).toBeLessThanOrEqual(4);
  });

  it('keeps to the cap for the whole globe, online and offline', async () => {
    const world = { west: -180, south: -80, east: 180, north: 80 };
    const offlineWorld = fakeFetcher({ remote: offline });
    const field = await loadHeightField(world, options(offlineWorld.fetchTile));
    expect(field.zoom).toBe(3);
    expect(offlineWorld.count('bundled')).toBeLessThanOrEqual(64);
    expect(field.heightAt(100, 20)).toBeCloseTo(700 + OFFSET.bundled, 0);
    expect(field.heightAt(-30, -70)).toBeCloseTo(700 + OFFSET.bundled, 0);
    expect(field.tiles.missing).toBe(0);
  });

  it('raises the sea floor to 0 unless asked not to', async () => {
    const fetchTile: PixelLoader = (url) => {
      const { z, x, y } = parseTileUrl(url);
      return Promise.resolve(fakeTile(z, x, y, 8, () => -200));
    };
    expect((await loadHeightField(OUTSIDE, options(fetchTile))).heightAt(20.1, 45.1)).toBe(0);
    const raw = await loadHeightField(OUTSIDE, options(fetchTile, { clampBelowSeaLevel: false }));
    expect(raw.heightAt(20.1, 45.1)).toBe(-200);
  });

  it('rejects nonsense bounds', async () => {
    await expect(loadHeightField({ west: Number.NaN, south: 0, east: 1, north: 1 }, options(fakeFetcher().fetchTile))).rejects.toThrow(RangeError);
  });
});
