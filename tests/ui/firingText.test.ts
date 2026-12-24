import { describe, expect, it } from 'vitest';

import type { FiringState } from '../../src/game';
import { firingLines, heightText } from '../../src/ui/firingText';

const missile = { threatId: 1, kind: 'ballistic' } as const;
const line = (state: FiringState, gun = false) => firingLines(state, gun, 0);

describe('the line about what a battery is doing', () => {
  it('gives the reason in plain words and whole kilometres', () => {
    expect(line({ is: 'high', ...missile, heightKm: 62.3, limitKm: 30 })).toEqual(['Ballistic missile 62 km up: too high, this battery reaches 30 km.']);
    expect(line({ is: 'far', ...missile, distanceKm: 140.2, rangeKm: 120 })).toEqual(['Ballistic missile 140 km away: too far, reaches 120 km.']);
    expect(line({ is: 'low', ...missile, heightKm: 12.4, limitKm: 20 })).toEqual(['Ballistic missile 12 km up: too low, this battery starts at 20 km.']);
    expect(line({ is: 'low', threatId: 2, kind: 'cruise', heightKm: 0.02, limitKm: 0.05 })).toEqual(['Cruise missile is too low for this battery.']);
    expect(line({ is: 'fan', ...missile, fan: 1 })).toEqual(['Ballistic missile is outside Fan 1.']);
    expect(line({ is: 'unseen', ...missile })).toEqual(['Ballistic missile not seen by any radar yet.']);
    expect(line({ is: 'taken', ...missile })).toEqual(['Another battery has taken it.']);
    expect(line({ is: 'channels', ...missile })).toEqual(['All channels busy.']);
    expect(line({ is: 'reloading', ...missile, seconds: 2.4 })).toEqual(['Reloading: 3 s.']);
    expect(line({ is: 'firing', ...missile })).toEqual(['About to fire.']);
    expect(line({ is: 'noThreat' })).toEqual(['Nothing in the air that it can hit.']);
    expect(line({ is: 'holding' })).toEqual(['Holding fire.']);
    expect(line({ is: 'empty' })).toEqual(['Out of interceptors.']);
    expect(line({ is: 'empty' }, true)).toEqual(['Out of bursts.']);
  });

  it('never rounds a number to one that reads as within the limit', () => {
    expect(line({ is: 'high', ...missile, heightKm: 30.2, limitKm: 30 })[0]).toContain('31 km up');
    expect(line({ is: 'low', ...missile, heightKm: 19.8, limitKm: 20 })[0]).toContain('19 km up');
    expect(line({ is: 'far', ...missile, distanceKm: 120.1, rangeKm: 120 })[0]).toContain('121 km away');
  });

  it('puts the interceptors in the air first, with a short second line', () => {
    expect(firingLines({ is: 'high', ...missile, heightKm: 62.3, limitKm: 30 }, false, 2)).toEqual(['2 interceptors in the air.', 'Next: 62 km up, limit 30 km.']);
    expect(firingLines({ is: 'taken', ...missile }, false, 1)).toEqual(['1 interceptor in the air.', 'Others have the next one.']);
    expect(firingLines({ is: 'engaging' }, false, 1)).toEqual(['1 interceptor in the air.']);
  });

  it('leaves out what the panel says already', () => {
    expect(line({ is: 'destroyed' })).toEqual([]);
    expect(line({ is: 'switching', seconds: 4 })).toEqual([]);
    expect(firingLines(null, false, 0)).toEqual([]);
  });

  it('does not report the pause between two bursts of a gun', () => {
    expect(line({ is: 'reloading', ...missile, seconds: 0.6 }, true)).toEqual(['Firing.']);
    expect(line({ is: 'firing', ...missile }, true)).toEqual(['Firing.']);
    expect(line({ is: 'reloading', ...missile, seconds: 4 }, true)).toEqual(['Reloading: 4 s.']);
  });

  it('gives a height to a tenth near the ground', () => {
    expect([60, 2500, 9960, 62_400].map(heightText)).toEqual(['0.1 km', '2.5 km', '10 km', '62 km']);
  });
});
