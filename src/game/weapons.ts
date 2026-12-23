/** Choosing targets for batteries and guns. */
import { distance } from './geo';
import { spawnDebris } from './debris';
import { launchInterceptor } from './interceptors';
import { FIRE_EVERY_STEPS, SAME_CHANCE, STEPS_PER_SECOND } from './rules';
import { looksAt } from './seeing';
import { surfaceAt } from './terrain';
import type { GunSpec, WeaponBase } from './types';
import { emit, now } from './world';
import type { Defence, Threat, World } from './world';

function ready(world: World, d: Defence, weapon: WeaponBase): boolean {
  return d.alive && d.mode === 'auto' && d.ammo > 0 && world.step >= d.readyStep && d.busyChannels < weapon.channels;
}

/** The target-height band is measured above the ground (or sea) under the threat. */
function inHeightBand(world: World, weapon: WeaponBase, threat: Threat): boolean {
  const { lon, lat, h } = threat.pos;
  const above = h - surfaceAt(world.terrain, lon, lat);
  // The small tolerance keeps a threat at exactly the band edge inside it despite rounding.
  return above >= weapon.minTargetKm * 1000 - 0.01 && above <= weapon.maxTargetKm * 1000 + 0.01;
}

/** Whether the threat lies where this weapon can shoot. A unit with fans shoots only into the one that is on, whoever sees the threat. */
function canReach(world: World, d: Defence, weapon: WeaponBase, threat: Threat): boolean {
  return (
    weapon.hitChance[threat.kind] > 0 &&
    distance(d.mast, threat.vec) <= weapon.rangeKm * 1000 &&
    inHeightBand(world, weapon, threat) &&
    looksAt(world, d, threat.vec)
  );
}

/** Priority first, then the least time to impact. */
function moreUrgent(a: Threat, b: Threat): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1;
  return a.timeToImpact - b.timeToImpact || a.id - b.id;
}

function spend(world: World, d: Defence, weapon: WeaponBase): void {
  d.ammo--;
  d.readyStep = world.step + Math.round(weapon.reloadS * STEPS_PER_SECOND);
}

function fireGun(world: World, d: Defence, weapon: GunSpec): void {
  const inReach = world.threats.filter((t) => t.alive && t.seen && canReach(world, d, weapon, t));
  const threat = inReach.sort((a, b) => moreUrgent(a, b))[0];
  if (!threat) return;
  spend(world, d, weapon);
  world.tally.gun.bursts++;
  const ref = { time: now(world), threatId: threat.id, kind: threat.kind, pos: threat.pos };
  if (world.rng() < weapon.hitChance[threat.kind]) {
    threat.alive = false;
    world.tally.gun.hits++;
    world.tally.threats[threat.kind].destroyed++;
    emit(world, { type: 'intercept', ...ref, by: 'gun', defenceId: d.id, interceptorId: null });
    spawnDebris(world, threat.vec, threat.velocity, threat.kind);
  } else {
    emit(world, { type: 'gunBurst', ...ref, defenceId: d.id, from: d.pos });
  }
}

/** Interceptors to keep on the way to a threat: one at a time, or two when the player gives it priority. */
function wanted(threat: Threat): number {
  return threat.priority ? 2 : 1;
}

/** The battery to take a threat: the nearest of those that are about as likely to hit it as any of them. */
function bestPlaced(world: World, batteries: readonly Defence[], threat: Threat): Defence | null {
  const chance = (d: Defence): number => d.spec.weapon?.hitChance[threat.kind] ?? 0;
  const able = batteries.filter((d) => d.spec.weapon && canReach(world, d, d.spec.weapon, threat));
  const top = able.reduce((most, d) => Math.max(most, chance(d)), 0);
  let best: Defence | null = null;
  let bestRange = Infinity;
  for (const d of able) {
    const range = distance(d.mast, threat.vec);
    if (chance(d) < top - SAME_CHANCE || range >= bestRange) continue;
    best = d;
    bestRange = range;
  }
  return best;
}

/** True when a battery can take on nothing more: every channel is in use, or its last interceptor is gone. */
function overwhelmed(d: Defence): boolean {
  return d.ammo === 0 || d.busyChannels >= (d.spec.weapon?.channels ?? 0);
}

/**
 * The batteries talk to each other: no two go for the same threat. The most urgent threat
 * is given out first, to the battery best placed for it, the next one to the best placed of
 * the others, and so on. One that is reloading or has its hands full leaves its threats to
 * whoever else can reach them.
 */
function shareTargets(world: World): void {
  const batteries = world.defences.filter((d) => d.alive && d.mode === 'auto' && d.spec.weapon?.type === 'missile');
  const free = batteries.filter((d) => d.spec.weapon && ready(world, d, d.spec.weapon));
  if (free.length === 0) return;
  const open = world.threats.filter((t) => t.alive && t.seen && t.assigned < wanted(t)).sort(moreUrgent);
  for (const threat of open) {
    while (threat.assigned < wanted(threat)) {
      const d = bestPlaced(world, free, threat);
      if (!d?.spec.weapon) break;
      const first = threat.assigned === 0 ? bestPlaced(world, batteries, threat) : null;
      spend(world, d, d.spec.weapon);
      launchInterceptor(world, d, threat, first && first !== d && overwhelmed(first) ? first : null);
      free.splice(free.indexOf(d), 1);
      if (free.length === 0) return;
    }
  }
}

/** Batteries share out the threats four times a second. Guns look as often, each for itself, staggered by their place in the list. */
export function operateDefences(world: World): void {
  if (world.threats.length === 0) return;
  if (world.step % FIRE_EVERY_STEPS === 0) shareTargets(world);
  for (let i = 0; i < world.defences.length; i++) {
    const d = world.defences[i] as Defence;
    const weapon = d.spec.weapon;
    if (weapon?.type === 'gun' && (world.step + i) % FIRE_EVERY_STEPS === 0 && ready(world, d, weapon)) {
      fireGun(world, d, weapon);
    }
  }
}
