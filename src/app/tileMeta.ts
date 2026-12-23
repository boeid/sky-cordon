/**
 * Descriptors of the optional bundled tile sets, read from JSON files that sit
 * next to the tiles (paths are relative to the page):
 *
 *   basemap/meta.json   {"scheme":"xyz","projection":"webmercator","tileSize":256,"minZoom":0,"maxZoom":N,
 *                        "urlTemplate":"basemap/{z}/{x}/{y}.jpg","attribution":"..."}
 *   terrain/meta.json   {"encoding":"terrarium","tileSize":64,"minZoom":0,"maxZoom":M,
 *                        "urlTemplate":"terrain/{z}/{x}/{y}.png"}
 *
 *   basemap/poles.json  {"latitudeLimitDeg":85.05,"north":{"rgb":[r,g,b]},"south":{"rgb":[r,g,b]}}
 *   theaters/index.json {"theaters":[{"id":"...","meta":"theaters/<id>/meta.json"}]}
 *   theaters/<id>/meta.json   see TheaterMeta
 *
 * The parsers validate untyped JSON and throw an Error that names the offending field.
 */

export interface BasemapMeta {
  tileSize: number;
  minZoom: number;
  maxZoom: number;
  /** Page-relative URL template with {z}, {x} and {y} (XYZ scheme, Web Mercator). */
  urlTemplate: string;
  attribution: string;
}

export interface BundledTerrainMeta {
  tileSize: number;
  minZoom: number;
  maxZoom: number;
  /** Page-relative URL template with {z}, {x} and {y} (XYZ scheme, Web Mercator, terrarium encoding). */
  urlTemplate: string;
  attribution: string | undefined;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown, what: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what}: expected a JSON object`);
  }
  return value as JsonObject;
}

function integerField(object: JsonObject, field: string, what: string, min: number, max: number): number {
  const value = object[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${what}: "${field}" must be an integer from ${min} to ${max}, got ${JSON.stringify(value)}`);
  }
  return value;
}

function literalField(object: JsonObject, field: string, what: string, expected: string): void {
  if (object[field] !== expected) {
    throw new Error(`${what}: "${field}" must be "${expected}", got ${JSON.stringify(object[field])}`);
  }
}

function templateField(object: JsonObject, field: string, what: string): string {
  const value = object[field];
  if (typeof value !== 'string' || !['{z}', '{x}', '{y}'].every((token) => value.includes(token))) {
    throw new Error(`${what}: "${field}" must be a string containing {z}, {x} and {y}`);
  }
  // Bundled tiles must stay inside the app: no scheme, no host, no absolute path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('/')) {
    throw new Error(`${what}: "${field}" must be a relative URL, got "${value}"`);
  }
  return value;
}

function zoomRange(object: JsonObject, what: string): { minZoom: number; maxZoom: number } {
  const minZoom = integerField(object, 'minZoom', what, 0, 24);
  const maxZoom = integerField(object, 'maxZoom', what, minZoom, 24);
  return { minZoom, maxZoom };
}

export function parseBasemapMeta(value: unknown): BasemapMeta {
  const what = 'basemap meta';
  const object = asObject(value, what);
  literalField(object, 'scheme', what, 'xyz');
  literalField(object, 'projection', what, 'webmercator');
  const attribution = object['attribution'];
  return {
    tileSize: integerField(object, 'tileSize', what, 16, 4096),
    ...zoomRange(object, what),
    urlTemplate: templateField(object, 'urlTemplate', what),
    attribution: typeof attribution === 'string' ? attribution : '',
  };
}

export function parseBundledTerrainMeta(value: unknown): BundledTerrainMeta {
  const what = 'terrain meta';
  const object = asObject(value, what);
  literalField(object, 'encoding', what, 'terrarium');
  const attribution = object['attribution'];
  return {
    tileSize: integerField(object, 'tileSize', what, 16, 4096),
    ...zoomRange(object, what),
    urlTemplate: templateField(object, 'urlTemplate', what),
    attribution: typeof attribution === 'string' ? attribution : undefined,
  };
}

export interface PolesMeta {
  latitudeLimitDeg: number;
  north: readonly [number, number, number];
  south: readonly [number, number, number];
}

export interface TheaterTileMeta {
  /** Page-relative URL template with {z}, {x} and {y} (XYZ scheme, Web Mercator). */
  urlTemplate: string;
  tileSize: number;
  minZoom: number;
  maxZoom: number;
}

export interface TheaterMeta {
  id: string;
  name: string;
  /** [west, south, east, north], degrees. */
  bbox: readonly [number, number, number, number];
  /** [lon, lat], degrees. */
  center: readonly [number, number];
  imagery: TheaterTileMeta;
  /** Terrarium-encoded PNG tiles. */
  terrain: TheaterTileMeta;
  suggestedCamera: { lon: number; lat: number; height: number; heading: number; pitch: number };
  /** Imagery attribution. */
  attribution: string;
  terrainAttribution: string | undefined;
}

function numberField(object: JsonObject, field: string, what: string, min: number, max: number): number {
  const value = object[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${what}: "${field}" must be a number from ${min} to ${max}, got ${JSON.stringify(value)}`);
  }
  return value;
}

function textField(object: JsonObject, field: string, what: string): string {
  const value = object[field];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${what}: "${field}" must be a non-empty string`);
  }
  return value;
}

function numberList(value: unknown, length: number, what: string): number[] {
  if (!Array.isArray(value) || value.length !== length || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new Error(`${what} must be ${length} numbers, got ${JSON.stringify(value)}`);
  }
  return value as number[];
}

export function parsePolesMeta(value: unknown): PolesMeta {
  const what = 'poles meta';
  const object = asObject(value, what);
  const colour = (pole: 'north' | 'south'): [number, number, number] => {
    const [r = 0, g = 0, b = 0] = numberList(asObject(object[pole], `${what}: "${pole}"`)['rgb'], 3, `${what}: "${pole}.rgb"`);
    return [r, g, b];
  };
  return {
    latitudeLimitDeg: numberField(object, 'latitudeLimitDeg', what, 60, 89),
    north: colour('north'),
    south: colour('south'),
  };
}

/** Returns the page-relative meta.json URL of each listed theater. */
export function parseTheaterIndex(value: unknown): string[] {
  const what = 'theater index';
  const list = asObject(value, what)['theaters'];
  if (!Array.isArray(list)) {
    throw new Error(`${what}: "theaters" must be a list`);
  }
  return list.map((entry: unknown) => {
    const object = asObject(entry, what);
    const id = textField(object, 'id', what);
    const meta = typeof object['meta'] === 'string' ? object['meta'] : `theaters/${id}/meta.json`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(meta) || meta.startsWith('/')) {
      throw new Error(`${what}: "meta" must be a relative URL, got "${meta}"`);
    }
    return meta;
  });
}

function theaterTiles(value: unknown, what: string): TheaterTileMeta {
  const object = asObject(value, what);
  return {
    urlTemplate: templateField(object, 'urlTemplate', what),
    tileSize: integerField(object, 'tileSize', what, 16, 4096),
    ...zoomRange(object, what),
  };
}

export function parseTheaterMeta(value: unknown): TheaterMeta {
  const what = 'theater meta';
  const object = asObject(value, what);
  const [west = 0, south = 0, east = 0, north = 0] = numberList(object['bbox'], 4, `${what}: "bbox"`);
  if (!(west >= -180 && east <= 180 && west < east && south >= -85 && north <= 85 && south < north)) {
    throw new Error(`${what}: "bbox" must be [west, south, east, north], got ${JSON.stringify(object['bbox'])}`);
  }
  const [lon = 0, lat = 0] = numberList(object['center'], 2, `${what}: "center"`);
  const imagery = asObject(object['imagery'], `${what}: "imagery"`);
  literalField(imagery, 'projection', `${what}: "imagery"`, 'webmercator');
  const terrain = asObject(object['terrain'], `${what}: "terrain"`);
  literalField(terrain, 'encoding', `${what}: "terrain"`, 'terrarium');
  const camera = asObject(object['suggestedCamera'], `${what}: "suggestedCamera"`);
  const terrainAttribution = object['terrainAttribution'];
  return {
    id: textField(object, 'id', what),
    name: textField(object, 'name', what),
    bbox: [west, south, east, north],
    center: [lon, lat],
    imagery: theaterTiles(imagery, `${what}: "imagery"`),
    terrain: theaterTiles(terrain, `${what}: "terrain"`),
    suggestedCamera: {
      lon: numberField(camera, 'lon', what, -180, 180),
      lat: numberField(camera, 'lat', what, -90, 90),
      height: numberField(camera, 'height', what, 1, 100_000_000),
      heading: numberField(camera, 'heading', what, -360, 360),
      pitch: numberField(camera, 'pitch', what, -90, 90),
    },
    attribution: textField(object, 'attribution', what),
    terrainAttribution: typeof terrainAttribution === 'string' ? terrainAttribution : undefined,
  };
}
