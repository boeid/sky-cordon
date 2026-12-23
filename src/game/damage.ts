/** What happens when a threat arrives or flies into the ground. */
import { groundDistance } from './geo';
import { emit, now } from './world';
import type { Defence, Site, Threat, World } from './world';
import type { DamageEntry } from './types';

/** Full damage to the named target, half to anything else inside the blast. */
function damageTo(threat: Threat, type: DamageEntry['type'], object: Site | Defence): number {
  if (!object.alive || groundDistance(threat.pos, object.pos) > threat.spec.blastM) return 0;
  const named = threat.target.type === type && threat.target.id === object.id;
  return named ? threat.spec.damage : threat.spec.damage / 2;
}

function hurt(object: Site | Defence, type: DamageEntry['type'], amount: number): DamageEntry {
  const taken = Math.min(amount, object.hp);
  object.hp -= taken;
  object.alive = object.hp > 0;
  return { id: object.id, type, amount: taken, hp: object.hp };
}

export function impact(world: World, threat: Threat): void {
  const damage: DamageEntry[] = [];
  const lostSites: Site[] = [];
  const lostDefences: Defence[] = [];
  for (const site of world.sites) {
    const amount = damageTo(threat, 'site', site);
    if (amount <= 0) continue;
    damage.push(hurt(site, 'site', amount));
    if (!site.alive) lostSites.push(site);
  }
  for (const defence of world.defences) {
    const amount = damageTo(threat, 'defence', defence);
    if (amount <= 0) continue;
    damage.push(hurt(defence, 'defence', amount));
    if (!defence.alive) lostDefences.push(defence);
  }
  threat.alive = false;
  world.tally.threats[threat.kind].impacted++;
  const time = now(world);
  emit(world, {
    type: 'impact', time, threatId: threat.id, kind: threat.kind, pos: threat.pos,
    launcherId: threat.launcherId, targetId: threat.targetId, damage,
  });
  for (const s of lostSites) emit(world, { type: 'siteDestroyed', time, siteId: s.id, kind: s.kind, pos: s.pos });
  for (const d of lostDefences) {
    emit(world, { type: 'defenceDestroyed', time, defenceId: d.id, kind: d.kind, pos: d.pos });
  }
}

/** Crashes and arrivals of the threats that survived this step. */
export function resolveThreats(world: World): void {
  for (const threat of world.threats) {
    if (!threat.alive) continue;
    if (threat.crashed) {
      threat.alive = false;
      world.tally.threats[threat.kind].crashed++;
      emit(world, {
        type: 'crashed', time: now(world), threatId: threat.id, kind: threat.kind,
        pos: threat.pos, targetId: threat.targetId,
      });
    } else if (threat.age >= threat.flight.duration - 1e-9) {
      impact(world, threat);
    }
  }
}
