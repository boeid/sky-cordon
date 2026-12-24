/** The attacks of many ready-made games in a few characters each, to compare with an earlier version of the rules. */
import { flatTerrain, quickStart } from '../../src/game';
import type { Difficulty, HeightField, LonLat, Scenario, ThreatKind } from '../../src/game';
import { HOME, at } from './helpers';

export const DIGEST_SEEDS = 30;
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];

const shore = at(1, 90).lon;
export const TERRAINS: Readonly<Record<string, HeightField>> = {
  flat: flatTerrain(10),
  // Sea east of a coast 1 km east of the middle.
  coast: { heightAt: (lon) => (lon < shore ? 20 : -50) },
  sea: flatTerrain(-100),
};

/** FNV-1a over the launchers, with positions to about 0.1 m. */
function digest(s: Scenario): string {
  const text = JSON.stringify(s.launchers, (_key, value: unknown) =>
    typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value,
  );
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export type Digests = Record<string, string>;

export function attackDigests(kinds?: readonly ThreatKind[], centre: LonLat = HOME): Digests {
  const all: Digests = {};
  for (const [name, terrain] of Object.entries(TERRAINS)) {
    for (const difficulty of DIFFICULTIES) {
      const games = Array.from({ length: DIGEST_SEEDS }, (_, seed) =>
        digest(quickStart(centre, difficulty, seed, terrain, undefined, ...(kinds ? [kinds] : []))),
      );
      all[`${name} ${difficulty}`] = games.join(' ');
    }
  }
  return all;
}
