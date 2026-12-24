/** The launchers of a missile battery: where they stand, and which one fires next. Called stands, as `launchers` are Red's. */
import { destination } from './geo';
import type { LonLat } from './types';
import type { Defence, Stand } from './world';

/** Launchers stand on a ring of this radius around the battery. */
export const STAND_RING_M = 1200;
const FIRST_BEARING_DEG = 45;
/** How far a launcher that would stand in the sea moves in at a time. */
const INWARDS_M = 100;

/**
 * Where a battery's launchers stand, in the order of their numbers. One alone is at the battery
 * itself. `isLand` is only asked when there are more: a battery on land has none in the sea.
 */
export function standPlaces(battery: LonLat, count: number, isLand: (p: LonLat) => boolean): LonLat[] {
  const here = { lon: battery.lon, lat: battery.lat };
  if (count <= 1) return [here];
  const ashore = isLand(here);
  return Array.from({ length: count }, (_, i) => {
    const bearingDeg = FIRST_BEARING_DEG + (360 * i) / count;
    for (let away = STAND_RING_M; away > 0; away -= INWARDS_M) {
      const p = destination(here, bearingDeg, away);
      if (!ashore || isLand(p)) return p;
    }
    return here;
  });
}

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
