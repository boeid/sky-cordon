import { describe, expect, it } from 'vitest';
import { CATALOG, flatTerrain, fromVec, generateAttack, previewPath, surfaceAt, toVec } from '../../src/game';
import type { Difficulty, HeightField } from '../../src/game';
import { LOOKAHEAD_S, LOS_MAX_SAMPLES } from '../../src/game/rules';
import { hasLineOfSight } from '../../src/game/sensing';
import { HOME, at, scenario, site } from './helpers';

/** Each order of an attack as "kind count/interval", in the order they are made. */
const WAVES: Record<Difficulty, string> = {
  easy: 'drone 6/8, drone 6/8, cruise 2/10',
  medium:
    'drone 6/8, drone 6/8, cruise 3/10, ballistic 3/10, cruise 3/10, rocket 10/2, cruise 3/10, rocket 10/2, ' +
    'drone 6/8',
  hard:
    'drone 6/8, drone 6/8, cruise 3/10, ballistic 3/10, cruise 3/10, rocket 10/2, cruise 3/10, rocket 10/2, ' +
    'drone 6/8, drone 6/8, cruise 3/10, ballistic 3/10, rocket 10/2, rocket 6/2',
};

describe('balance numbers', () => {
  it.each<Difficulty>(['easy', 'medium', 'hard'])('sends the %s waves', (difficulty) => {
    const made = generateAttack(scenario({ sites: [site('s')] }), difficulty, flatTerrain(10));
    const sent = made.launchers.map((l) => `${l.kind} ${l.orders[0]!.count}/${l.orders[0]!.interval}`);
    expect(sent.join(', ')).toBe(WAVES[difficulty]);
  });

  it('starts easy orders within two minutes, whatever their flight times', () => {
    for (let seed = 0; seed < 10; seed++) {
      const made = generateAttack(scenario({ seed, sites: [site('s')] }), 'easy', flatTerrain(10));
      for (const l of made.launchers) {
        expect(l.orders[0]!.startTime).toBeGreaterThanOrEqual(0);
        expect(l.orders[0]!.startTime).toBeLessThanOrEqual(120);
      }
    }
  });

  it('scatters rockets 150 m and blasts 120 m', () => {
    const rocket = CATALOG.launchers.rocket;
    expect(rocket.blastM).toBe(120);
    expect(rocket.flight).toMatchObject({ type: 'arc', scatterM: 150 });
  });

  it('climbs at 60 m/s (cruise) and 15 m/s (drone), looking 30 s ahead', () => {
    expect(CATALOG.launchers.cruise.flight).toMatchObject({ climbRate: 60 });
    expect(CATALOG.launchers.drone.flight).toMatchObject({ climbRate: 15 });
    expect(LOOKAHEAD_S).toBe(30);
  });

  it('starts climbing for a hill about 30 seconds before reaching it', () => {
    // A cliff edge 20 km from the launch point: 500 m of ground beyond it.
    const edge = at(20).lon;
    const step: HeightField = { heightAt: (lon) => (lon > edge ? 500 : 0) };
    const path = previewPath('cruise', HOME, at(60), [], step, 2000);
    const first = path.find((p) => p.h > 61)!;
    const before = surfaceAt(flatTerrain(), first.lon, first.lat);
    expect(before).toBe(0);
    const secondsEarly = ((edge - first.lon) * 111_195) / CATALOG.launchers.cruise.speed;
    expect(secondsEarly).toBeGreaterThan(29);
    expect(secondsEarly).toBeLessThan(33);
  });

  it('samples a long line of sight at up to 192 points', () => {
    expect(LOS_MAX_SAMPLES).toBe(192);
    let lookups = 0;
    const counting: HeightField = {
      heightAt: () => {
        lookups++;
        return 0;
      },
    };
    const from = toVec(HOME.lon, HOME.lat, 9000);
    const far = at(200);
    expect(hasLineOfSight(from, toVec(far.lon, far.lat, 9000), counting)).toBe(true);
    expect(lookups).toBe(192);
    expect(fromVec(from).h).toBeCloseTo(9000, 3);
  });
});
