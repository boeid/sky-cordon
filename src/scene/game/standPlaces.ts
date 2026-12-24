/** When a battery's launchers are drawn, and where they stand while planning. No Cesium import. */
import { STAND_RING_M, standPlaces } from '../../game';
import type { LonLat } from '../../game';

/**
 * Pixels put on a tap's distance to a launcher, as in `PickCandidate.bias`: next to a unit's own
 * symbol the unit is meant, next to an interceptor that is just leaving it the battery is.
 */
export const STAND_TAP_BIAS = -6;

/** From the middle of the battery's symbol, clear of its name too, CSS px: from here on a launcher's own shows, and at the second it is solid. */
const SHOW_PX = 34;
const SOLID_PX = 46;

/** How solid a launcher's symbol is, 0 to 1, this many pixels from its battery's. It fades, so that it cannot flicker. */
export function standOpacity(px: number): number {
  return Math.min(1, Math.max(0, (px - SHOW_PX) / (SOLID_PX - SHOW_PX)));
}

/** The name written under a battery: from its middle down to the first line's top, and half its width. CSS px. */
export interface NameBox {
  top: number;
  half: number;
}

const NAME_HEIGHT_PX = 15;
/** Half a launcher's symbol. */
const REACH_PX = 8;
/** Its corners are empty: over the edge of the name by this much it hides nothing. */
const CORNER_PX = 4;
const UNDER_NAME = 0.3;

/** Less solid behind its battery's name, `dx` and `dy` pixels from the battery, so that the name can be read. */
export function nameFade(dx: number, dy: number, name: NameBox | null): number {
  if (!name) return 1;
  const beside = Math.abs(dx) - name.half + CORNER_PX;
  const over = Math.abs(dy - name.top - NAME_HEIGHT_PX / 2) - NAME_HEIGHT_PX / 2 + CORNER_PX;
  const clear = Math.min(1, Math.max(0, Math.max(beside, over) / REACH_PX));
  return UNDER_NAME + (1 - UNDER_NAME) * clear;
}

/** The edges of the picture are drawn larger than its middle, by up to about this much. */
const EDGE = 1.5;

/** From this far away no launcher can stand clear of its battery. `pxPerRadian` is the view's scale at its middle. */
export function showDistance(pxPerRadian: number): number {
  return STAND_RING_M * (1 + (EDGE * pxPerRadian) / SHOW_PX);
}

/**
 * A run takes anything over 0 for land. The drawn sea is off by some millimetres; a limit any higher
 * takes low shores for the sea too, and launchers there would jump when the run starts.
 */
const SEA_M = 0.003;
/** Nobody waits for finer map tiles to tell this from the sea. */
const SURELY_LAND_M = 20;
/** Map tiles can take long on a slow connection: then what is there has to do. */
const WAIT_MS = 4000;
/** Seen from this many times nearer the coast is much sharper, and is looked at once more. */
const LOOK_AGAIN = 3;
/** Each looks up some ten heights. */
const PLACED_PER_FRAME = 8;

interface Entry {
  readonly pos: LonLat;
  readonly count: number;
  /** Null while the map is still too coarse to say. */
  places: readonly LonLat[] | null;
  readonly since: number;
  /** How far away the camera was; 0 for what a run said, which is final. */
  from: number;
}

export interface DrawnGround {
  /** Height of the globe as it is drawn now, or undefined. */
  height(lon: number, lat: number): number | undefined;
  /** No map tiles are on their way. */
  settled(): boolean;
}

const samePlace = (a: LonLat, b: LonLat): boolean => a.lon === b.lon && a.lat === b.lat;

/** The list already known where the new one says the same, so that nothing is drawn afresh. */
function unlessSame(known: readonly LonLat[] | null | undefined, found: readonly LonLat[]): readonly LonLat[] {
  return known?.length === found.length && known.every((p, i) => samePlace(p, found[i] as LonLat)) ? known : found;
}

/**
 * Where launchers stand while planning. The rules use heights that are only loaded for a run,
 * so the sea is told from the globe as it is drawn. A coast changes its shape there as map tiles
 * arrive; a launcher must not, so a place once shown is kept, and looked at again only from much
 * nearer, when all tiles are there.
 */
export class PlanPlaces {
  private readonly entries = new Map<string, Entry>();
  private left = 0;

  constructor(private readonly ground: DrawnGround) {}

  beginFrame(): void {
    this.left = PLACED_PER_FRAME;
  }

  /** Null as long as it is not known. `distanceM` is from the camera to the battery. */
  get(id: string, pos: LonLat, count: number, distanceM: number, now: number): readonly LonLat[] | null {
    let entry = this.entries.get(id);
    if (!entry || entry.count !== count || !samePlace(entry.pos, pos)) {
      entry = { pos, count, places: null, since: now, from: 0 };
      this.entries.set(id, entry);
    }
    if (entry.places && distanceM * LOOK_AGAIN >= entry.from) return entry.places;
    const settled = this.ground.settled();
    // The first time it is urgent; another look can wait for all the tiles.
    if ((entry.places && !settled) || this.left <= 0) return entry.places;
    this.left--;
    const places = this.look(pos, count, settled || now - entry.since > WAIT_MS);
    if (places) {
      entry.places = unlessSame(entry.places, places);
      entry.from = distanceM;
    }
    return entry.places;
  }

  /** A run has worked them out from the heights the rules use. */
  learn(id: string, pos: LonLat, places: readonly LonLat[]): void {
    const known = this.entries.get(id)?.places;
    this.entries.set(id, { pos, count: places.length, places: unlessSame(known, places), since: 0, from: 0 });
  }

  /** The battery's launchers are not on the screen: the next time they are looked at afresh. */
  leave(id: string): void {
    if ((this.entries.get(id)?.from ?? 0) > 0) this.entries.delete(id);
  }

  /** Other heights are drawn from now on. */
  forget(): void {
    for (const id of [...this.entries.keys()]) this.leave(id);
  }

  keepOnly(ids: ReadonlySet<string>): void {
    for (const id of [...this.entries.keys()]) if (!ids.has(id)) this.entries.delete(id);
  }

  private look(pos: LonLat, count: number, sure: boolean): LonLat[] | null {
    let doubt = false;
    const places = standPlaces(pos, count, (p) => {
      const height = this.ground.height(p.lon, p.lat);
      if (height === undefined || height < SURELY_LAND_M) doubt = true;
      return height === undefined || height > SEA_M;
    });
    return doubt && !sure ? null : places;
  }
}
