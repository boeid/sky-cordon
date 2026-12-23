/**
 * Things that stay on the ground from a moment of the run on (scorch marks),
 * remembered with that moment so that rewinding takes them away and playing or
 * seeking forward again brings them back. No Cesium import.
 */

/** Simulated seconds; event times and the clock differ by less than this. */
const SAME_TIME_S = 1e-6;

interface Entry<T> {
  time: number;
  item: T;
}

export class TimedMarks<T> {
  private readonly entries = new Map<string, Entry<T>>();

  /** @param remove takes away what a forgotten entry drew */
  constructor(
    private readonly limit: number,
    private readonly remove: (item: T) => void,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /**
   * Remembers something that happened at simulated time `time`. An event that is
   * played again has the same key and is not made twice. Past the limit the
   * oldest goes.
   */
  add(key: string, time: number, create: () => T): void {
    if (this.entries.has(key)) return;
    if (this.entries.size >= this.limit) this.dropOldest();
    this.entries.set(key, { time, item: create() });
  }

  /** The run has taken a new course: what was to happen after `reached` never does. */
  forgetAfter(reached: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.time > reached + SAME_TIME_S) {
        this.entries.delete(key);
        this.remove(entry.item);
      }
    }
  }

  /** Tells each item whether it has happened yet when the clock stands at `time`. */
  at(time: number, show: (item: T, happened: boolean) => void): void {
    for (const entry of this.entries.values()) show(entry.item, entry.time <= time + SAME_TIME_S);
  }

  clear(): void {
    for (const entry of this.entries.values()) this.remove(entry.item);
    this.entries.clear();
  }

  private dropOldest(): void {
    let oldest: [string, Entry<T>] | undefined;
    for (const pair of this.entries) if (!oldest || pair[1].time < oldest[1].time) oldest = pair;
    if (!oldest) return;
    this.entries.delete(oldest[0]);
    this.remove(oldest[1].item);
  }
}
