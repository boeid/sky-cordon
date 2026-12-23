import { describe, expect, it } from 'vitest';
import { CATALOG, DT, coneTerrain, flatTerrain, groundDistance, ridgeTerrain, surfaceAt, fromVec } from '../../src/game';
import type { HeightField, LonLat, LowProfile, ThreatKind } from '../../src/game';
import { arcFlightPoint, makeArcFlight, makeLowFlight, stepFlight } from '../../src/game/flight';
import { HOME, at } from './helpers';

function arc(kind: 'ballistic' | 'rocket', from: LonLat, to: LonLat, terrain: HeightField = flatTerrain()) {
  const spec = CATALOG.launchers[kind];
  if (spec.flight.type !== 'arc') throw new Error('not an arc kind');
  return makeArcFlight(spec.flight, spec.speed, from, to, terrain);
}

/** Flies a whole low route step by step. */
function flyLow(kind: ThreatKind, from: LonLat, to: LonLat, terrain: HeightField, waypoints: LonLat[] = []) {
  const spec = CATALOG.launchers[kind];
  const flight = makeLowFlight(spec.flight as LowProfile, spec.speed, from, waypoints, to, terrain);
  const points: { h: number; above: number; toGo: number; lon: number; lat: number }[] = [];
  let crashed = false;
  for (let i = 0; !crashed; i++) {
    const age = i * DT;
    const p = stepFlight(flight, age, i === 0 ? 0 : DT, terrain);
    const g = fromVec(p.unit);
    points.push({ h: p.h, above: p.h - surfaceAt(terrain, g.lon, g.lat), toGo: groundDistance(g, to), lon: g.lon, lat: g.lat });
    crashed = p.crashed;
    if (age >= flight.duration) break;
  }
  return { flight, points, crashed };
}

describe('arc flight', () => {
  it('starts at the launcher and ends at the aim point at time T with the rules apex', () => {
    const from = at(200);
    const f = arc('ballistic', from, HOME);
    const d = groundDistance(from, HOME);
    const apex = 0.22 * d;
    expect(f.apex).toBeCloseTo(apex, 3);
    expect(f.duration).toBeCloseTo((d * (1 + (2 * apex) / d)) / (5500 / 3.6), 6);

    const start = fromVec(arcFlightPoint(f, 0).unit);
    expect(groundDistance(start, from)).toBeLessThan(0.01);
    expect(arcFlightPoint(f, 0).h).toBe(0);
    const end = fromVec(arcFlightPoint(f, f.duration).unit);
    expect(groundDistance(end, HOME)).toBeLessThan(0.01);
    expect(arcFlightPoint(f, f.duration).h).toBeCloseTo(0, 6);
    expect(arcFlightPoint(f, f.duration / 2).h).toBeCloseTo(apex, 3);
    // A little faster at the ends, slower over the top.
    const s = (age: number): number => groundDistance(from, fromVec(arcFlightPoint(f, age).unit)) / d;
    expect(s(1) - s(0)).toBeGreaterThan(s(f.duration / 2 + 0.5) - s(f.duration / 2 - 0.5));
  });

  it('caps the ballistic apex and uses its own ratio for rockets', () => {
    expect(arc('ballistic', at(1900), HOME).apex).toBe(300_000);
    const rocket = arc('rocket', at(40), HOME);
    expect(rocket.apex).toBeCloseTo(10_000, 1);
    expect(rocket.duration).toBeCloseTo(60_000 / 550, 4);
  });

  it('joins the terrain heights at both ends', () => {
    const terrain = coneTerrain({ center: HOME, radiusM: 5_000, peakM: 800 });
    const f = arc('rocket', at(30), HOME, terrain);
    expect(f.h0).toBe(0);
    expect(arcFlightPoint(f, f.duration).h).toBeCloseTo(800, 3);
  });
});

describe('low flight', () => {
  const from = at(40, 270);
  const to = at(40, 90);

  it('keeps its clearance over a ridge', () => {
    const terrain = ridgeTerrain({ lon: HOME.lon, heightM: 1000, halfWidthM: 10_000 });
    const { points, crashed } = flyLow('cruise', from, to, terrain);
    expect(crashed).toBe(false);
    const cruising = points.filter((p) => p.toGo > 1500);
    expect(Math.min(...cruising.map((p) => p.above))).toBeGreaterThan(30);
    expect(Math.max(...points.map((p) => p.h))).toBeGreaterThan(1000);
  });

  it('never changes height faster than its climb rate before the final descent', () => {
    const terrain = ridgeTerrain({ lon: HOME.lon, heightM: 600, halfWidthM: 12_000 });
    const { points } = flyLow('drone', from, to, terrain);
    const cruising = points.filter((p) => p.toGo > 1600);
    for (let i = 1; i < cruising.length; i++) {
      expect(Math.abs(cruising[i]!.h - cruising[i - 1]!.h)).toBeLessThanOrEqual(15 * DT + 1e-9);
    }
  });

  it('crashes when it cannot climb fast enough', () => {
    const terrain = ridgeTerrain({ lon: HOME.lon, heightM: 4000, halfWidthM: 3_000 });
    const { points, crashed } = flyLow('cruise', from, to, terrain);
    expect(crashed).toBe(true);
    expect(points.at(-1)!.above).toBeLessThan(5);
    expect(points.at(-1)!.toGo).toBeGreaterThan(30_000);
  });

  it('descends in a straight line to the target ground', () => {
    const { points, crashed, flight } = flyLow('drone', at(15), HOME, flatTerrain());
    expect(crashed).toBe(false);
    expect(points[0]!.h).toBe(200);
    expect(points.at(-1)!.h).toBe(0);
    expect(points.at(-1)!.toGo).toBeLessThan(0.1);
    const half = points.find((p) => p.toGo <= 750)!;
    expect(half.h).toBeCloseTo(100, 0);
    expect(flight.duration).toBeCloseTo(15_000 / (315 / 3.6), 4);
  });

  it('flies through its waypoints', () => {
    const corner = at(20, 0);
    const { points, flight } = flyLow('cruise', at(30, 270), at(30, 90), flatTerrain(), [corner]);
    expect(flight.route.length).toBeGreaterThan(70_000);
    const closest = Math.min(...points.map((p) => groundDistance(p, corner)));
    expect(closest).toBeLessThan(20);
  });
});
