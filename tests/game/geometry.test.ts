import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_M,
  bearing,
  coverageOutline,
  createSimulation,
  destination,
  flatTerrain,
  fromVec,
  groundDistance,
  ridgeTerrain,
  slerpGround,
  toVec,
} from '../../src/game';
import type { Catalog, LonLat, ThreatKind } from '../../src/game';
import { closestApproach } from '../../src/game/guidance';
import { hasLineOfSight } from '../../src/game/sensing';
import { HOME, at, defence, launcher, ofType, run, scenario, site, withHitChance } from './helpers';

const R = EARTH_RADIUS_M;
const flat = flatTerrain();
const ALWAYS = withHitChance(1);

function sees(from: LonLat, a: number, to: LonLat, b: number, terrain = flat): boolean {
  return hasLineOfSight(toVec(from.lon, from.lat, a), toVec(to.lon, to.lat, b), terrain);
}

describe('geography at the edges', () => {
  it('survives a round trip close to a pole to better than a centimetre', () => {
    for (const lat of [89.9999, 89.999999, -89.9999999, 90, -90]) {
      const p = { lon: 33, lat };
      const back = fromVec(toVec(p.lon, p.lat, 100));
      expect(groundDistance(p, back)).toBeLessThan(0.01);
      expect(back.h).toBeCloseTo(100, 6);
    }
  });

  it('goes the right way and distance from any latitude, the poles included', () => {
    for (const lat of [0, 60, -89.99, 89.9999, 90, -90]) {
      const from = { lon: 20, lat };
      const ends = [0, 45, 90, 135, 180, 225, 270, 315].map((b) => destination(from, b, 50_000));
      for (const p of ends) expect(Math.abs(groundDistance(from, p) - 50_000)).toBeLessThan(0.01);
      // Neighbouring bearings are 45 degrees apart, so the points are evenly spread round the circle.
      const chord = 2 * R * Math.asin(Math.sin(50_000 / R) * Math.sin(Math.PI / 8));
      ends.forEach((p, i) => {
        expect(Math.abs(groundDistance(p, ends[(i + 1) % 8]!) - chord)).toBeLessThan(0.1);
      });
    }
  });

  it('crosses the antimeridian the short way', () => {
    const a = { lon: 179.5, lat: 10 };
    const b = { lon: -179.5, lat: 10 };
    expect(groundDistance(a, b)).toBeCloseTo(2 * R * Math.asin(Math.cos(Math.PI / 18) * Math.sin(Math.PI / 360)), 3);
    expect(bearing(a, b)).toBeGreaterThan(85);
    expect(bearing(a, b)).toBeLessThan(90);
    expect(Math.abs(slerpGround(a, b, 0.5).lon)).toBeCloseTo(180, 6);
  });

  it.each<[string, LonLat]>([
    ['the antimeridian', { lon: 179.9, lat: 5 }],
    ['the north pole', { lon: 0, lat: 89.95 }],
    ['the exact south pole', { lon: 0, lat: -90 }],
  ])('flies, sees and shoots normally at %s', (_, home) => {
    const kinds: [ThreatKind, number][] = [['ballistic', 200], ['cruise', 60], ['drone', 20], ['rocket', 30]];
    const undefended = scenario({
      sites: [site('s', home)],
      launchers: kinds.flatMap(([kind, km]) => [90, 270].map((b) => launcher(`${kind}${b}`, kind, at(km, b, home), 's'))),
    });
    const free = run(undefended);
    const hits = ofType(free.events, 'impact');
    expect(hits).toHaveLength(8);
    for (const e of hits) expect(groundDistance(e.pos, home)).toBeLessThan(e.kind === 'rocket' ? 150.1 : 0.1);
    const guarded = run(
      { ...undefended, defences: [defence('m', 'mediumRange', home), defence('m2', 'mediumRange', at(2, 0, home))] },
      ALWAYS,
    );
    expect(ofType(guarded.events, 'intercept')).toHaveLength(8);
  });
});

describe('line of sight', () => {
  it.each([[20, 60], [20, 200], [20, 3000], [100, 1000], [20, 10_000], [2, 2]])(
    'reaches the geometric horizon for a mast of %d m and a target at %d m',
    (a, b) => {
      // The exact tangent geometry; sqrt(2Ra) + sqrt(2Rb) is its flat approximation.
      const exact = R * (Math.acos(R / (R + a)) + Math.acos(R / (R + b)));
      expect(Math.abs(exact / (Math.sqrt(2 * R * a) + Math.sqrt(2 * R * b)) - 1)).toBeLessThan(0.002);
      for (const heading of [0, 77, 200]) {
        expect(sees(HOME, a, at((exact * 0.995) / 1000, heading), b)).toBe(true);
        expect(sees(HOME, a, at((exact * 1.005) / 1000, heading), b)).toBe(false);
        // The other way round as well.
        expect(sees(at((exact * 0.995) / 1000, heading), b, HOME, a)).toBe(true);
        expect(sees(at((exact * 1.005) / 1000, heading), b, HOME, a)).toBe(false);
      }
    },
  );

  it('is blocked by a ridge exactly up to the grazing height', () => {
    const terrain = ridgeTerrain({ lon: at(10).lon, heightM: 500, halfWidthM: 2000 });
    // Straight line over a crest 10 km out to a target 20 km out, with the Earth's bulge added at the crest.
    const bulge = (10_000 * 10_000) / (2 * R);
    const grazing = 2 * (500 + bulge) - 20;
    expect(sees(HOME, 20, at(20), grazing + 60, terrain)).toBe(true);
    expect(sees(HOME, 20, at(20), grazing - 60, terrain)).toBe(false);
    expect(sees(HOME, 20, at(20, 270), 300, terrain)).toBe(true);
  });

  /** Widest wall of the given height that some placement hides from the sampling. */
  function widestMissed(distanceKm: number): number {
    const target = at(distanceKm);
    let widest = 0;
    for (let width = 100; width <= 6000; width += 50) {
      for (let place = 0; place < 40; place++) {
        const centre = at(distanceKm * 0.4 + (place / 40) * 4).lon;
        const half = ((width / 2 / R) * 180) / Math.PI;
        const wall = { heightAt: (lon: number): number => (Math.abs(lon - centre) <= half ? 5000 : 0) };
        if (sees(HOME, 1500, target, 1500, wall)) {
          widest = width;
          break;
        }
      }
    }
    return widest;
  }

  it('misses only walls narrower than the sample spacing the rules give', () => {
    const spacing = (km: number): number => (km * 1000) / (Math.min(192, Math.max(8, Math.ceil(km / 0.4))) + 1);
    const table = [10, 38, 80, 160, 250].map((km) => [km, widestMissed(km), Math.round(spacing(km))] as const);
    for (const [, missed, gap] of table) expect(missed).toBeLessThanOrEqual(gap + 1);
    expect(table[0]![1]).toBeLessThanOrEqual(400);
  });

  it('blocks below sea level even where the terrain is a deep sea floor', () => {
    const deep = flatTerrain(-4000);
    expect(sees(HOME, 20, at(60), 60, deep)).toBe(false);
    expect(sees(HOME, 20, at(40), 60, deep)).toBe(true);
  });
});

describe('coverageOutline', () => {
  it('matches the horizon on a smooth sphere, to one step', () => {
    for (const height of [60, 200, 1000]) {
      const horizon = Math.sqrt(2 * R * 20) + Math.sqrt(2 * R * height);
      const outline = coverageOutline(HOME, 300, height, flat, 36);
      expect(outline).toHaveLength(36);
      for (const p of outline) {
        const d = groundDistance(HOME, p);
        expect(d).toBeLessThanOrEqual(horizon * 1.002);
        expect(d).toBeGreaterThan(horizon - 5001 - horizon * 0.002);
      }
    }
  });

  it('shows a shadow behind a ridge only on the ridge side', () => {
    const ridge = ridgeTerrain({ lon: at(20).lon, heightM: 1500, halfWidthM: 3000 });
    const outline = coverageOutline(HOME, 80, 200, ridge, 4); // north, east, south, west
    const km = outline.map((p) => groundDistance(HOME, p) / 1000);
    expect(km[1]!).toBeGreaterThan(17);
    expect(km[1]!).toBeLessThan(21.5);
    expect(km[3]!).toBeGreaterThan(60);
    expect(km[0]!).toBeGreaterThan(60);
  });

  it('reaches farther from a taller mast', () => {
    const reach = (mastM?: number): number => groundDistance(HOME, coverageOutline(HOME, 200, 60, flat, 1, mastM)[0]!);
    expect(reach()).toBe(reach(20));
    expect(reach(500)).toBeGreaterThan(reach() + 50_000);
  });

  it('is a clean circle around a sensor on the exact pole', () => {
    const pole = { lon: 0, lat: 90 };
    const outline = coverageOutline(pole, 20, 1000, flat, 8);
    outline.forEach((p, i) => expect(groundDistance(p, outline[(i + 1) % 8]!)).toBeGreaterThan(14_000));
  });
});

describe('hits at high closing speed', () => {
  it('finds the closest approach inside a step, not only at its ends', () => {
    // 300 m closer each way per step, passing 59 m or 61 m apart in mid step.
    for (const [gap, inside] of [[59, true], [61, false]] as const) {
      const near = closestApproach([0, 0, 0], [500, 0, 0], [400, gap, 0], [-100, gap, 0]);
      expect(near.distance).toBeCloseTo(gap, 6);
      expect(near.distance <= 60).toBe(inside);
      expect(near.u).toBeCloseTo(0.4, 6);
    }
    // Moving apart: the closest point is the start of the step, not a point before it.
    expect(closestApproach([0, 0, 0], [500, 0, 0], [-100, 0, 0], [-600, 0, 0]).distance).toBeCloseTo(100, 6);
    expect(closestApproach([0, 0, 0], [5, 0, 0], [0, 9, 0], [5, 9, 0]).distance).toBeCloseTo(9, 9);
  });

  const fast = (chance: number, interceptor: number, turn: number): Catalog => {
    const base = withHitChance(chance);
    const high = base.defences.highAltitude;
    return {
      ...base,
      defences: {
        ...base.defences,
        highAltitude: { ...high, weapon: { ...high.weapon!, speed: interceptor, turnDegS: turn } },
      },
      launchers: { ...base.launchers, ballistic: { ...base.launchers.ballistic, speed: 6000 } },
    } as Catalog;
  };

  it('hits head on at more than ten kilometres per second', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [{ ...defence('h', 'highAltitude'), facingDeg: 90 }, defence('r', 'radar')],
      launchers: [launcher('l', 'ballistic', at(600), 's')],
    });
    const catalog = fast(1, 6000, 60);
    const sim = createSimulation(s, flat, catalog);
    let kill;
    let closing = 0;
    while (!sim.finished && !kill) {
      const t = sim.threats[0];
      const i = sim.interceptors[0];
      if (t && i) closing = t.speed + i.speed;
      [kill] = ofType(sim.advance(0.05), 'intercept');
    }
    expect(kill).toBeDefined();
    expect(closing).toBeGreaterThan(10_000); // over 500 m in one step
  });

  it('does not count a clear miss as an approach', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [{ ...defence('h', 'highAltitude', at(60, 0)), facingDeg: 90 }, defence('r', 'radar')],
      launchers: [launcher('l', 'ballistic', at(600), 's')],
    });
    // It can hardly turn, so it flies straight up and never comes near.
    const { events } = run(s, fast(1, 2500, 1));
    expect(ofType(events, 'interceptorLaunched').length).toBeGreaterThan(0);
    expect(ofType(events, 'intercept')).toHaveLength(0);
    expect(ofType(events, 'miss')).toHaveLength(0);
    expect(ofType(events, 'impact')).toHaveLength(1);
  });
});
