/** A complete, ready-to-run scenario around a point: three sites, a defence laydown and an attack. */
import { generateAttack } from './attack';
import { catalogFor } from './catalog';
import { faceAttack } from './facing';
import { destination, groundDistance } from './geo';
import { mulberry32 } from './rng';
import type { HeightField } from './terrain';
import type { Catalog, DefenceKind, Difficulty, LonLat, Scenario, ScenarioDefence, SiteKind, ThreatKind } from './types';

/** Units are kept at least this far apart. */
const MIN_GAP_M = 200;
/** Turns tried, in degrees, when the preferred bearing is not on land. */
const TURNS = [0, 15, -15, 30, -30, 45, -45, 60, -60, 90, -90];
const ALL_TURNS = [...TURNS, 120, -120, 150, -150, 180];
/** Rings searched around a preferred point that has no land at its distance. */
const NEARBY_M = [250, 500, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12_000, 20_000, 30_000];
const NEARBY_BEARINGS = 16;

const RADAR_SEARCH_M = 10_000;
const RADAR_RING_M = 500;
const RADAR_BEARINGS = 36;
/** Where the radar goes when no ground nearby is higher. */
const RADAR_DEFAULT = { bearingDeg: 180, distM: 2000 };
const BATTERY_DISTANCES_M = [3500, 3200, 3800];
const MEDIUM_DISTANCE_M = 8000;
/** "Next to" a site: outside the blast of a hit on the site itself. */
const BESIDE_DISTANCES_M = [600, 450, 800];

interface Ground {
  terrain: HeightField;
  /** Positions already used. */
  taken: LonLat[];
}

function isClear(ground: Ground, p: LonLat): boolean {
  return ground.taken.every((q) => groundDistance(p, q) >= MIN_GAP_M);
}

function isGood(ground: Ground, p: LonLat): boolean {
  return ground.terrain.heightAt(p.lon, p.lat) > 0 && isClear(ground, p);
}

/** The first good point at one of the distances, turning away from the bearing as needed. */
function around(
  ground: Ground,
  origin: LonLat,
  bearingDeg: number,
  distancesM: readonly number[],
  turns: readonly number[],
): LonLat | null {
  for (const turn of turns) {
    for (const distM of distancesM) {
      const p = destination(origin, bearingDeg + turn, distM);
      if (isGood(ground, p)) return p;
    }
  }
  return null;
}

/** The good point nearest to `p` (itself included), or null when there is no land about. */
function nearestLand(ground: Ground, p: LonLat): LonLat | null {
  if (isGood(ground, p)) return p;
  for (const radius of NEARBY_M) {
    for (let i = 0; i < NEARBY_BEARINGS; i++) {
      const q = destination(p, (360 * i) / NEARBY_BEARINGS, radius);
      if (isGood(ground, q)) return q;
    }
  }
  return null;
}

/** A place at about the wanted distance and bearing, on land where possible. Marks it as used. */
function place(
  ground: Ground,
  origin: LonLat,
  bearingDeg: number,
  distancesM: readonly number[],
  turns: readonly number[] = TURNS,
): LonLat {
  const preferred = destination(origin, bearingDeg, distancesM[0] ?? 0);
  const found =
    around(ground, origin, bearingDeg, distancesM, turns) ??
    nearestLand(ground, preferred) ??
    // Nothing but water: take the preferred point, moved off any unit already there.
    seaward(ground, preferred);
  ground.taken.push(found);
  return found;
}

function seaward(ground: Ground, p: LonLat): LonLat {
  let q = p;
  for (let i = 1; !isClear(ground, q) && i <= 20; i++) q = destination(p, 70 * i, MIN_GAP_M + 50 * i);
  return q;
}

/** The highest land within 10 km, or the default spot when nothing stands above it. */
function radarSite(ground: Ground, centre: LonLat): LonLat {
  const height = (p: LonLat): number => ground.terrain.heightAt(p.lon, p.lat);
  let best = place(ground, centre, RADAR_DEFAULT.bearingDeg, [RADAR_DEFAULT.distM], ALL_TURNS);
  ground.taken.pop();
  let top = Math.max(0, height(best)) + 1;
  for (let distM = RADAR_RING_M; distM <= RADAR_SEARCH_M; distM += RADAR_RING_M) {
    for (let i = 0; i < RADAR_BEARINGS; i++) {
      const p = destination(centre, (360 * i) / RADAR_BEARINGS, distM);
      const h = height(p);
      if (h > top && isClear(ground, p)) {
        best = p;
        top = h;
      }
    }
  }
  ground.taken.push(best);
  return best;
}

/** Two places on opposite sides of the centre, turned together until both are on land. */
function oppositePair(ground: Ground, centre: LonLat, bearingDeg: number): [LonLat, LonLat] {
  for (const turn of TURNS) {
    const a = destination(centre, bearingDeg + turn, MEDIUM_DISTANCE_M);
    const b = destination(centre, bearingDeg + turn + 180, MEDIUM_DISTANCE_M);
    if (isGood(ground, a) && isGood(ground, b)) {
      ground.taken.push(a, b);
      return [a, b];
    }
  }
  return [
    place(ground, centre, bearingDeg, [MEDIUM_DISTANCE_M]),
    place(ground, centre, bearingDeg + 180, [MEDIUM_DISTANCE_M]),
  ];
}

/**
 * Sites at and around `center` (moved to the nearest land if it is at sea), a
 * Blue laydown with every battery on `auto`, and an attack of the given
 * difficulty, for which the fans are laid out (see `faceAttack`). `allowed` limits
 * the kinds that attack (see `generateAttack`). Deterministic for the same arguments.
 */
export function quickStart(
  center: LonLat,
  difficulty: Difficulty,
  seed: number,
  terrain: HeightField,
  catalog?: Catalog,
  allowed?: readonly ThreatKind[],
): Scenario {
  const whole = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  const rng = mulberry32(whole ^ 0x9a7d);
  const jitter = (): number => 30 * rng() - 15;
  const ground: Ground = { terrain, taken: [] };

  const city = nearestLand(ground, center) ?? { lon: center.lon, lat: center.lat };
  ground.taken.push(city);
  const airfield = place(ground, city, 90, [6000, 5500, 6500, 5000, 7000]);
  const power = place(ground, city, 315, [5000, 4500, 5500, 4000, 6000]);
  const site = (id: string, kind: SiteKind, pos: LonLat) => ({ id, kind, pos });
  const sites = [site('s1', 'city', city), site('s2', 'airfield', airfield), site('s3', 'power', power)];

  const defences: ScenarioDefence[] = [];
  const add = (kind: DefenceKind, pos: LonLat): void => {
    defences.push({ id: `d${defences.length + 1}`, kind, pos, mode: 'auto' });
  };
  add('radar', radarSite(ground, city));
  add('longRange', place(ground, city, 215 + jitter(), BATTERY_DISTANCES_M, ALL_TURNS));
  add('highAltitude', place(ground, city, 25 + jitter(), BATTERY_DISTANCES_M, ALL_TURNS));
  for (const pos of oppositePair(ground, city, 60 + jitter())) add('mediumRange', pos);
  const beside = (of: LonLat, bearingDeg: number): LonLat =>
    place(ground, of, bearingDeg + jitter(), BESIDE_DISTANCES_M, ALL_TURNS);
  add('shortRange', beside(city, 135));
  add('shortRange', beside(airfield, 200));
  add('gun', beside(power, 60));
  add('gun', beside(city, 300));

  const laydown: Scenario = { version: 1, name: 'Quick start', seed: whole, sites, defences, launchers: [] };
  const attacked = generateAttack(laydown, difficulty, terrain, catalog, allowed);
  return faceAttack(attacked, catalogFor(attacked, catalog));
}
