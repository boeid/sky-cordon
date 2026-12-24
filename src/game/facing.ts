/** Where the fans of a sensor are pointed when the player has not said. */
import { bearing, fromVec, groundDistance, normalize, toVec } from './geo';
import { bearingInSector, normalDegrees, sectorOf } from './sector';
import type { Catalog, DefenceSpec, LonLat, Scenario, ScenarioDefence } from './types';

/** A middle nearer than this is where the unit stands: there is no bearing to it. */
const HERE_M = 1;
/** Points whose directions cancel out to less than this (opposite ends of the Earth) have no middle. */
const NO_MIDDLE = 1e-9;

interface Weighted {
  readonly pos: LonLat;
  readonly weight: number;
}

/** The point in the middle of them on the globe, so also across the antimeridian and over a pole. */
export function middleOf(points: readonly Weighted[]): LonLat | null {
  let x = 0;
  let y = 0;
  let z = 0;
  let total = 0;
  for (const { pos, weight } of points) {
    const unit = normalize(toVec(pos.lon, pos.lat, 0));
    x += unit[0] * weight;
    y += unit[1] * weight;
    z += unit[2] * weight;
    total += weight;
  }
  if (!(total > 0) || !(Math.hypot(x, y, z) > NO_MIDDLE * total)) return null;
  const { lon, lat } = fromVec([x, y, z]);
  return { lon, lat };
}

function bearingTo(from: LonLat, to: LonLat | null): number | null {
  return to && groundDistance(from, to) >= HERE_M ? normalDegrees(bearing(from, to)) : null;
}

/**
 * The first facing of a fan defence newly put at `pos`: towards the middle of the Red
 * launchers, else straight away from the middle of the Blue sites, else north.
 */
export function defaultFacing(pos: LonLat, scenario: Pick<Scenario, 'sites' | 'launchers'>): number {
  const towardsRed = bearingTo(pos, middleOf(scenario.launchers.map((l) => ({ pos: l.pos, weight: 1 }))));
  if (towardsRed !== null) return towardsRed;
  const towardsBlue = bearingTo(pos, middleOf(scenario.sites.map((s) => ({ pos: s.pos, weight: 1 }))));
  return towardsBlue === null ? 0 : normalDegrees(towardsBlue + 180);
}

interface Direction {
  readonly bearingDeg: number;
  readonly rounds: number;
}

/** Where the rounds come from, seen from `pos`: of the kinds the unit can hit, or of all kinds when it can hit none sent. */
function attackSeenFrom(pos: LonLat, scenario: Scenario, spec: DefenceSpec): Direction[] {
  const all = scenario.launchers.flatMap((l) => {
    const bearingDeg = bearingTo(pos, l.pos);
    const rounds = l.orders.reduce((sum, o) => sum + o.count, 0);
    return bearingDeg === null || !(rounds > 0) ? [] : [{ kind: l.kind, bearingDeg, rounds }];
  });
  const hits = all.filter((d) => (spec.weapon?.hitChance[d.kind] ?? 0) > 0);
  return hits.length > 0 ? hits : all;
}

/** The facing whose fan takes in the most rounds, in the middle of what it takes in; null when there are none. */
function bestFacing(directions: readonly Direction[], sectorDeg: number): number | null {
  let best: { rounds: number; facingDeg: number } | null = null;
  // Some best fan has a launcher on its left edge, so trying each of them there is enough.
  for (const edge of directions) {
    let rounds = 0;
    let width = 0;
    for (const d of directions) {
      const off = normalDegrees(d.bearingDeg - edge.bearingDeg);
      if (off > sectorDeg) continue;
      rounds += d.rounds;
      width = Math.max(width, off);
    }
    if (!best || rounds > best.rounds) best = { rounds, facingDeg: normalDegrees(edge.bearingDeg + width / 2) };
  }
  return best ? best.facingDeg : null;
}

/**
 * The scenario with the fans of every fan defence laid out for the attack: fan 1 where it
 * takes in the most rounds the unit can hit, fan 2 where it takes in the most of the rest,
 * else opposite. For a ready-made defence only: fans never turn by themselves.
 */
export function faceAttack(scenario: Scenario, catalog: Catalog): Scenario {
  const turn = (d: ScenarioDefence): ScenarioDefence => {
    const spec = catalog.defences[d.kind];
    if (!sectorOf(spec, d)) return d;
    const attack = attackSeenFrom(d.pos, scenario, spec);
    const facingDeg = bestFacing(attack, spec.sectorDeg) ?? defaultFacing(d.pos, scenario);
    const rest = attack.filter((a) => !bearingInSector(a.bearingDeg, facingDeg, spec.sectorDeg));
    return { ...d, facingDeg, facing2Deg: bestFacing(rest, spec.sectorDeg) ?? normalDegrees(facingDeg + 180) };
  };
  return { ...scenario, defences: scenario.defences.map(turn) };
}
