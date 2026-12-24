/**
 * What a battery or gun is doing about the threats now, to be told to the player. It reads
 * the run through the same conditions the shooting uses (`weapons.ts`) and changes nothing;
 * no rule depends on it.
 */
import { distance } from './geo';
import { changingFans, looksAt } from './seeing';
import type { FiringState, GunSpec, MissileSpec } from './types';
import { canHit, covered, gunTarget, heightAbove, heightFault, moreUrgent, nextShare, standDown, tooFar, waitingFor } from './weapons';
import type { Defence, Threat, World } from './world';

type Block = 'taken' | 'high' | 'low' | 'far' | 'fan' | 'unseen';

/**
 * All that stands between the weapon and the threat, in the order the player is told. The fan comes
 * before the height and the distance: those change by themselves, the fan only if the player changes it.
 */
function blocks(world: World, d: Defence, weapon: MissileSpec | GunSpec, threat: Threat): Block[] {
  const found: Block[] = [];
  // Guns do not share: they shoot at what an interceptor is already going for.
  if (weapon.type === 'missile' && covered(threat)) found.push('taken');
  if (!looksAt(world, d, threat.vec)) found.push('fan');
  const height = heightFault(weapon, heightAbove(world, threat));
  if (height) found.push(height);
  if (tooFar(d, weapon, threat)) found.push('far');
  if (!threat.seen) found.push('unseen');
  return found;
}

/** The threat named last keeps being named until another is this much nearer: 0.8 is a fifth. */
const KEEP_FACTOR = 0.8;

interface Candidate {
  readonly threat: Threat;
  readonly blocks: readonly Block[];
  /** In a straight line from the battery, metres. */
  readonly range: number;
}

/** One under the height band comes last: it is taking off, or has got through. */
function standing({ blocks }: Candidate): number {
  if (blocks[0] === 'taken') return 3;
  if (blocks.includes('low')) return 2;
  return blocks.length > 0 ? 1 : 0;
}

/**
 * Nearest to being shot at: one with nothing in the way, else the closest one that no other
 * battery has. The one named before counts as closer than it is, so that the answer stays put.
 */
function nearest(candidates: readonly Candidate[], keep: number | undefined): Candidate | undefined {
  const range = (c: Candidate): number => (c.threat.id === keep ? c.range * KEEP_FACTOR : c.range);
  return [...candidates].sort(
    (a, b) => standing(a) - standing(b) || range(a) - range(b) || moreUrgent(a.threat, b.threat),
  )[0];
}

export function firingState(world: World, d: Defence, keep?: number): FiringState | null {
  const weapon = d.spec.weapon;
  if (!weapon) return null;
  const down = standDown(d);
  if (down) return { is: down };
  if (changingFans(world, d)) return { is: 'switching', seconds: d.switching };

  const threats = world.threats.filter((t) => t.alive && canHit(weapon, t));
  if (threats.length === 0) return { is: 'noThreat' };
  const waiting = waitingFor(world, d, weapon);
  if (!waiting) {
    const target = weapon.type === 'gun' ? gunTarget(world, d, weapon) : nextShare(world, d);
    if (target) return { is: 'firing', threatId: target.id, kind: target.kind };
  }

  // What this battery's own interceptors are dealing with needs no explaining.
  const mine = (t: Threat): boolean => covered(t) && world.interceptors.some((i) => i.battery === d && i.target === t);
  const rest = threats
    .filter((t) => !mine(t))
    .map((threat) => ({ threat, blocks: blocks(world, d, weapon, threat), range: distance(d.mast, threat.vec) }));
  const best = nearest(rest, keep);
  if (!best) return { is: 'engaging' };

  const { threat } = best;
  const ref = { threatId: threat.id, kind: threat.kind };
  const block = best.blocks[0];
  switch (block) {
    case undefined:
      // In reach and nothing in the way: either this one is not ready, or the others come first.
      if (waiting === 'reloading') return { is: waiting, ...ref, seconds: d.reload };
      return { is: waiting ?? 'taken', ...ref };
    case 'high':
    case 'low': {
      const limitKm = block === 'high' ? weapon.maxTargetKm : weapon.minTargetKm;
      return { is: block, ...ref, heightKm: heightAbove(world, threat) / 1000, limitKm };
    }
    case 'far':
      return { is: block, ...ref, distanceKm: best.range / 1000, rangeKm: weapon.rangeKm };
    case 'fan':
      return { is: block, ...ref, fan: d.fan ?? 1 };
    default:
      return { is: block, ...ref };
  }
}
