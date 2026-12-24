/** Where the launchers of the plan's batteries stand: worked out once, for planning and for the run alike. */
import { signal } from '@preact/signals';

import { STAND_RING_M, standPlacesOn } from '../game';
import type { Catalog, HeightField, LonLat, Scenario, StandPlaces } from '../game';
import { boundsAround, extent } from './terrain';
import type { Bounds, StoreDeps } from './types';

/** Batteries near each other share a box of up to this many degrees: about 40 km, small enough for the finest heights. */
const BOX_DEG = 0.36;
const MARGIN_M = STAND_RING_M + 100;
const LOADS_AT_ONCE = 6;
/** In place of heights that cannot be loaded: a battery that is not on land has all its launchers on the ring. */
const UNKNOWN: HeightField = { heightAt: () => 0 };

interface Battery {
  id: string;
  pos: LonLat;
  count: number;
  /** What its places depend on. */
  key: string;
}

export class StandBook {
  /** Of the batteries in the plan, those that are known. */
  readonly places = signal<StandPlaces>(new Map());
  /** By `Battery.key`. Kept for the session, so that no launcher moves unless its battery does. */
  private readonly known = new Map<string, readonly LonLat[]>();
  private readonly coming = new Set<string>();
  private readonly loads = new Set<Promise<void>>();
  private batteries: readonly Battery[] = [];

  constructor(private readonly load: StoreDeps['loadHeightField']) {}

  /** The plan or the unit numbers have changed. */
  follow(scenario: Scenario, catalog: Catalog): void {
    this.batteries = scenario.defences.flatMap(({ id, kind, pos }) => {
      const { weapon } = catalog.defences[kind];
      if (weapon?.type !== 'missile') return [];
      const count = weapon.launchers;
      return [{ id, pos, count, key: `${pos.lon},${pos.lat},${count}` }];
    });
    // One alone stands at the battery, whatever is around it.
    this.fill(UNKNOWN, this.batteries.filter((b) => b.count === 1));
    this.loadMore();
  }

  /** Works out from these heights what is not known yet. */
  fill(heights: HeightField, batteries = this.batteries): void {
    for (const { key, pos, count } of batteries) {
      if (!this.known.has(key)) this.known.set(key, standPlacesOn(heights, pos, count));
    }
    const before = this.places.peek();
    const now = new Map<string, readonly LonLat[]>();
    for (const { id, key } of this.batteries) {
      const places = this.known.get(key);
      if (places) now.set(id, places);
    }
    if (now.size !== before.size || [...now].some(([id, places]) => before.get(id) !== places)) this.places.value = now;
  }

  /** Resolves when the places of all batteries now in the plan are known, or after this long. */
  async ready(withinMs: number): Promise<void> {
    const waiting = (): boolean => this.batteries.some((b) => !this.known.has(b.key));
    if (!waiting()) return;
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve();
      }, withinMs);
    });
    while (waiting() && !late) await Promise.race([limit, ...this.loads]);
    clearTimeout(timer);
  }

  private loadMore(): void {
    while (this.loads.size < LOADS_AT_ONCE) {
      const near: Battery[] = [];
      let box: Bounds | null = null;
      for (const b of this.batteries) {
        if (this.known.has(b.key) || this.coming.has(b.key)) continue;
        const wider = boundsAround([...near, b].map((x) => x.pos), MARGIN_M);
        if (box && extent(wider) > BOX_DEG) continue;
        box = wider;
        near.push(b);
      }
      if (!box) return;
      for (const { key } of near) this.coming.add(key);
      const load = this.load(box)
        .catch(() => UNKNOWN)
        .then((heights) => {
          this.loads.delete(load);
          for (const { key } of near) this.coming.delete(key);
          this.fill(heights, near);
          this.loadMore();
        });
      this.loads.add(load);
    }
  }
}
