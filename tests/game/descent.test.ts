/** Ground just before the target does not stop a low flyer: it passes over and comes down on the target. */
import { describe, expect, it } from 'vitest';
import { CATALOG, DT, createSimulation, destination, fromVec, groundDistance, previewPath, surfaceAt } from '../../src/game';
import type { HeightField, LonLat, LowProfile } from '../../src/game';
import { makeLowFlight, stepFlight } from '../../src/game/flight';
import { between, seededRandom } from '../helpers/random';
import { HOME, at, launcher, ofType, runToEnd, scenario, site } from './helpers';

const KINDS = ['drone', 'cruise'] as const;

interface Hill {
  at: LonLat;
  radiusM: number;
  /** Negative for a hollow. */
  heightM: number;
}

const ground = (hills: readonly Hill[]): HeightField => ({
  heightAt: (lon, lat) =>
    hills.reduce((sum, h) => sum + h.heightM * Math.max(0, 1 - groundDistance(h.at, { lon, lat }) / h.radiusM), 60),
});

/** One flight, step by step, with what it has to keep to on the final descent. */
function fly(kind: (typeof KINDS)[number], from: LonLat, terrain: HeightField) {
  const spec = CATALOG.launchers[kind];
  const flight = makeLowFlight(spec.flight as LowProfile, spec.speed, from, [], HOME, terrain);
  const target = surfaceAt(terrain, HOME.lon, HOME.lat);
  let point = stepFlight(flight, 0, 0, terrain);
  /** The least height above the ground on the final descent. */
  let lowest = Infinity;
  /** By how much a step there moved it up or down more than the ground or the straight line does. */
  let leap = 0;
  let last = { h: point.h, under: point.h };
  let i = 0;
  while (!point.crashed && i * DT < flight.duration) {
    point = stepFlight(flight, ++i * DT, DT, terrain);
    const p = fromVec(point.unit);
    const under = surfaceAt(terrain, p.lon, p.lat);
    if ((i - 1) * DT >= flight.descentAge) {
      const line = (Math.abs(flight.descentH! - target) * DT) / (flight.duration - flight.descentAge);
      lowest = Math.min(lowest, point.h - under);
      leap = Math.max(leap, Math.abs(point.h - last.h) - Math.max(line, Math.abs(under - last.under)));
    }
    last = { h: point.h, under };
  }
  const toGo = groundDistance(fromVec(point.unit), HOME);
  return { point, toGo, lowest, leap, target };
}

/** It gets there, and the preview says so too. */
function arrives(kind: (typeof KINDS)[number], from: LonLat, terrain: HeightField): void {
  const { point, toGo, lowest, leap, target } = fly(kind, from, terrain);
  expect(point.crashed).toBe(false);
  expect(toGo).toBeLessThan(0.1);
  expect(point.h).toBe(target);
  expect(lowest).toBeGreaterThan(-1e-6);
  expect(leap).toBeLessThan(0.1);
  const end = previewPath(kind, from, HOME, [], terrain).at(-1)!;
  expect(groundDistance(end, HOME)).toBeLessThan(0.1);
  expect(end.h).toBe(target);
}

describe('the final descent of a low flyer', () => {
  it.each<[string, Hill[]]>([
    ['a bump of a few metres just before the target', [{ at: at(0.06), radiusM: 40, heightM: 12 }]],
    ['a steep hill right before the target', [{ at: at(0.3), radiusM: 200, heightM: 400 }]],
    ['a target above all the ground before it', [{ at: HOME, radiusM: 400, heightM: 500 }]],
    ['a hollow, then a hill', [{ at: at(1), radiusM: 400, heightM: -50 }, { at: at(0.4), radiusM: 300, heightM: 150 }]],
  ])('passes over %s', (_, hills) => {
    const terrain = ground(hills);
    for (const kind of KINDS) arrives(kind, at(20), terrain);
    const s = scenario({ sites: [site('s')], launchers: [launcher('l', 'drone', at(20), 's', { count: 2 })] });
    const events = runToEnd(createSimulation(s, terrain));
    expect(ofType(events, 'crashed')).toHaveLength(0);
    expect(ofType(events, 'impact')).toHaveLength(2);
  });

  it('gets to the target over any ground', () => {
    const random = seededRandom(11);
    let flights = 0;
    for (let i = 0; i < 40; i++) {
      // Hills and hollows within 1.2 km of the target: all of them in the way of the final descent only.
      const hills = Array.from({ length: 12 }, () => ({
        at: destination(HOME, between(random, 0, 360), between(random, 0, 900)),
        radiusM: between(random, 20, 300),
        heightM: between(random, -40, 250),
      }));
      const terrain = ground(hills);
      const from = at(between(random, 8, 30), between(random, 0, 360));
      for (const kind of KINDS) {
        arrives(kind, from, terrain);
        flights++;
      }
    }
    expect(flights).toBe(80);
  });

  it('still crashes into ground that rises before it begins', () => {
    const terrain = ground([{ at: at(2.5), radiusM: 600, heightM: 2500 }]);
    for (const kind of KINDS) {
      const { point, toGo } = fly(kind, at(20), terrain);
      expect(point.crashed).toBe(true);
      expect(toGo).toBeGreaterThan(1500);
      expect(groundDistance(previewPath(kind, at(20), HOME, [], terrain).at(-1)!, HOME)).toBeGreaterThan(1500);
    }
  });
});
