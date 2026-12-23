/** Falling fragments. They are for show and do no damage. */
import { add, attitude, fromVec, length, scale } from './geo';
import {
  DEBRIS_COUNT,
  DEBRIS_DRAG,
  DEBRIS_INHERIT,
  DEBRIS_LIFE_S,
  DEBRIS_SPREAD_SPEED,
  DT,
  GRAVITY,
  MAX_TERRAIN_M,
} from './rules';
import { surfaceAt } from './terrain';
import type { ThreatKind, Vec3 } from './types';
import { emit, now } from './world';
import type { Fragment, World } from './world';

/** A point drawn evenly from a ball of the given radius. */
function randomInBall(world: World, radius: number): Vec3 {
  const z = 2 * world.rng() - 1;
  const around = 2 * Math.PI * world.rng();
  const r = radius * Math.cbrt(world.rng());
  const side = Math.sqrt(Math.max(0, 1 - z * z));
  return [r * side * Math.cos(around), r * side * Math.sin(around), r * z];
}

function orient(fragment: Fragment): void {
  const a = attitude(fragment.pos, fragment.velocity);
  fragment.headingDeg = a.headingDeg;
  fragment.pitchDeg = a.pitchDeg;
  fragment.speed = a.speed;
}

export function spawnDebris(world: World, at: Vec3, threatVelocity: Vec3, kind: ThreatKind): void {
  const pos = fromVec(at);
  for (let i = 0; i < DEBRIS_COUNT; i++) {
    const kick = randomInBall(world, DEBRIS_SPREAD_SPEED);
    const fragment: Fragment = {
      id: world.nextId++,
      kind,
      pos,
      headingDeg: 0,
      pitchDeg: 0,
      speed: 0,
      vec: at,
      velocity: add(scale(threatVelocity, DEBRIS_INHERIT), kick),
      age: 0,
      alive: true,
    };
    orient(fragment);
    world.debris.push(fragment);
  }
}

function moveFragment(f: Fragment): void {
  const pull = GRAVITY / length(f.vec);
  const drag = DEBRIS_DRAG * length(f.velocity);
  const [vx, vy, vz] = f.velocity;
  f.velocity = [
    vx - (pull * f.vec[0] + drag * vx) * DT,
    vy - (pull * f.vec[1] + drag * vy) * DT,
    vz - (pull * f.vec[2] + drag * vz) * DT,
  ];
  f.vec = add(f.vec, scale(f.velocity, DT));
  f.age += DT;
  f.pos = fromVec(f.vec);
  orient(f);
}

export function moveDebris(world: World): void {
  for (const f of world.debris) {
    moveFragment(f);
    const { lon, lat, h } = f.pos;
    const ground = h < MAX_TERRAIN_M ? surfaceAt(world.terrain, lon, lat) : null;
    if (ground !== null && h <= ground) {
      f.alive = false;
      f.pos = { lon, lat, h: ground };
      emit(world, { type: 'debrisLanded', time: now(world), debrisId: f.id, kind: f.kind, pos: f.pos });
    } else if (f.age >= DEBRIS_LIFE_S - 1e-6) {
      f.alive = false;
    }
  }
}
