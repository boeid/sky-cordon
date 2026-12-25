import { describe, expect, it } from 'vitest';
import {
  coneTerrain,
  createSimulation,
  generateAttack,
  groundDistance,
  previewPath,
  ridgeTerrain,
  validateScenario,
} from '../../src/game';
import type { GeoPos, HeightField, LonLat, Scenario, ThreatKind } from '../../src/game';
import { HOME, at, launcher, ofType, scenario, site } from './helpers';

const rough: HeightField = {
  heightAt: (lon, lat) => 400 + 250 * Math.sin(lon * 180) + 150 * Math.sin(lon * 700 + 1) * Math.cos(lat * 500),
};

interface Flown {
  path: GeoPos[];
  crashed: boolean;
}

function fly(kind: ThreatKind, from: LonLat, waypoints: LonLat[], terrain: HeightField): Flown {
  const s = scenario({ sites: [site('s')], launchers: [launcher('l', kind, from, 's', { waypoints })] });
  const sim = createSimulation(s, terrain);
  const path: GeoPos[] = [];
  let crashed = false;
  while (!sim.finished) {
    const events = sim.advance(0.05);
    if (path.length === 0) path.push(ofType(events, 'launch')[0]!.pos);
    for (const t of sim.threats) path.push(t.pos);
    for (const e of [...ofType(events, 'impact'), ...ofType(events, 'crashed')]) {
      path.push(e.pos);
      crashed = e.type === 'crashed';
    }
  }
  return { path, crashed };
}

/** Largest height difference between a preview point and the flown path near it. */
function worstGap(preview: readonly GeoPos[], flown: readonly GeoPos[]): { height: number; ground: number } {
  let height = 0;
  let ground = 0;
  let from = 0;
  for (const p of preview) {
    let best = Infinity;
    let index = from;
    for (let i = from; i < flown.length; i++) {
      const d = groundDistance(p, flown[i]!);
      if (d < best) {
        best = d;
        index = i;
      } else if (d > best + 2000) break;
    }
    from = index;
    ground = Math.max(ground, best);
    const near = flown.slice(Math.max(0, index - 1), index + 2).map((q) => q.h);
    const off = p.h > Math.max(...near) ? p.h - Math.max(...near) : p.h < Math.min(...near) ? Math.min(...near) - p.h : 0;
    height = Math.max(height, off);
  }
  return { height, ground };
}

describe('previewPath agrees with the simulation', () => {
  it.each<[string, ThreatKind, number, LonLat[], HeightField]>([
    ['ballistic', 'ballistic', 300, [], rough],
    ['cruise over rough ground', 'cruise', 80, [], rough],
    ['cruise with a waypoint', 'cruise', 60, [at(30, 40)], rough],
    ['cruise over a cone', 'cruise', 60, [], coneTerrain({ center: at(25), radiusM: 12_000, peakM: 1200 })],
    ['drone over rough ground', 'drone', 30, [], rough],
    ['drone over a ridge', 'drone', 30, [], ridgeTerrain({ lon: at(12).lon, heightM: 700, halfWidthM: 7000 })],
    ['drone launched from a hillside', 'drone', 12, [], ridgeTerrain({ lon: at(11).lon, heightM: 900, halfWidthM: 9000 })],
    ['drone over a hill right before the target', 'drone', 12, [], coneTerrain({ center: at(0.3), radiusM: 200, peakM: 400 })],
    ['cruise over a hill right before the target', 'cruise', 40, [], coneTerrain({ center: at(0.4), radiusM: 250, peakM: 300 })],
  ])('%s', (_, kind, km, waypoints, terrain) => {
    const flown = fly(kind, at(km), waypoints, terrain);
    const preview = previewPath(kind, at(km), HOME, waypoints, terrain, 300);
    const gap = worstGap(preview, flown.path);
    expect(gap.height).toBeLessThan(2);
    expect(gap.ground).toBeLessThan(kind === 'ballistic' ? 100 : 20);
    expect(groundDistance(preview.at(-1)!, flown.path.at(-1)!)).toBeLessThan(80);
  });

  it('agrees on whether and where a threat crashes', () => {
    let crashes = 0;
    for (const kind of ['cruise', 'drone'] as const) {
      for (let i = 0; i < 24; i++) {
        const half = 1500 + 500 * i;
        // Tall enough that each kind, with its climb rate, is lost on the narrower ridges.
        const heightM = kind === 'cruise' ? 3000 : 1000;
        const terrain = ridgeTerrain({ lon: at(18).lon, heightM, halfWidthM: half });
        const flown = fly(kind, at(34), [], terrain);
        const end = previewPath(kind, at(34), HOME, [], terrain).at(-1)!;
        const arrives = groundDistance(end, HOME) < 1;
        expect([kind, half, arrives]).toEqual([kind, half, !flown.crashed]);
        if (flown.crashed) {
          crashes++;
          expect(groundDistance(end, flown.path.at(-1)!)).toBeLessThan(80);
        }
      }
    }
    expect(crashes).toBeGreaterThan(5);
    expect(crashes).toBeLessThan(48);
  });
});

describe('generateAttack', () => {
  it('always makes a scenario that validates, wherever the sites are', () => {
    const homes: LonLat[] = [HOME, { lon: 179.99, lat: -30 }, { lon: 0, lat: 89.99 }, { lon: 0, lat: 90 }];
    const land: HeightField = { heightAt: (lon, lat) => Math.sin(lon / 7) + Math.cos(lat / 5) - 1 };
    for (const home of homes) {
      for (let seed = 0; seed < 25; seed++) {
        const s = scenario({ seed, sites: [site('s', home), site('t', at(5, 30, home))] });
        const before = JSON.parse(JSON.stringify(s)) as Scenario;
        for (const difficulty of ['easy', 'medium', 'hard'] as const) {
          const made = generateAttack(s, difficulty, land);
          expect(validateScenario(made)).toEqual([]);
          expect(generateAttack(s, difficulty, land)).toEqual(made);
        }
        expect(s).toEqual(before);
      }
    }
  }, 120_000);
});
