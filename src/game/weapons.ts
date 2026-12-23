/** Choosing targets for batteries and guns. */
import { distance } from './geo';
import { spawnDebris } from './debris';
import { launchInterceptor } from './interceptors';
import { FIRE_EVERY_STEPS, STEPS_PER_SECOND } from './rules';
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

/** Priority first, then the least time to impact, then the nearest. */
function better(a: Threat, aRange: number, b: Threat, bRange: number): boolean {
  if (a.priority !== b.priority) return a.priority;
  if (a.timeToImpact !== b.timeToImpact) return a.timeToImpact < b.timeToImpact;
  return aRange < bRange;
}

function pickTarget(
  world: World,
  d: Defence,
  weapon: WeaponBase,
  allowed: (threat: Threat) => boolean,
): Threat | null {
  const rangeM = weapon.rangeKm * 1000;
  let best: Threat | null = null;
  let bestRange = Infinity;
  for (const threat of world.threats) {
    if (!threat.alive || !threat.seen || !(weapon.hitChance[threat.kind] > 0) || !allowed(threat)) continue;
    const range = distance(d.mast, threat.vec);
    if (range > rangeM) continue;
    if (best && !better(threat, range, best, bestRange)) continue;
    if (!inHeightBand(world, weapon, threat)) continue;
    best = threat;
    bestRange = range;
  }
  return best;
}

function spend(world: World, d: Defence, weapon: WeaponBase): void {
  d.ammo--;
  d.readyStep = world.step + Math.round(weapon.reloadS * STEPS_PER_SECOND);
}

function fireGun(world: World, d: Defence, weapon: GunSpec): void {
  const threat = pickTarget(world, d, weapon, () => true);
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

function wanted(threat: Threat): number {
  return threat.priority ? 2 : 1;
}

function operate(world: World, d: Defence): void {
  const weapon = d.spec.weapon;
  if (!weapon || !ready(world, d, weapon)) return;
  if (weapon.type === 'gun') {
    fireGun(world, d, weapon);
    return;
  }
  const threat = pickTarget(world, d, weapon, (t) => t.assigned < wanted(t));
  if (!threat) return;
  spend(world, d, weapon);
  launchInterceptor(world, d, threat);
}

/** Every battery and gun looks four times a second, staggered by its place in the list. */
export function operateDefences(world: World): void {
  if (world.threats.length === 0) return;
  for (let i = 0; i < world.defences.length; i++) {
    if ((world.step + i) % FIRE_EVERY_STEPS === 0) operate(world, world.defences[i] as Defence);
  }
}
