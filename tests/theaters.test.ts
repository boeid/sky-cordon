import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cartographic, WebMercatorTilingScheme } from 'cesium';

import { parsePolesMeta, parseTheaterIndex, parseTheaterMeta } from '../src/app/tileMeta';
import {
  blendTheaterTile,
  featherWidth,
  looksLikeSea,
  polarCapAlpha,
  polarCapPixels,
  seaTintFrom,
  theaterImageUrl,
  type Rgb,
} from '../src/terrain/imageryPixels';
import { tileRange, tileXToLon, tileYToLat } from '../src/terrain/mercator';
import { theaterHasTile } from '../src/terrain/sources';
import { fetchTheaters, theaterDem } from '../src/terrain/theaters';

const META = {
  id: 'tenerife',
  name: 'Tenerife, Canary Islands',
  bbox: [-16.825, 27.997, -16.4356, 28.453],
  center: [-16.6303, 28.225],
  imagery: { urlTemplate: 'theaters/tenerife/img/{z}/{x}/{y}.jpg', tileSize: 512, minZoom: 7, maxZoom: 13, projection: 'webmercator' },
  terrain: { urlTemplate: 'theaters/tenerife/dem/{z}/{x}/{y}.png', encoding: 'terrarium', tileSize: 256, minZoom: 6, maxZoom: 12 },
  attribution: 'ESA WorldCover',
  suggestedCamera: { lon: -16.63, lat: 27.8, height: 12000, heading: 0, pitch: -20 },
};

/** The imagery file ranges the theater builder reported for this box. */
const FILE_RANGES: Record<number, { x: [number, number]; y: [number, number] }> = {
  7: { x: [58, 58], y: [53, 53] },
  8: { x: [116, 116], y: [106, 107] },
  10: { x: [464, 465], y: [427, 428] },
  12: { x: [1856, 1860], y: [1710, 1715] },
  13: { x: [3713, 3721], y: [3420, 3431] },
};

describe('theater imagery tile indices', () => {
  it('are the indices Cesium uses for 512 px tiles: same z, x, y as the files', () => {
    const scheme = new WebMercatorTilingScheme();
    const [west, south, east, north] = META.bbox as [number, number, number, number];
    for (const [key, range] of Object.entries(FILE_RANGES)) {
      const level = Number(key);
      const northWest = scheme.positionToTileXY(Cartographic.fromDegrees(west, north), level)!;
      const southEast = scheme.positionToTileXY(Cartographic.fromDegrees(east, south), level)!;
      expect([northWest.x, southEast.x]).toEqual(range.x);
      expect([northWest.y, southEast.y]).toEqual(range.y);
      expect(theaterImageUrl(META.imagery.urlTemplate, northWest.x, northWest.y, level)).toBe(
        `theaters/tenerife/img/${level}/${range.x[0]}/${range.y[0]}.jpg`,
      );
      const ours = tileRange({ west, south, east, north }, level);
      expect([ours.x0, ours.x0 + ours.columns - 1, ours.y0, ours.y0 + ours.rows - 1]).toEqual([...range.x, ...range.y]);
    }
  });

  it('are one zoom level less than 256 px tiles of the same sharpness', () => {
    // The box is 4537 px wide at zoom 13 in 512 px tiles, which is zoom 14 in 256 px tiles.
    const [west, , east] = META.bbox as [number, number, number];
    expect(((east - west) / 360) * 2 ** 13 * 512).toBeCloseTo(4537, -1);
    expect(((east - west) / 360) * 2 ** 14 * 256).toBeCloseTo(4537, -1);
  });
});

describe('theater data', () => {
  afterEach(() => vi.restoreAllMocks());

  const index = { theaters: [{ id: 'tenerife', meta: 'theaters/tenerife/meta.json' }, { id: 'broken' }, { id: 'gone' }] };
  const files: Record<string, unknown> = {
    'theaters/index.json': index,
    'theaters/tenerife/meta.json': META,
    'theaters/broken/meta.json': { ...META, bbox: [1, 2, 3] },
  };

  it('is read from the index, leaving out theaters that are broken or missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const theaters = await fetchTheaters('theaters/index.json', async (url) => files[url]);
    expect(theaters.map((theater) => theater.id)).toEqual(['tenerife']);
    expect(theaterDem(theaters[0]!)).toMatchObject({
      tileSize: 256,
      maxZoom: 12,
      bounds: { west: -16.825, south: 27.997, east: -16.4356, north: 28.453 },
    });
  });

  it('may be absent altogether', async () => {
    expect(await fetchTheaters('theaters/index.json', async () => undefined)).toEqual([]);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await fetchTheaters('theaters/index.json', async () => ({ theaters: 'no' }))).toEqual([]);
    expect(await fetchTheaters('theaters/index.json', () => Promise.reject(new SyntaxError('bad JSON')))).toEqual([]);
  });

  it('must stay inside the app and use the supported tiling', () => {
    expect(() => parseTheaterIndex({ theaters: [{ id: 'a', meta: 'https://example.org/meta.json' }] })).toThrow(/relative/);
    expect(() => parseTheaterMeta({ ...META, imagery: { ...META.imagery, urlTemplate: '/abs/{z}/{x}/{y}.jpg' } })).toThrow(/relative/);
    expect(() => parseTheaterMeta({ ...META, terrain: { ...META.terrain, encoding: 'mapbox' } })).toThrow(/encoding/);
    expect(() => parseTheaterMeta({ ...META, suggestedCamera: {} })).toThrow(/"lon"/);
    expect(parseTheaterMeta(META).terrainAttribution).toBeUndefined();
  });

  it('credits the pictures with the licence link and says they were changed', () => {
    const metas = import.meta.glob<unknown>('../public/theaters/*/meta.json', { eager: true, import: 'default' });
    const attributions = Object.values(metas).map((json) => parseTheaterMeta(json).attribution);
    expect(attributions.length).toBeGreaterThan(0);
    for (const credit of attributions) {
      expect(credit).toContain(', CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); colours and tiling modified');
    }
  });

  it('matches the files that ship, for every theater present', async () => {
    const metas = import.meta.glob<unknown>('../public/theaters/*/meta.json', { eager: true, import: 'default' });
    const files = new Set(Object.keys(import.meta.glob(['../public/theaters/*/img/*/*/*.jpg', '../public/theaters/*/dem/*/*/*.png'])));
    for (const json of Object.values(metas)) {
      const theater = parseTheaterMeta(json);
      const [west, south, east, north] = theater.bbox;
      for (const spec of [theater.imagery, theater.terrain]) {
        for (let z = spec.minZoom; z <= spec.maxZoom; z++) {
          const range = tileRange({ west, south, east, north }, z);
          for (let x = range.x0; x < range.x0 + range.columns; x++) {
            for (let y = range.y0; y < range.y0 + range.rows; y++) {
              const file = `../public/${spec.urlTemplate.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`)}`;
              expect(files.has(file), `${theater.id}: ${file} is requested but not shipped`).toBe(true);
            }
          }
        }
      }
      expect(theaterHasTile(theaterDem(theater), theater.terrain.maxZoom + 1, 0, 0)).toBe(false);
    }
  });
});

describe('theater edge blending', () => {
  const bounds = { west: -16.825, south: 27.997, east: -16.4356, north: 28.453 };
  const tile = { x: 3717, y: 3425, level: 13 };

  function solid(rgb: Rgb, width = 64): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * width * 4);
    for (let i = 0; i < data.length; i += 4) {
      data.set([...rgb, 255], i);
    }
    return data;
  }

  it('leaves the interior alone and fades out at the edges', () => {
    const interior = solid([120, 100, 80]);
    blendTheaterTile(interior, 64, 64, tile, { bounds, featherMetres: featherWidth(bounds) });
    expect([...interior.slice(0, 4)]).toEqual([120, 100, 80, 255]);

    // A tile straddling the western edge: transparent outside, opaque well inside, rising in between.
    const west = Math.floor(((bounds.west + 180) / 360) * 2 ** 13);
    const edge = solid([120, 100, 80], 512);
    blendTheaterTile(edge, 512, 512, { x: west, y: 3425, level: 13 }, { bounds, featherMetres: 2000 });
    const alphaAt = (column: number) => edge[(256 * 512 + column) * 4 + 3]!;
    expect(tileXToLon(west, 13)).toBeLessThan(bounds.west);
    expect(alphaAt(0)).toBe(0);
    expect(alphaAt(511)).toBe(255);
    for (let column = 1; column < 512; column++) {
      expect(alphaAt(column)).toBeGreaterThanOrEqual(alphaAt(column - 1));
    }
    expect(tileYToLat(3425.5, 13)).toBeGreaterThan(bounds.south);
  });

  it('keeps the fade between 300 m and 4 km', () => {
    expect(featherWidth(bounds)).toBeGreaterThan(1500);
    expect(featherWidth(bounds)).toBeLessThan(2500);
    expect(featherWidth({ west: 0, south: 0, east: 0.01, north: 0.01 })).toBe(300);
    expect(featherWidth({ west: 0, south: 0, east: 5, north: 5 })).toBe(4000);
  });

  it('moves the sea colour onto that of the base map and spares the land', () => {
    const theaterSea: Rgb = [48, 63, 88];
    const baseSea: Rgb = [13, 36, 77];
    const land: Rgb = [140, 120, 90];
    expect(looksLikeSea(theaterSea)).toBe(true);
    expect(looksLikeSea(land)).toBe(false);
    const tint = seaTintFrom([...Array(10).fill(theaterSea), land], [...Array(10).fill(baseSea), land]);
    expect(tint).toEqual({ from: theaterSea, to: baseSea });
    expect(seaTintFrom(Array(100).fill(land), Array(100).fill(land))).toBeUndefined();

    const sea = solid(theaterSea);
    blendTheaterTile(sea, 64, 64, tile, { bounds, featherMetres: 2000, seaTint: tint });
    expect([...sea.slice(0, 3)]).toEqual([...baseSea]);
    const ground = solid(land);
    blendTheaterTile(ground, 64, 64, tile, { bounds, featherMetres: 2000, seaTint: tint });
    expect([...ground.slice(0, 3)]).toEqual([...land]);
  });
});

describe('polar caps', () => {
  const limit = 85.0511287798066;

  it('are opaque where the base map ends and fade out below it', () => {
    expect(polarCapAlpha(80, limit)).toBe(0);
    expect(polarCapAlpha(limit, limit)).toBe(1);
    expect(polarCapAlpha(90, limit)).toBe(1);
    const north = polarCapPixels([13, 36, 78], limit, true, 1, 256);
    expect([...north.slice(0, 4)]).toEqual([13, 36, 78, 255]); // the pole, top row
    expect(north[255 * 4 + 3]).toBe(0);
    const south = polarCapPixels([250, 252, 253], limit, false, 1, 256);
    expect(south[3]).toBe(0);
    expect(south[255 * 4 + 3]).toBe(255);
  });

  it('read their colours from poles.json', () => {
    const poles = { latitudeLimitDeg: limit, north: { rgb: [13, 36, 78] }, south: { rgb: [253, 255, 255] } };
    expect(parsePolesMeta(poles)).toEqual({ latitudeLimitDeg: limit, north: [13, 36, 78], south: [253, 255, 255] });
    expect(() => parsePolesMeta({ ...poles, north: {} })).toThrow(/north\.rgb/);
  });
});
