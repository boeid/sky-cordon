/** Launching threats and moving them. */
import { makeFlight, peekFlight, stepFlight } from './flight';
import type { Flight, FlightPoint } from './flight';
import { EARTH_RADIUS_M, attitude, destination, fromVec, scale, sub } from './geo';
import type { Target } from './orders';
import { DT, STEPS_PER_SECOND } from './rules';
import type { LonLat } from './types';
import { emit, now } from './world';
import type { OrderRun, Threat, World } from './world';

/** The first step at which something due at `time` seconds happens. */
function stepFor(time: number): number {
  return Math.ceil(time * STEPS_PER_SECOND - 1e-6);
}

function launchTime(order: OrderRun): number {
  return order.startTime + order.launched * order.interval;
}

/** The next step with a launch or a skip due, or Infinity. */
export function nextOrderStep(world: World): number {
  let next = Infinity;
  for (const order of world.orders) {
    if (order.done) continue;
    next = Math.min(next, order.skip ? world.step : stepFor(launchTime(order)));
  }
  return next;
}

/** The time on the clock at which the next launch happens: launches fall on whole steps. */
export function nextLaunchTime(world: World): number | null {
  let next = Infinity;
  for (const order of world.orders) {
    if (!order.done && !order.skip) next = Math.min(next, stepFor(launchTime(order)));
  }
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
  for (const order of world.orders) {
    if (order.done) continue;
    if (order.skip || !order.target) {
      skipOrder(world, order);
      continue;
    }
    while (order.launched < order.count && stepFor(launchTime(order)) <= world.step) {
      launch(world, order, order.target);
      order.launched++;
    }
    order.done = order.launched >= order.count;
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
