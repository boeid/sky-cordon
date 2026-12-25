/** Launching threats and moving them. */
import { makeFlight, peekFlight, stepFlight } from './flight';
import type { Flight, FlightPoint } from './flight';
import { EARTH_RADIUS_M, attitude, destination, fromVec, scale, sub } from './geo';
import type { Target } from './orders';
import { DT, STEPS_PER_SECOND, STRIKE_GAP_S } from './rules';
import type { LonLat } from './types';
import { emit, now, stepFor } from './world';
import type { OrderRun, Threat, World } from './world';

const STRIKE_GAP_STEPS = stepFor(STRIKE_GAP_S);

/** The step a strike's round is due at when nothing holds it up. */
function plannedStep(order: OrderRun, round: number): number {
  return stepFor(order.startTime + round * order.interval);
}

/**
 * The strike a launcher sends from next: the one whose round has been due the longest, among equals
 * the one with fewer rounds launched, then the first in the list. Null when it has nothing left.
 */
function nextStrike(strikes: readonly OrderRun[]): OrderRun | null {
  let next: OrderRun | null = null;
  for (const order of strikes) {
    if (order.done || order.skip) continue;
    if (!next || order.due < next.due || (order.due === next.due && order.launched < next.launched)) next = order;
  }
  return next;
}

/** The step at which the next round of this strike leaves, if it is its turn: after another strike it waits. */
function launchStep(order: OrderRun): number {
  const { lastStrike, lastStep } = order.launcher;
  return order.id === lastStrike ? order.due : Math.max(order.due, lastStep + STRIKE_GAP_STEPS);
}

/** The step of the next launch of any launcher, or Infinity. */
function nextLaunchStep(world: World): number {
  let next = Infinity;
  for (const strikes of world.orders) {
    const order = nextStrike(strikes);
    if (order) next = Math.min(next, launchStep(order));
  }
  return next;
}

/** The next step with a launch or a skip due, or Infinity. */
export function nextOrderStep(world: World): number {
  const skips = world.orders.some((strikes) => strikes.some((o) => !o.done && o.skip));
  return skips ? world.step : nextLaunchStep(world);
}

/** The time on the clock at which the next launch happens: launches fall on whole steps. */
export function nextLaunchTime(world: World): number | null {
  const next = nextLaunchStep(world);
  return next === Infinity ? null : next / STEPS_PER_SECOND;
}

/** The target position, moved by a random offset inside the scatter disc. */
function aimPoint(world: World, order: OrderRun, target: Target): LonLat {
  const profile = order.spec.flight;
  if (profile.type !== 'arc' || profile.scatterM <= 0) return target.pos;
  const heading = 360 * world.rng();
  const offset = profile.scatterM * Math.sqrt(world.rng());
  return destination(target.pos, heading, offset);
}

function place(threat: Threat, point: FlightPoint): void {
  const ground = fromVec(point.unit);
  threat.vec = scale(point.unit, EARTH_RADIUS_M + point.h);
  threat.pos = { lon: ground.lon, lat: ground.lat, h: point.h };
}

function orient(threat: Threat): void {
  const a = attitude(threat.pos, threat.velocity);
  threat.headingDeg = a.headingDeg;
  threat.pitchDeg = a.pitchDeg;
  threat.speed = a.speed;
}

/** Velocity at launch, looked up one step ahead without moving the real flight. */
function launchVelocity(world: World, flight: Flight, threat: Threat): void {
  const ahead = peekFlight(flight, DT, world.terrain);
  threat.velocity = scale(sub(scale(ahead.unit, EARTH_RADIUS_M + ahead.h), threat.vec), 1 / DT);
  orient(threat);
}

function launch(world: World, order: OrderRun, target: Target): void {
  const from = order.launcher.pos;
  const aim = aimPoint(world, order, target);
  const flight = makeFlight(order.spec, from, order.waypoints, aim, world.terrain);
  const threat: Threat = {
    id: world.nextId++,
    kind: order.launcher.kind,
    launcherId: order.launcher.id,
    orderId: order.id,
    targetId: order.targetId,
    pos: from,
    headingDeg: 0,
    pitchDeg: 0,
    speed: 0,
    seen: false,
    priority: false,
    assigned: 0,
    timeToImpact: flight.duration,
    spec: order.spec,
    target,
    flight,
    launchStep: world.step,
    age: 0,
    vec: [0, 0, 0],
    prevVec: [0, 0, 0],
    velocity: [0, 0, 0],
    crashed: false,
    alive: true,
    everSeen: false,
    lastSeenStep: 0,
    lastSensor: null,
  };
  place(threat, stepFlight(flight, 0, 0, world.terrain));
  threat.prevVec = threat.vec;
  launchVelocity(world, flight, threat);
  world.threats.push(threat);
  // The next round follows this one by the planned time, however late this one is.
  order.due = world.step + plannedStep(order, order.launched + 1) - plannedStep(order, order.launched);
  order.launched++;
  order.done = order.launched >= order.count;
  order.launcher.lastStep = world.step;
  order.launcher.lastStrike = order.id;
  order.launcher.launched++;
  order.launcher.remaining--;
  world.tally.threats[threat.kind].launched++;
  emit(world, {
    type: 'launch', time: now(world), threatId: threat.id, kind: threat.kind, pos: threat.pos,
    launcherId: threat.launcherId, orderId: threat.orderId, targetId: threat.targetId,
  });
}

function skipOrder(world: World, order: OrderRun): void {
  order.done = true;
  if (!order.skip) return;
  emit(world, {
    type: 'orderSkipped', time: now(world), pos: order.launcher.pos, kind: order.launcher.kind,
    launcherId: order.launcher.id, orderId: order.id, targetId: order.targetId, reason: order.skip,
  });
}

export function launchDue(world: World): void {
  for (const strikes of world.orders) {
    for (const order of strikes) {
      if (!order.done && (order.skip || !order.target)) skipOrder(world, order);
    }
    // Rounds of one strike may leave together, so the turn is looked up again after each.
    let order = nextStrike(strikes);
    while (order?.target && launchStep(order) <= world.step) {
      launch(world, order, order.target);
      order = nextStrike(strikes);
    }
  }
}

export function moveThreats(world: World): void {
  for (const threat of world.threats) {
    threat.age = (world.step - threat.launchStep) / STEPS_PER_SECOND; // not a running sum, which would drift
    const point = stepFlight(threat.flight, threat.age, DT, world.terrain);
    threat.prevVec = threat.vec;
    place(threat, point);
    threat.velocity = scale(sub(threat.vec, threat.prevVec), 1 / DT);
    threat.crashed = point.crashed;
    threat.timeToImpact = Math.max(0, threat.flight.duration - threat.age);
    orient(threat);
  }
}
