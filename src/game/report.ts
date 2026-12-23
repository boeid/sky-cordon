import type { Report, SiteReport, ThreatTally } from './types';
import type { Site, World } from './world';

function stars(sites: readonly Site[]): Report['stars'] {
  if (sites.every((s) => s.hp === s.maxHp)) return 3;
  if (sites.every((s) => s.alive)) return 2;
  return sites.some((s) => s.alive) ? 1 : 0;
}

/** A snapshot; later steps do not change it. */
export function makeReport(world: World): Report {
  const { threats, interceptors, gun } = world.tally;
  const copy = (t: ThreatTally): ThreatTally => ({ ...t });
  const left = world.sites.reduce((sum, s) => sum + s.hp, 0);
  const start = world.sites.reduce((sum, s) => sum + s.maxHp, 0);
  const sites: SiteReport[] = world.sites.map((s) => ({ id: s.id, kind: s.kind, hp: s.hp, maxHp: s.maxHp }));
  return {
    threats: {
      ballistic: copy(threats.ballistic),
      cruise: copy(threats.cruise),
      drone: copy(threats.drone),
      rocket: copy(threats.rocket),
    },
    interceptors: { ...interceptors },
    gun: { ...gun },
    sites,
    score: start > 0 ? Math.round((100 * left) / start) : 100,
    stars: stars(world.sites),
  };
}
