import { describe, expect, it } from 'vitest';
import {
  createSimulation,
  destination,
  flatTerrain,
  groundDistance,
  quickStart,
  validateScenario,
} from '../../src/game';
import type { DefenceKind, Difficulty, HeightField, LonLat, Scenario } from '../../src/game';
import { HOME, at, runToEnd } from './helpers';

const flat = flatTerrain(10);

function countByKind(s: Scenario): Partial<Record<DefenceKind, number>> {
  const counts: Partial<Record<DefenceKind, number>> = {};
  for (const d of s.defences) counts[d.kind] = (counts[d.kind] ?? 0) + 1;
  return counts;
}

const km = (a: LonLat, b: LonLat): number => groundDistance(a, b) / 1000;

function positions(s: Scenario): LonLat[] {
  return [...s.sites, ...s.defences].map((x) => x.pos);
}

describe('quickStart', () => {
  it.each<Difficulty>(['easy', 'medium', 'hard'])('lays out a valid %s game', (difficulty) => {
    const s = quickStart(HOME, difficulty, 3, flat);
    expect(validateScenario(s)).toEqual([]);
    expect(s.seed).toBe(3);
    expect(s.sites.map((x) => x.kind)).toEqual(['city', 'airfield', 'power']);
    const [city, airfield, power] = s.sites.map((x) => x.pos) as [LonLat, LonLat, LonLat];
    expect(city).toEqual(HOME);
    expect(km(airfield, at(6, 90))).toBeLessThan(0.01);
    expect(km(power, at(5, 315))).toBeLessThan(0.01);

    expect(countByKind(s)).toEqual({ radar: 1, longRange: 1, highAltitude: 1, mediumRange: 2, shortRange: 2, gun: 2 });
    expect(s.defences.every((d) => d.mode === 'auto')).toBe(true);
    for (const d of s.defences) {
      if (d.kind === 'longRange' || d.kind === 'highAltitude') {
        expect(km(d.pos, city)).toBeGreaterThan(2.99);
        expect(km(d.pos, city)).toBeLessThan(4.01);
      }
      if (d.kind === 'mediumRange') expect(km(d.pos, city)).toBeCloseTo(8, 2);
      if (d.kind === 'shortRange' || d.kind === 'gun') {
        expect(Math.min(...s.sites.map((x) => km(d.pos, x.pos)))).toBeLessThan(1);
      }
    }
    const [a, b] = s.defences.filter((d) => d.kind === 'mediumRange');
    expect(km(a!.pos, b!.pos)).toBeCloseTo(16, 1);
    expect(s.launchers.length).toBeGreaterThan(0);
  });

  it('is the same for the same arguments and differs with the seed', () => {
    expect(quickStart(HOME, 'medium', 5, flat)).toEqual(quickStart(HOME, 'medium', 5, flat));
    expect(quickStart(HOME, 'medium', 6, flat)).not.toEqual(quickStart(HOME, 'medium', 5, flat));
  });

  it('puts the radar on the highest ground within 10 km', () => {
    const summit = at(7, 30);
    const hill: HeightField = {
      heightAt: (lon, lat) => 10 + Math.max(0, 500 - groundDistance({ lon, lat }, summit) / 5),
    };
    const radar = quickStart(HOME, 'easy', 1, hill).defences.find((d) => d.kind === 'radar')!;
    expect(km(radar.pos, summit)).toBeLessThan(0.7);
    // A higher summit too far away is left alone.
    const far = at(14, 30);
    const distant: HeightField = {
      heightAt: (lon, lat) => (groundDistance({ lon, lat }, far) < 500 ? 3000 : 10),
    };
    const other = quickStart(HOME, 'easy', 1, distant).defences.find((d) => d.kind === 'radar')!;
    expect(km(other.pos, HOME)).toBeLessThanOrEqual(10.001);
  });

  it('keeps everything on land along a coast', () => {
    // Sea east of a coast 1 km east of the centre, so the airfield cannot go east.
    const coast = at(1, 90).lon;
    const shore: HeightField = { heightAt: (lon) => (lon < coast ? 20 : -50) };
    for (let seed = 0; seed < 5; seed++) {
      const s = quickStart(HOME, 'medium', seed, shore);
      for (const p of positions(s)) expect(shore.heightAt(p.lon, p.lat)).toBeGreaterThan(0);
      expect(validateScenario(s)).toEqual([]);
    }
  });

  it('moves the city ashore when the centre is at sea', () => {
    const island = destination(HOME, 90, 6000);
    const sea: HeightField = {
      heightAt: (lon, lat) => (groundDistance({ lon, lat }, island) < 3000 ? 30 : -100),
    };
    const s = quickStart(HOME, 'easy', 2, sea);
    expect(sea.heightAt(s.sites[0]!.pos.lon, s.sites[0]!.pos.lat)).toBeGreaterThan(0);
  });

  it('still works in open ocean, with no two units on the same spot', () => {
    const s = quickStart(HOME, 'medium', 2, flatTerrain(-100));
    expect(validateScenario(s)).toEqual([]);
    const all = positions(s);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) expect(groundDistance(all[i]!, all[j]!)).toBeGreaterThan(150);
    }
  });

  it('copes with the antimeridian and the poles', () => {
    for (const centre of [{ lon: 179.999, lat: 10 }, { lon: 0, lat: 89.99 }, { lon: -30, lat: -90 }]) {
      expect(validateScenario(quickStart(centre, 'hard', 4, flat))).toEqual([]);
    }
  });

  it('runs to a report', () => {
    const sim = createSimulation(quickStart(HOME, 'medium', 9, flat), flat);
    runToEnd(sim);
    expect(sim.finished).toBe(true);
    const report = sim.report();
    expect(report.interceptors.fired).toBeGreaterThan(0);
    expect(report.sites).toHaveLength(3);
  }, 60_000);
});
