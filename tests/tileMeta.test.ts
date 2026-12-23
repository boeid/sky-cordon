import { describe, expect, it } from 'vitest';

import { parseBasemapMeta, parseBundledTerrainMeta } from '../src/app/tileMeta';

const BASEMAP = {
  scheme: 'xyz',
  projection: 'webmercator',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 6,
  urlTemplate: 'basemap/{z}/{x}/{y}.jpg',
  attribution: 'NASA Earth Observatory - Blue Marble: Next Generation',
};

const TERRAIN = {
  encoding: 'terrarium',
  tileSize: 64,
  minZoom: 0,
  maxZoom: 5,
  urlTemplate: 'terrain/{z}/{x}/{y}.png',
};

describe('parseBasemapMeta', () => {
  it('accepts the documented shape and ignores extra fields', () => {
    expect(parseBasemapMeta({ ...BASEMAP, source: 'https://example.org/where-it-came-from' })).toEqual({
      tileSize: 256,
      minZoom: 0,
      maxZoom: 6,
      urlTemplate: 'basemap/{z}/{x}/{y}.jpg',
      attribution: 'NASA Earth Observatory - Blue Marble: Next Generation',
    });
  });

  it('treats a missing attribution as empty', () => {
    const { attribution: _omitted, ...withoutAttribution } = BASEMAP;
    expect(parseBasemapMeta(withoutAttribution).attribution).toBe('');
  });

  it('rejects anything that is not the supported tiling', () => {
    expect(() => parseBasemapMeta({ ...BASEMAP, scheme: 'tms' })).toThrow(/"scheme" must be "xyz"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, projection: 'geographic' })).toThrow(/"projection"/);
  });

  it('rejects malformed values with a message that names the field', () => {
    expect(() => parseBasemapMeta(null)).toThrow(/expected a JSON object/);
    expect(() => parseBasemapMeta([BASEMAP])).toThrow(/expected a JSON object/);
    expect(() => parseBasemapMeta('basemap')).toThrow(/expected a JSON object/);
    expect(() => parseBasemapMeta({ ...BASEMAP, tileSize: '256' })).toThrow(/"tileSize"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, tileSize: 0 })).toThrow(/"tileSize"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, minZoom: -1 })).toThrow(/"minZoom"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, maxZoom: 6.5 })).toThrow(/"maxZoom"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, minZoom: 4, maxZoom: 3 })).toThrow(/"maxZoom"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, urlTemplate: 'basemap/{z}/{x}.jpg' })).toThrow(/"urlTemplate"/);
    expect(() => parseBasemapMeta({ ...BASEMAP, urlTemplate: 42 })).toThrow(/"urlTemplate"/);
  });

  it('refuses tile URLs that would leave the app (bundled imagery never uses the network)', () => {
    for (const urlTemplate of [
      'https://tiles.example.com/{z}/{x}/{y}.jpg',
      'http://tiles.example.com/{z}/{x}/{y}.jpg',
      '//tiles.example.com/{z}/{x}/{y}.jpg',
      '/basemap/{z}/{x}/{y}.jpg',
      'data:image/jpeg;base64,{z}{x}{y}',
    ]) {
      expect(() => parseBasemapMeta({ ...BASEMAP, urlTemplate })).toThrow(/relative URL/);
    }
  });
});

describe('parseBundledTerrainMeta', () => {
  it('accepts the documented shape', () => {
    expect(parseBundledTerrainMeta(TERRAIN)).toEqual({
      tileSize: 64,
      minZoom: 0,
      maxZoom: 5,
      urlTemplate: 'terrain/{z}/{x}/{y}.png',
      attribution: undefined,
    });
    expect(parseBundledTerrainMeta({ ...TERRAIN, attribution: 'Mapzen' }).attribution).toBe('Mapzen');
  });

  it('rejects other encodings and absolute URLs', () => {
    expect(() => parseBundledTerrainMeta({ ...TERRAIN, encoding: 'mapbox' })).toThrow(/"encoding" must be "terrarium"/);
    expect(() => parseBundledTerrainMeta({ ...TERRAIN, urlTemplate: 'https://s3.amazonaws.com/{z}/{x}/{y}.png' })).toThrow(/relative URL/);
    expect(() => parseBundledTerrainMeta({})).toThrow(/"encoding"/);
  });
});
