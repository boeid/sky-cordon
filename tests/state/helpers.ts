import { destination, flatTerrain } from '../../src/game';
import type { HeightField, LonLat } from '../../src/game';
import { createStore } from '../../src/state';
import type { Bounds, StorageLike, Store, StoreDeps } from '../../src/state';

export const HOME: LonLat = { lon: 10, lat: 46 };

export function at(km: number, bearingDeg = 90, from: LonLat = HOME): LonLat {
  return destination(from, bearingDeg, km * 1000);
}

export class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

export interface Harness {
  store: Store;
  storage: MemoryStorage;
  /** The terrain asked for, without the small boxes around batteries that tell where their launchers stand. */
  loads: Bounds[];
}

/** A store on flat ground, with seeds that repeat from run to run. */
export function harness(options: Partial<StoreDeps> & { storage?: MemoryStorage; terrain?: HeightField } = {}): Harness {
  const storage = options.storage ?? new MemoryStorage();
  const loads: Bounds[] = [];
  let n = 0;
  const store = createStore({
    loadHeightField: (bounds) => {
      if (bounds.north - bounds.south > 0.4) loads.push(bounds);
      return Promise.resolve(options.terrain ?? flatTerrain(10));
    },
    random: () => (++n % 97) / 97,
    ...options,
    storage,
  });
  return { store, storage, loads };
}

/** A city, a medium-range battery beside it and a drone site 20 km away with one order. */
export function duel(h: Harness = harness()) {
  const { store } = h;
  const city = store.place('site', 'city', HOME)!;
  const battery = store.place('defence', 'mediumRange', at(2, 180))!;
  const red = store.place('launcher', 'drone', at(20))!;
  const order = store.addOrder(red, city)!;
  return { ...h, city, battery, red, order };
}
