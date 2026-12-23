/** Where a fan sensor is pointed when the player has not said. */
import { bearing, fromVec, groundDistance, normalize, toVec } from './geo';
import { normalDegrees, sectorOf } from './sector';
import type { Catalog, LonLat, Scenario, ScenarioDefence } from './types';

/** A middle nearer than this is where the unit stands: there is no bearing to it. */
const HERE_M = 1;
/** Points whose directions cancel out to less than this (opposite ends of the Earth) have no middle. */
const NO_MIDDLE = 1e-9;

interface Weighted {
  readonly pos: LonLat;
  readonly weight: number;
}

/** The point in the middle of them on the globe, so also across the antimeridian and over a pole. */
function middleOf(points: readonly Weighted[]): LonLat | null {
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
 * The facing of a fan defence newly put at `pos`: towards the middle of the Red
 * launchers, else straight away from the middle of the Blue sites, else north.
 */
export function defaultFacing(pos: LonLat, scenario: Pick<Scenario, 'sites' | 'launchers'>): number {
  const towardsRed = bearingTo(pos, middleOf(scenario.launchers.map((l) => ({ pos: l.pos, weight: 1 }))));
  if (towardsRed !== null) return towardsRed;
  const towardsBlue = bearingTo(pos, middleOf(scenario.sites.map((s) => ({ pos: s.pos, weight: 1 }))));
  return towardsBlue === null ? 0 : normalDegrees(towardsBlue + 180);
}

/**
 * The scenario with every fan defence turned to the middle of the attack, each
 * launcher counting as many times as it has rounds to send.
 */
export function faceAttack(scenario: Scenario, catalog: Catalog): Scenario {
  const rounds = scenario.launchers.map((l) => ({
    pos: l.pos,
    weight: l.orders.reduce((sum, o) => sum + o.count, 0),
  }));
  const middle = middleOf(rounds);
  const turn = (d: ScenarioDefence): ScenarioDefence =>
    sectorOf(catalog.defences[d.kind], d)
      ? { ...d, facingDeg: bearingTo(d.pos, middle) ?? defaultFacing(d.pos, scenario) }
      : d;
  return { ...scenario, defences: scenario.defences.map(turn) };
}
