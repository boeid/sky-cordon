/**
 * Mapzen / Tilezen "terrarium" elevation tiles: decoding, resampling and a
 * small tile cache. Pure TypeScript: no DOM and no Cesium imports, so the
 * simulation can reuse it (for example for line-of-sight checks).
 *
 * Terrarium encoding: height in metres = R * 256 + G + B / 256 - 32768.
 * Tiles use the XYZ ("slippy map") scheme in Web Mercator: y = 0 is the north
 * edge, and pixels are areas (pixel i covers [i, i + 1) and is centred at i + 0.5).
 * Heights are relative to mean sea level and include ocean bathymetry (negative values).
 */

/** Raw 8-bit RGBA pixels, row-major, top (north) row first. */
export interface RgbaPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** A decoded elevation tile: heights in metres, row-major, north row first. */
export interface HeightTile {
  width: number;
  height: number;
  heights: Float32Array;
}

/** Loads an image URL and returns its pixels. Injected so this module stays DOM-free and testable. */
export type PixelLoader = (url: string, signal?: LoadSignal) => Promise<RgbaPixels>;

/** The part of AbortSignal a loader needs (declared here because this module is compiled without the DOM library). */
export interface LoadSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
}

/** The server answered, but not with the image. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

export function terrariumToMetres(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Inverse of {@link terrariumToMetres}, for tests and tools. Heights are clamped to the encodable range. */
export function metresToTerrarium(metres: number): [r: number, g: number, b: number] {
  const clamped = Math.min(Math.max(metres, -32768), 32767 + 255 / 256);
  const units = Math.round((clamped + 32768) * 256); // 1/256 m steps
  return [Math.floor(units / 65536), Math.floor(units / 256) % 256, units % 256];
}

/**
 * Decodes terrarium RGBA pixels to heights in metres.
 * @param minHeight Heights below this are raised to it. Pass 0 to flatten ocean bathymetry to sea level.
 */
export function decodeTerrarium(pixels: Readonly<RgbaPixels>, minHeight = Number.NEGATIVE_INFINITY): HeightTile {
  const { width, height, data } = pixels;
  const count = width * height;
  if (data.length < count * 4) {
    throw new RangeError(`terrarium tile: expected ${count * 4} bytes of RGBA, got ${data.length}`);
  }
  const heights = new Float32Array(count);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    // The non-null assertions are safe: the length was checked above.
    const metres = data[p]! * 256 + data[p + 1]! + data[p + 2]! / 256 - 32768;
    heights[i] = metres < minHeight ? minHeight : metres;
  }
  return { width, height, heights };
}

/** Substitutes {z}, {x} and {y} in a tile URL template. */
export function formatTileUrl(template: string, z: number, x: number, y: number): string {
  return template.replaceAll('{z}', String(z)).replaceAll('{x}', String(x)).replaceAll('{y}', String(y));
}

/** The part of a source tile that covers one requested tile. Origin and size are in source pixels. */
export interface SourceRegion {
  z: number;
  x: number;
  y: number;
  originX: number;
  originY: number;
  size: number;
}

/**
 * Finds the source tile (and the square region inside it) that covers the
 * requested XYZ tile `level/x/y`.
 *
 * A heightmap with N posts per side needs only N - 1 source pixels per side,
 * so reading tile `level` itself from a 256 px pyramid would download 16 times
 * more pixels than the mesh can use. With `zoomOffset = log2(tileSize / (N - 1))`
 * (2 for 256 px tiles and 65 posts) the tile is cut out of its ancestor
 * `zoomOffset` levels up instead: one download then serves up to 16 tiles.
 * Above `maxZoom + zoomOffset` the region shrinks further (the caller usually
 * stops requesting tiles there and lets the renderer upsample).
 */
export function sourceRegionForTile(
  level: number,
  x: number,
  y: number,
  tileSize: number,
  zoomOffset: number,
  maxZoom: number,
): SourceRegion {
  const z = Math.min(maxZoom, Math.max(0, level - zoomOffset));
  const tilesPerSource = 2 ** (level - z); // requested tiles per source tile, along one axis
  const sourceX = Math.floor(x / tilesPerSource);
  const sourceY = Math.floor(y / tilesPerSource);
  const size = tileSize / tilesPerSource;
  return {
    z,
    x: sourceX,
    y: sourceY,
    originX: (x - sourceX * tilesPerSource) * size,
    originY: (y - sourceY * tilesPerSource) * size,
    size,
  };
}

/** The zoom offset that gives about one source pixel per heightmap interval. */
export function zoomOffsetFor(tileSize: number, posts: number): number {
  return Math.max(0, Math.round(Math.log2(tileSize / (posts - 1))));
}

/**
 * Resamples a square region of a height tile to a `posts` x `posts` grid whose
 * first and last posts lie exactly on the region's edges (the layout Cesium's
 * heightmap terrain expects). Bilinear interpolation between pixel centres;
 * samples outside the tile are clamped to its edge pixels.
 *
 * Because terrarium tiles carry no border pixels, posts on a source tile's edge
 * can differ slightly from the neighbouring tile's posts; renderers hide the
 * resulting hairline steps with tile skirts.
 */
export function sampleHeightGrid(
  tile: Readonly<HeightTile>,
  originX: number,
  originY: number,
  size: number,
  posts: number,
  out: Float32Array = new Float32Array(posts * posts),
): Float32Array {
  const { width, height, heights } = tile;
  const step = size / (posts - 1);
  const maxX = width - 1;
  const maxY = height - 1;
  for (let j = 0; j < posts; j++) {
    const fy = Math.min(Math.max(originY + j * step - 0.5, 0), maxY);
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, maxY);
    const ty = fy - y0;
    const row0 = y0 * width;
    const row1 = y1 * width;
    for (let i = 0; i < posts; i++) {
      const fx = Math.min(Math.max(originX + i * step - 0.5, 0), maxX);
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, maxX);
      const tx = fx - x0;
      // Indices are clamped to the tile above, so the reads are in range.
      const top = heights[row0 + x0]! * (1 - tx) + heights[row0 + x1]! * tx;
      const bottom = heights[row1 + x0]! * (1 - tx) + heights[row1 + x1]! * tx;
      out[j * posts + i] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

export interface TerrariumTileFetcherOptions {
  /** URL template with {z}, {x} and {y}, for example "https://host/terrarium/{z}/{x}/{y}.png". */
  urlTemplate: string;
  /** Fetches and decodes an image to RGBA pixels (see browserPixelLoader.ts). */
  loadPixels: PixelLoader;
  /** Maximum number of decoded tiles kept in memory. Default 64 (about 17 MB of 256 px tiles). */
  maxEntries?: number;
  /** Heights below this are raised to it while decoding. Default: no clamping. */
  minHeight?: number;
  /** After a failed load, the same tile fails immediately for this long instead of being requested again. Default 30 s. */
  failureTtlMs?: number;
  /** Clock in milliseconds, injectable for tests. Default Date.now. */
  now?: () => number;
}

export interface TerrariumTileFetcherStats {
  /** Requests answered from memory (including joins of an in-flight load). */
  hits: number;
  /** Loads started. */
  loads: number;
  /** Loads that failed. */
  failures: number;
  /** Tiles dropped to respect maxEntries. */
  evictions: number;
}

interface CacheEntry {
  promise: Promise<HeightTile>;
  tile: HeightTile | undefined;
}

const MAX_REMEMBERED_FAILURES = 512;

/**
 * Fetches terrarium tiles and keeps the most recently used ones decoded in memory.
 * Concurrent requests for the same tile share one load.
 */
export class TerrariumTileFetcher {
  readonly stats: TerrariumTileFetcherStats = { hits: 0, loads: 0, failures: 0, evictions: 0 };

  private readonly urlTemplate: string;
  private readonly loadPixels: PixelLoader;
  private readonly maxEntries: number;
  private readonly minHeight: number;
  private readonly failureTtlMs: number;
  private readonly now: () => number;
  /** Insertion order is recency order: the first key is the least recently used. */
  private readonly entries = new Map<string, CacheEntry>();
  private readonly failedUntil = new Map<string, { until: number; error: Error }>();
  private pending = 0;

  constructor(options: TerrariumTileFetcherOptions) {
    this.urlTemplate = options.urlTemplate;
    this.loadPixels = options.loadPixels;
    this.maxEntries = Math.max(1, options.maxEntries ?? 64);
    this.minHeight = options.minHeight ?? Number.NEGATIVE_INFINITY;
    this.failureTtlMs = options.failureTtlMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  /** Number of loads currently in flight. */
  get pendingCount(): number {
    return this.pending;
  }

  /** Number of tiles cached or loading. */
  get size(): number {
    return this.entries.size;
  }

  /** True when the tile is cached or already loading, so `fetch` would not start a new load. */
  has(z: number, x: number, y: number): boolean {
    return this.entries.has(tileKey(z, x, y));
  }

  /** Returns the tile only if it is already decoded in memory. Does not start a load. */
  peek(z: number, x: number, y: number): HeightTile | undefined {
    return this.entries.get(tileKey(z, x, y))?.tile;
  }

  /** Resolves with the decoded tile. Rejects when the tile is out of range or cannot be loaded. */
  fetch(z: number, x: number, y: number): Promise<HeightTile> {
    const key = tileKey(z, x, y);

    const cached = this.entries.get(key);
    if (cached) {
      // Refresh recency.
      this.entries.delete(key);
      this.entries.set(key, cached);
      this.stats.hits++;
      return cached.promise;
    }

    const tilesPerAxis = 2 ** z;
    if (!Number.isInteger(z) || z < 0 || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= tilesPerAxis || y >= tilesPerAxis) {
      return Promise.reject(new RangeError(`terrarium tile ${key} is out of range`));
    }

    const failure = this.failedUntil.get(key);
    if (failure) {
      if (failure.until > this.now()) {
        return Promise.reject(failure.error);
      }
      this.failedUntil.delete(key);
    }

    const entry: CacheEntry = { promise: this.load(key, z, x, y), tile: undefined };
    this.entries.set(key, entry);
    entry.promise.then(
      (tile) => {
        entry.tile = tile;
      },
      () => {
        // Failed loads are not cached as tiles; drop the entry unless it was already replaced.
        if (this.entries.get(key) === entry) {
          this.entries.delete(key);
        }
      },
    );
    this.evictOverflow();
    return entry.promise;
  }

  /** Forgets all cached tiles and remembered failures. Loads in flight still complete for their callers. */
  clear(): void {
    this.entries.clear();
    this.failedUntil.clear();
  }

  private async load(key: string, z: number, x: number, y: number): Promise<HeightTile> {
    this.stats.loads++;
    this.pending++;
    try {
      const pixels = await this.loadPixels(formatTileUrl(this.urlTemplate, z, x, y));
      return decodeTerrarium(pixels, this.minHeight);
    } catch (cause) {
      this.stats.failures++;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      this.rememberFailure(key, error);
      throw error;
    } finally {
      this.pending--;
    }
  }

  private rememberFailure(key: string, error: Error): void {
    if (this.failureTtlMs <= 0) {
      return;
    }
    this.failedUntil.delete(key);
    this.failedUntil.set(key, { until: this.now() + this.failureTtlMs, error });
    if (this.failedUntil.size > MAX_REMEMBERED_FAILURES) {
      const oldest = this.failedUntil.keys().next();
      if (!oldest.done) {
        this.failedUntil.delete(oldest.value);
      }
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) {
        return;
      }
      this.entries.delete(oldest.value);
      this.stats.evictions++;
    }
  }
}

function tileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}
