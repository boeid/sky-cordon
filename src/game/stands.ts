/** The launchers of a missile battery: where they stand, and which one fires next. Called stands, as `launchers` are Red's. */
import { destination, groundDistance } from './geo';
import type { HeightField } from './terrain';
import type { LonLat } from './types';
import type { Defence, Stand } from './world';

/** Launchers stand on a ring of this radius around the battery. */
export const STAND_RING_M = 1200;
const FIRST_BEARING_DEG = 45;
/** Nearer in, the battery's own symbol would hide it. */
const NEAREST_M = 600;
/** Where one that would stand in the sea looks for land. */
const RINGS_M = [STAND_RING_M, 1000, 800, NEAREST_M] as const;
/** So near to each other two can still be told apart. As near as eight of them stand at `NEAREST_M`. */
const APART_M = 450;
/** About how many bearings it tries on each ring. */
const BEARINGS = 48;

/**
 * Where a battery's launchers stand, in the order of their numbers. One alone is at the battery
 * itself. More stand evenly on the ring, as far as that is on land. One in the sea goes to the
 * nearest free land along the ring, or else further in; where there is none it stands in the
 * shallow water in front of the battery. `isLand` is asked for some 200 places at the most.
 */
export function standPlaces(battery: LonLat, count: number, isLand: (p: LonLat) => boolean): LonLat[] {
  const here = { lon: battery.lon, lat: battery.lat };
  if (count <= 1) return [here];
  // Every launcher's own bearing is one of those tried, so that all of them ask for the same places.
  const between = Math.round(BEARINGS / count);
  const bearings = count * between;
  const at = (step: number, away: number): LonLat => destination(here, FIRST_BEARING_DEG + (360 * step) / bearings, away);
  const own = Array.from({ length: count }, (_, i) => at(i * between, STAND_RING_M));
  if (!isLand(here)) return own;

  const asked = new Map<string, LonLat | null>();
  /** The place if it is on land. */
  const land = (step: number, away: number): LonLat | null => {
    const turned = ((step % bearings) + bearings) % bearings;
    const key = `${turned}/${away}`;
    let place = asked.get(key);
    if (place === undefined) {
      const p = at(turned, away);
      asked.set(key, (place = isLand(p) ? p : null));
    }
    return place;
  };

  const ashore = own.map((_, i) => land(i * between, STAND_RING_M) !== null);
  const places = own.map((p, i) => (ashore[i] ? p : at(i * between, NEAREST_M)));
  const free = (p: LonLat, i: number): boolean => places.every((q, j) => j === i || groundDistance(p, q) >= APART_M);
  const search = (i: number): LonLat | null => {
    for (const away of RINGS_M) {
      for (let n = 0; n < bearings; n++) {
        // Straight ahead, then one step to the right, one to the left, two to the right...
        const p = land(i * between + (n % 2 === 0 ? -n / 2 : (n + 1) / 2), away);
        if (p && free(p, i)) return p;
      }
    }
    return null;
  };
  // Each that goes ashore leaves room behind, perhaps for one that found none before.
  for (let moved = true; moved; ) {
    moved = false;
    for (let i = 0; i < count; i++) {
      const p = ashore[i] ? null : search(i);
      if (!p) continue;
      places[i] = p;
      ashore[i] = moved = true;
    }
  }
  return places;
}

/** The water next to a shore is not quite flat in the heights: it has ripples of some decimetres, a few hundred metres out. */
const LAND_M = 0.5;

/** The same with the land as the heights have it. */
export function standPlacesOn(terrain: HeightField, battery: LonLat, count: number): LonLat[] {
  return standPlaces(battery, count, (p) => terrain.heightAt(p.lon, p.lat) > LAND_M);
}

/** Where the launchers of each battery stand, by the battery's id. */
export type StandPlaces = ReadonlyMap<string, readonly LonLat[]>;

/** The launcher to fire: of those ready the one with the most missiles left, then the one that waited longest, then the first. */
export function nextStand(d: Defence, step: number): Stand | null {
  let best: Stand | null = null;
  for (const s of d.stands) {
    if (s.ammo <= 0 || step < s.readyStep) continue;
    if (!best || s.ammo > best.ammo || (s.ammo === best.ammo && s.readyStep < best.readyStep)) best = s;
  }
  return best;
}

/** Takes a missile off a launcher and keeps the battery's totals in line: all that is left, and when the next one can fire. */
export function spendFrom(d: Defence, stand: Stand, readyStep: number): void {
  stand.ammo--;
  stand.readyStep = readyStep;
  d.ammo--;
  const loaded = d.stands.filter((s) => s.ammo > 0).map((s) => s.readyStep);
  d.readyStep = loaded.length > 0 ? Math.min(...loaded) : readyStep;
}
