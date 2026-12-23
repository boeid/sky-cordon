import { expect, it } from 'vitest';
import { createSimulation } from '../../src/game';
import type { Catalog, DefenceKind, HeightField, Scenario, ScenarioLauncher, ThreatKind } from '../../src/game';
import { at, defence, launcher, ofType, scenario, site, withHitChance } from './helpers';

const DEFENCES: DefenceKind[] = [
  'radar', 'radar', 'longRange', 'longRange', 'highAltitude', 'mediumRange',
  'mediumRange', 'mediumRange', 'shortRange', 'shortRange', 'gun', 'gun',
];

/** Rolling hills, so that every terrain lookup does some work. */
const hills: HeightField = {
  heightAt: (lon, lat) => 150 + 150 * Math.sin(lon * 40) * Math.cos(lat * 40),
};

/** 300 threats in the air at once, all far enough out to still be flying after 120 s. */
function crowd(): Scenario {
  const kinds: [ThreatKind, number, number][] = [
    ['ballistic', 8, 300],
    ['cruise', 8, 60],
    ['drone', 16, 20],
    ['rocket', 24, 50],
  ];
  const launchers: ScenarioLauncher[] = [];
  let left = 300;
  for (let i = 0; left > 0; i++) {
    const [kind, max, km] = kinds[i % kinds.length]!;
    const count = Math.min(max, left);
    left -= count;
    launchers.push(launcher(`l${i}`, kind, at(km, (i * 47) % 360), 's', { count, interval: 0 }));
  }
  return scenario({
    sites: [site('s')],
    defences: DEFENCES.map((kind, i) => defence(`d${i}`, kind, at(1 + i * 0.5, i * 30))),
    launchers,
  });
}

function measure(catalog?: Catalog): { ms: number; flying: number; shots: number; bursts: number } {
  const sim = createSimulation(crowd(), hills, catalog);
  let shots = 0;
  let bursts = 0;
  const start = Date.now();
  // One call per frame at 60 times speed.
  for (let second = 0; second < 120; second++) {
    const events = sim.advance(1);
    shots += ofType(events, 'interceptorLaunched').length;
    bursts += ofType(events, 'gunBurst').length;
  }
  return { ms: Date.now() - start, flying: sim.threats.length, shots, bursts };
}

it('runs 120 s of 300 threats and 12 defences quickly', ({ annotate }) => {
  // Nothing ever dies here, so all 300 stay in the air for the whole run.
  const full = measure(withHitChance(1e-12));
  const normal = measure();
  expect(full.flying).toBe(300);
  expect(full.shots).toBeGreaterThan(50);
  // The limit is loose so that a slow build machine does not fail; see the annotation.
  expect(full.ms).toBeLessThan(5000);
  expect(normal.ms).toBeLessThan(5000);
  return annotate(
    `all 300 airborne: ${full.ms} ms (${full.shots} shots); normal hit chances: ${normal.ms} ms (${normal.shots} shots, ${normal.flying} left)`,
  );
}, 60_000);
