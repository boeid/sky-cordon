/** Pure helpers used before a run. */
import { DEFAULT_CATALOG, catalogFor } from './catalog';
import { arcFlightPoint, makeArcFlight, makeLowFlight, stepFlight } from './flight';
import type { FlightPoint } from './flight';
import { fromVec } from './geo';
import { DT } from './rules';
import { findTarget, orderProblem } from './orders';
import { surfaceAt } from './terrain';
import type { HeightField } from './terrain';
import type { Catalog, GeoPos, LonLat, Problem, Scenario, ScenarioLauncher, ThreatKind } from './types';

function duplicates(ids: readonly string[], what: string): Problem[] {
  const seen = new Set<string>();
  const problems: Problem[] = [];
  for (const id of ids) {
    if (seen.has(id)) problems.push({ code: 'duplicateId', id, message: `Duplicate ${what} id "${id}"` });
    seen.add(id);
  }
  return problems;
}

function orderProblems(scenario: Scenario, launcher: ScenarioLauncher, catalog: Catalog): Problem[] {
  const spec = catalog.launchers[launcher.kind];
  const problems: Problem[] = [];
  for (const order of launcher.orders) {
    const at = { id: order.id, launcherId: launcher.id };
    const reason = orderProblem(spec, launcher.pos, order, findTarget(scenario, order.targetId));
    if (reason === 'missingTarget') {
      problems.push({ ...at, code: reason, message: `Order "${order.id}" has no target "${order.targetId}"` });
    } else if (reason) {
      const reach = `${spec.minReachKm}-${spec.maxReachKm} km`;
      problems.push({ ...at, code: reason, message: `Order "${order.id}" is outside the ${reach} reach` });
    }
    if (order.count > spec.maxPerOrder) {
      problems.push({ ...at, code: 'overMaximum', message: `Order "${order.id}" exceeds ${spec.maxPerOrder} rounds` });
    }
    const whole = Number.isInteger(order.count) && order.count >= 1;
    const times = [order.startTime, order.interval].every((t) => Number.isFinite(t) && t >= 0);
    if (!whole || !times) {
      problems.push({ ...at, code: 'badValue', message: `Order "${order.id}" has an invalid count or time` });
    }
  }
  return problems;
}

export function validateScenario(scenario: Scenario, catalog?: Catalog): Problem[] {
  const numbers = catalogFor(scenario, catalog);
  const placed = [...scenario.sites, ...scenario.defences, ...scenario.launchers].map((x) => x.id);
  const orders = scenario.launchers.flatMap((l) => l.orders.map((o) => o.id));
  return [
    ...duplicates(placed, 'object'),
    ...duplicates(orders, 'order'),
    ...scenario.launchers.flatMap((l) => orderProblems(scenario, l, numbers)),
  ];
}

/** A whole second is a whole number of these, so heights come out as in a run. */
const PREVIEW_STEP_S = 0.25;
/** Longer flights are previewed in coarser steps, to stay quick for any catalogue. */
const PREVIEW_MAX_STEPS = 40_000;
/**
 * Where a low flight is this far down into its clearance, a step is cut into the
 * simulation's own steps, so that a crest it only just clips is not stepped over.
 */
const TIGHT_SHARE = 0.75;

function toGeo(point: FlightPoint): GeoPos {
  const { lon, lat } = fromVec(point.unit);
  return { lon, lat, h: point.h };
}

/** Evenly picks `count` of the points, always keeping both ends. */
function thin(points: readonly GeoPos[], count: number): GeoPos[] {
  if (points.length <= count) return [...points];
  return Array.from({ length: count }, (_, i) => points[Math.round((i * (points.length - 1)) / (count - 1))] as GeoPos);
}

/**
 * The arc or route a threat would fly (without rocket scatter). A low route ends
 * early where the threat would crash. Give the scenario's catalogue if it has one.
 */
export function previewPath(
  kind: ThreatKind,
  from: LonLat,
  to: LonLat,
  waypoints: readonly LonLat[],
  terrain: HeightField,
  samples?: number,
  catalog: Catalog = DEFAULT_CATALOG,
): GeoPos[] {
  const spec = catalog.launchers[kind];
  if (spec.flight.type === 'arc') {
    const flight = makeArcFlight(spec.flight, spec.speed, from, to, terrain);
    const n = Math.max(2, Math.floor(samples ?? 64));
    return Array.from({ length: n }, (_, i) => toGeo(arcFlightPoint(flight, (flight.duration * i) / (n - 1))));
  }
  const flight = makeLowFlight(spec.flight, spec.speed, from, waypoints, to, terrain);
  let point = stepFlight(flight, 0, 0, terrain);
  let geo = toGeo(point);
  const points = [geo];
  let dt = PREVIEW_STEP_S;
  while (flight.duration / dt > PREVIEW_MAX_STEPS) dt *= 2;
  const fine = Math.round(PREVIEW_STEP_S / DT);
  const tightBelow = TIGHT_SHARE * spec.flight.clearanceM;
  for (let i = 1; !point.crashed && (i - 1) * dt < flight.duration; i++) {
    const tight = dt === PREVIEW_STEP_S && geo.h - surfaceAt(terrain, geo.lon, geo.lat) < tightBelow;
    const parts = tight ? fine : 1;
    for (let k = 1; k <= parts; k++) {
      const age = (i - 1 + k / parts) * dt;
      point = stepFlight(flight, age, dt / parts, terrain);
      if (point.crashed || age >= flight.duration) break;
    }
    geo = toGeo(point);
    points.push(geo);
  }
  return thin(points, Math.max(2, Math.floor(samples ?? 128)));
}
