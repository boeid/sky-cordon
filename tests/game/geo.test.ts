import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_M,
  bearing,
  destination,
  fromVec,
  groundDistance,
  mulberry32,
  slerpGround,
  toVec,
} from '../../src/game';

const DEGREE_M = (Math.PI * EARTH_RADIUS_M) / 180;

describe('geo', () => {
  it('converts to cartesian and back', () => {
    const p = fromVec(toVec(-73.5, 41.25, 12_345));
    expect(p.lon).toBeCloseTo(-73.5, 9);
    expect(p.lat).toBeCloseTo(41.25, 9);
    expect(p.h).toBeCloseTo(12_345, 5);
  });

  it('measures distance and bearing', () => {
    expect(groundDistance({ lon: 0, lat: 0 }, { lon: 1, lat: 0 })).toBeCloseTo(DEGREE_M, 3);
    expect(bearing({ lon: 0, lat: 0 }, { lon: 1, lat: 0 })).toBeCloseTo(90, 9);
    expect(bearing({ lon: 0, lat: 0 }, { lon: 0, lat: -1 })).toBeCloseTo(180, 9);
    expect(bearing({ lon: 0, lat: 0 }, { lon: -1, lat: 0 })).toBeCloseTo(270, 9);
  });

  it('round-trips destination', () => {
    const a = { lon: 12, lat: 55 };
    const b = destination(a, 63, 250_000);
    expect(groundDistance(a, b)).toBeCloseTo(250_000, 3);
    expect(bearing(a, b)).toBeCloseTo(63, 6);
  });

  it('behaves across the antimeridian', () => {
    const a = { lon: 179.5, lat: 0 };
    const b = { lon: -179.5, lat: 0 };
    expect(groundDistance(a, b)).toBeCloseTo(DEGREE_M, 2);
    expect(bearing(a, b)).toBeCloseTo(90, 6);
    const mid = slerpGround(a, b, 0.5);
    expect(Math.abs(mid.lon)).toBeCloseTo(180, 6);
    expect(mid.lat).toBeCloseTo(0, 9);
    const east = destination(a, 90, DEGREE_M);
    expect(east.lon).toBeCloseTo(-179.5, 6);
    expect(slerpGround(a, b, 0.75).lon).toBeCloseTo(-179.75, 6);
  });

  it('interpolates along the great circle', () => {
    const a = { lon: -5, lat: 30 };
    const b = { lon: 60, lat: 50 };
    const d = groundDistance(a, b);
    expect(groundDistance(a, slerpGround(a, b, 0.25))).toBeCloseTo(d / 4, 2);
    expect(slerpGround(a, b, 0).lon).toBeCloseTo(a.lon, 9);
    expect(slerpGround(a, b, 1).lat).toBeCloseTo(b.lat, 9);
    expect(slerpGround(a, a, 0.5).lon).toBeCloseTo(a.lon, 9);
  });
});

describe('mulberry32', () => {
  it('repeats for a seed and stays in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x >= 0 && x < 1).toBe(true);
    }
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });
});
