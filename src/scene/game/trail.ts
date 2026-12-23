/** The recent path of a flying object, of bounded length. No Cesium import. */

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Samples closer together than this are not kept: a polyline must not get duplicate points. */
const MIN_STEP_M = 1;

function distanceSq(a: Point3, b: Point3): number {
  const x = a.x - b.x;
  const y = a.y - b.y;
  const z = a.z - b.z;
  return x * x + y * y + z * z;
}

export class TrailBuffer {
  private readonly samples: Point3[];
  private first = 0;
  private count = 0;
  private lastTime = 0;

  /**
   * @param capacity most samples kept (the oldest is dropped)
   * @param intervalS simulated seconds between samples
   * @param maxGapS a longer jump of the clock (a skip) starts the trail again; at the
   *   fastest time scale a slow device moves the clock most of a minute per frame
   */
  constructor(
    readonly capacity: number,
    public intervalS: number,
    private readonly maxGapS = 75,
  ) {
    this.samples = Array.from({ length: capacity }, () => ({ x: 0, y: 0, z: 0 }));
  }

  get length(): number {
    return this.count;
  }

  /** Sample `i`, 0 being the oldest. */
  at(i: number): Point3 {
    return this.samples[(this.first + i) % this.capacity] as Point3;
  }

  clear(): void {
    this.first = 0;
    this.count = 0;
  }

  /** Offers the object's position at simulated time `time`. True when it was kept. */
  add(p: Point3, time: number): boolean {
    if (this.count > 0) {
      const gap = time - this.lastTime;
      if (gap < 0 || gap > Math.max(this.maxGapS, 2 * this.intervalS)) this.clear();
      else if (gap < this.intervalS - 1e-6) return false;
      else if (distanceSq(this.at(this.count - 1), p) < MIN_STEP_M * MIN_STEP_M) return false;
    }
    let slot: Point3;
    if (this.count < this.capacity) {
      slot = this.at(this.count);
      this.count++;
    } else {
      slot = this.at(0);
      this.first = (this.first + 1) % this.capacity;
    }
    slot.x = p.x;
    slot.y = p.y;
    slot.z = p.z;
    this.lastTime = time;
    return true;
  }

  /**
   * Fills every element of `out` with points spread along the kept samples and
   * on to `head` (where the object is now), so that a line drawn from them keeps
   * the same number of vertices. False, leaving `out` alone, when there is no
   * trail to draw yet. Give `out` at least `capacity + 1` points.
   */
  resample(head: Point3, out: Point3[]): boolean {
    let used = this.count;
    // A sample on top of the head would make two identical points.
    while (used > 0 && distanceSq(this.at(used - 1), head) < MIN_STEP_M * MIN_STEP_M) used--;
    const n = out.length;
    if (used === 0 || n < 2) return false;
    for (let i = 0; i < n; i++) {
      const t = (i * used) / (n - 1);
      const k = Math.min(used - 1, Math.floor(t));
      const u = t - k;
      const a = this.at(k);
      const b = k + 1 < used ? this.at(k + 1) : head;
      const target = out[i] as Point3;
      target.x = a.x + (b.x - a.x) * u;
      target.y = a.y + (b.y - a.y) * u;
      target.z = a.z + (b.z - a.z) * u;
    }
    return true;
  }
}
