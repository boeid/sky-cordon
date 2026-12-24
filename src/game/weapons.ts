/** Choosing targets for batteries and guns. */
import { distance } from './geo';
import { spawnDebris } from './debris';
import { launchInterceptor } from './interceptors';
import { FIRE_EVERY_STEPS, SAME_CHANCE, STEPS_PER_SECOND } from './rules';
import { looksAt } from './seeing';
import { nextStand, spendFrom } from './stands';
import { surfaceAt } from './terrain';
import type { GunSpec, WeaponBase } from './types';
import { emit, now } from './world';
import type { Defence, Threat, World } from './world';

/*
 * The conditions of the shooting are small functions of their own: `firingState` tells the
 * player why a weapon is silent from these same ones, so the two cannot disagree.
 */

/** What keeps a unit from firing whatever is in the air, or null. */
export function standDown(d: Defence): 'destroyed' | 'holding' | 'empty' | null {
  if (!d.alive) return 'destroyed';
  if (d.mode !== 'auto') return 'holding';
  return d.ammo > 0 ? null : 'empty';
}

/** What makes a weapon that may fire wait for the moment, or null. */
export function waitingFor(world: World, d: Defence, weapon: WeaponBase): 'channels' | 'reloading' | null {
  if (d.busyChannels >= weapon.channels) return 'channels';
  return world.step < d.readyStep ? 'reloading' : null;
}

function ready(world: World, d: Defence, weapon: WeaponBase): boolean {
  return standDown(d) === null && waitingFor(world, d, weapon) === null;
}

export function canHit(weapon: WeaponBase, threat: Threat): boolean {
  return weapon.hitChance[threat.kind] > 0;
}

/** The target-height band is measured above the ground (or sea) under the threat. */
export function heightAbove(world: World, threat: Threat): number {
  const { lon, lat, h } = threat.pos;
  return h - surfaceAt(world.terrain, lon, lat);
}

export function heightFault(weapon: WeaponBase, aboveM: number): 'high' | 'low' | null {
  // The small tolerance keeps a threat at exactly the band edge inside it despite rounding.
  if (aboveM > weapon.maxTargetKm * 1000 + 0.01) return 'high';
  return aboveM < weapon.minTargetKm * 1000 - 0.01 ? 'low' : null;
}

export function tooFar(d: Defence, weapon: WeaponBase, threat: Threat): boolean {
  return distance(d.mast, threat.vec) > weapon.rangeKm * 1000;
}

/** Whether the threat lies where this weapon can shoot. A unit with fans shoots only into the one that is on, whoever sees the threat. */
function canReach(world: World, d: Defence, weapon: WeaponBase, threat: Threat): boolean {
  return (
    canHit(weapon, threat) &&
    !tooFar(d, weapon, threat) &&
    heightFault(weapon, heightAbove(world, threat)) === null &&
    looksAt(world, d, threat.vec)
  );
}

/** Priority first, then the least time to impact. */
export function moreUrgent(a: Threat, b: Threat): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1;
  return a.timeToImpact - b.timeToImpact || a.id - b.id;
}

/** The step at which what fires now can fire again. */
function reloaded(world: World, weapon: WeaponBase): number {
  return world.step + Math.round(weapon.reloadS * STEPS_PER_SECOND);
}

/** The threat a gun picks when it looks. */
export function gunTarget(world: World, d: Defence, weapon: GunSpec): Threat | undefined {
  return world.threats.filter((t) => t.alive && t.seen && canReach(world, d, weapon, t)).sort(moreUrgent)[0];
}

function fireGun(world: World, d: Defence, weapon: GunSpec): void {
  const threat = gunTarget(world, d, weapon);
  if (!threat) return;
  d.ammo--;
  d.readyStep = reloaded(world, weapon);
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

/** Enough interceptors are on the way to it: no battery takes it now. */
export function covered(threat: Threat): boolean {
  return threat.assigned >= wanted(threat);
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

/** True when a battery can take on nothing more: every channel is in use, or its last missile is gone. */
function overwhelmed(d: Defence): boolean {
  return d.ammo === 0 || d.busyChannels >= (d.spec.weapon?.channels ?? 0);
}

/**
 * The batteries talk to each other: no two go for the same threat. The most urgent threat
 * is given out first, to the battery best placed for it, the next one to the best placed of
 * the others, and so on. One that is reloading or has its hands full leaves its threats to
 * whoever else can reach them. `give` is told each choice; only the list `free` is changed here.
 */
function giveOut(world: World, free: Defence[], give: (d: Defence, threat: Threat) => void): void {
  const open = world.threats.filter((t) => t.alive && t.seen && !covered(t)).sort(moreUrgent);
  for (const threat of open) {
    // Counted here and not read back: `give` need not launch anything.
    for (let onIt = threat.assigned; onIt < wanted(threat); onIt++) {
      const d = bestPlaced(world, free, threat);
      if (!d) break;
      free.splice(free.indexOf(d), 1);
      give(d, threat);
    }
    if (free.length === 0) return;
  }
}

function sharers(world: World): Defence[] {
  return world.defences.filter((d) => d.alive && d.mode === 'auto' && d.spec.weapon?.type === 'missile');
}

function freeOf(world: World, batteries: readonly Defence[]): Defence[] {
  return batteries.filter((d) => d.spec.weapon && ready(world, d, d.spec.weapon));
}

/**
 * What a ready missile battery is about to be given: the sharing of the next look, done on
 * the threats as they are now and without firing. By then other batteries may have reloaded
 * or finished changing fans.
 */
export function nextShare(world: World, battery: Defence): Threat | null {
  const later: World = { ...world, step: (Math.floor(world.step / FIRE_EVERY_STEPS) + 1) * FIRE_EVERY_STEPS };
  let mine: Threat | null = null;
  giveOut(later, freeOf(later, sharers(later)), (d, threat) => {
    if (d === battery) mine = threat;
  });
  return mine;
}

function shareTargets(world: World): void {
  const batteries = sharers(world);
  const free = freeOf(world, batteries);
  if (free.length === 0) return;
  giveOut(world, free, (d, threat) => {
    const stand = nextStand(d, world.step);
    if (!d.spec.weapon || !stand) return;
    const first = threat.assigned === 0 ? bestPlaced(world, batteries, threat) : null;
    spendFrom(d, stand, reloaded(world, d.spec.weapon));
    launchInterceptor(world, d, stand, threat, first && first !== d && overwhelmed(first) ? first : null);
  });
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
