/** Heights of the rendered globe, cached, with a limit on new look-ups per frame. No Cesium import. */

interface Entry {
  height: number;
  at: number;
}

/** Cells of about 100 m. */
const CELLS_PER_DEGREE = 1000;
/** The globe refines its tiles as the camera moves, so answers go stale. */
const STALE_MS = 3000;
const MAX_ENTRIES = 6000;

export class GroundSampler {
  private readonly cache = new Map<number, Entry>();
  private left: number;

  constructor(
    private readonly sample: (lon: number, lat: number) => number | undefined,
    private readonly clock: () => number,
    private readonly perFrame = 80,
  ) {
    this.left = perFrame;
  }

  beginFrame(): void {
    this.left = this.perFrame;
  }

  clear(): void {
    this.cache.clear();
  }

  /** The height as it is drawn at this moment and exactly there. Past the cache and the limit: for a few look-ups. */
  now(lon: number, lat: number): number | undefined {
    return this.sample(lon, lat);
  }

  /** Height of the drawn surface, or undefined when it is not known (yet). */
  height(lon: number, lat: number): number | undefined {
    const key = Math.round((lat + 90) * CELLS_PER_DEGREE) * 1_000_000 + Math.round((lon + 180) * CELLS_PER_DEGREE);
    const known = this.cache.get(key);
    const time = this.clock();
    if (known && time - known.at < STALE_MS) return known.height;
    if (this.left <= 0) return known?.height;
    this.left--;
    const height = this.sample(lon, lat);
    if (height === undefined || !Number.isFinite(height)) return known?.height;
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
    this.cache.set(key, { height, at: time });
    return height;
  }
}
