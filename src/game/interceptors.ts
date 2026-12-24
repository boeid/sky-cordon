import { spawnDebris } from './debris';
import { add, attitude, fromVec, normalize, scale, sub } from './geo';
import {
  closestApproach,
  interceptorSpeed,
  leadDirection,
  timeToTarget,
  turnLimit,
  turnToward,
} from './guidance';
import { DT, HIT_RADIUS_M, MAX_PATH_FACTOR, MAX_TERRAIN_M } from './rules';
import { surfaceAt } from './terrain';
import type { GeoPos, SelfDestructReason, Vec3 } from './types';
import { emit, now } from './world';
import type { Defence, Interceptor, Threat, World } from './world';

/** Starts at the battery, pointing straight up. `helped` is the battery it stands in for, if any. */
export function launchInterceptor(world: World, battery: Defence, target: Threat, helped: Defence | null = null): void {
  const weapon = battery.spec.weapon;
  if (weapon?.type !== 'missile') return;
  const vec = sub(battery.mast, scale(normalize(battery.mast), battery.spec.mastM));
  const up = normalize(vec);
  const interceptor: Interceptor = {
    id: world.nextId++,
    kind: battery.kind,
    defenceId: battery.id,
    threatId: target.id,
    threatKind: target.kind,
    hitChance: weapon.hitChance[target.kind],
    timeToTarget: timeToTarget(vec, weapon.speed, target.vec, target.velocity),
    pos: battery.pos,
    headingDeg: 0,
    pitchDeg: 90,
    speed: interceptorSpeed(weapon.speed, 0),
    battery,
    weapon,
    target,
    vec,
    direction: up,
    age: 0,
    flown: 0,
    alive: true,
  };
  world.interceptors.push(interceptor);
  target.assigned++;
  battery.busyChannels++;
  world.tally.interceptors.fired++;
  emit(world, {
    type: 'interceptorLaunched', time: now(world), threatId: target.id, kind: target.kind, pos: battery.pos,
    interceptorId: interceptor.id, defenceId: battery.id, defenceKind: battery.kind, helps: helped?.id ?? null,
  });
}

function remove(interceptor: Interceptor): void {
  interceptor.alive = false;
  interceptor.target.assigned--;
  interceptor.battery.busyChannels--;
}

function selfDestruct(world: World, it: Interceptor, reason: SelfDestructReason): void {
  remove(it);
  emit(world, {
    type: 'selfDestruct', time: now(world), pos: it.pos, interceptorId: it.id,
    defenceId: it.defenceId, threatId: it.threatId, reason,
  });
}

/** Steers and moves for one step; returns where the step started. */
function fly(it: Interceptor): Vec3 {
  const from = it.vec;
  const threat = it.target;
  it.age += DT;
  const speed = interceptorSpeed(it.weapon.speed, it.age);
  const wanted = leadDirection(from, it.direction, speed, threat.prevVec, threat.velocity);
  it.direction = turnToward(it.direction, wanted, turnLimit(it.weapon.turnDegS, it.age, DT));
  const velocity = scale(it.direction, speed);
  it.vec = add(from, scale(velocity, DT));
  it.flown += speed * DT;
  it.pos = fromVec(it.vec);
  const a = attitude(it.pos, velocity);
  it.headingDeg = a.headingDeg;
  it.pitchDeg = a.pitchDeg;
  it.speed = speed;
  it.timeToTarget = timeToTarget(it.vec, it.weapon.speed, threat.vec, threat.velocity);
  return from;
}

function lerp(a: Vec3, b: Vec3, u: number): Vec3 {
  return add(a, scale(sub(b, a), u));
}

/** The interceptor is within the hit radius: roll for it and remove it either way. */
function resolveHit(world: World, it: Interceptor, at: Vec3): void {
  const threat = it.target;
  const pos: GeoPos = fromVec(at);
  const ref = { time: now(world), threatId: threat.id, kind: threat.kind, pos };
  remove(it);
  if (world.rng() < it.weapon.hitChance[threat.kind]) {
    threat.alive = false;
    world.tally.interceptors.hits++;
    world.tally.threats[threat.kind].destroyed++;
    emit(world, { type: 'intercept', ...ref, by: 'interceptor', defenceId: it.defenceId, interceptorId: it.id });
    spawnDebris(world, at, threat.velocity, threat.kind);
  } else {
    world.tally.interceptors.misses++;
    emit(world, { type: 'miss', ...ref, defenceId: it.defenceId, interceptorId: it.id });
  }
}

function belowTerrain(world: World, pos: GeoPos): boolean {
  return pos.h < MAX_TERRAIN_M && pos.h < surfaceAt(world.terrain, pos.lon, pos.lat);
}

function stepInterceptor(world: World, it: Interceptor): void {
  const threat = it.target;
  if (!threat.alive) {
    selfDestruct(world, it, 'threatGone');
    return;
  }
  const from = fly(it);
  const approach = closestApproach(from, it.vec, threat.prevVec, threat.vec);
  if (approach.distance <= HIT_RADIUS_M) {
    resolveHit(world, it, lerp(threat.prevVec, threat.vec, approach.u));
  } else if (it.flown >= MAX_PATH_FACTOR * it.weapon.rangeKm * 1000) {
    selfDestruct(world, it, 'outOfRange');
  } else if (belowTerrain(world, it.pos)) {
    selfDestruct(world, it, 'ground');
  }
}

export function moveInterceptors(world: World): void {
  for (const it of world.interceptors) stepInterceptor(world, it);
}
