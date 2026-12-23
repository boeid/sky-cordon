import { routeLength } from './flight';
import { REACH_TOLERANCE_M } from './rules';
import type { LauncherSpec, LonLat, Scenario, SkipReason, StrikeOrder } from './types';

export interface Target {
  id: string;
  type: 'site' | 'defence';
  pos: LonLat;
}

/**
 * Sites win over defences if a scenario reuses an id. The position is copied, so
 * editing the scenario afterwards does not move the target of a running simulation.
 */
export function findTarget(scenario: Scenario, id: string): Target | null {
  const site = scenario.sites.find((s) => s.id === id);
  if (site) return { id, type: 'site', pos: { ...site.pos } };
  const defence = scenario.defences.find((d) => d.id === id);
  if (defence) return { id, type: 'defence', pos: { ...defence.pos } };
  return null;
}

export function waypointsFor(spec: LauncherSpec, order: StrikeOrder): readonly LonLat[] {
  return spec.flight.type === 'low' ? (order.waypoints ?? []) : [];
}

/** Reach is measured along the route, so waypoints count towards it. */
export function withinReach(spec: LauncherSpec, routeM: number): boolean {
  return (
    routeM >= spec.minReachKm * 1000 - REACH_TOLERANCE_M && routeM <= spec.maxReachKm * 1000 + REACH_TOLERANCE_M
  );
}

export function orderProblem(
  spec: LauncherSpec,
  from: LonLat,
  order: StrikeOrder,
  target: Target | null,
): SkipReason | null {
  if (!target) return 'missingTarget';
  const length = routeLength([from, ...waypointsFor(spec, order), target.pos]);
  return withinReach(spec, length) ? null : 'outOfReach';
}
