import { describe, expect, it } from 'vitest';

import { formatHeight } from '../../src/ui/format';
import { soonest } from '../../src/ui/rows';

const item = (id: number, at: number) => ({ id, at });

describe('a row along the bottom', () => {
  it('has the soonest first, and keeps those due together in the order of their numbers', () => {
    const list = [item(7, 4), item(3, 9), item(5, 4), item(2, 30)];
    const { shown, more } = soonest(list, (x) => x.at, 24);
    expect(shown.map((x) => x.id)).toEqual([5, 7, 3, 2]);
    expect(more).toBe(0);
    // However they come in.
    expect(soonest([...list].reverse(), (x) => x.at, 24).shown).toEqual(shown);
    expect(list.map((x) => x.id)).toEqual([7, 3, 5, 2]);
  });

  it('sums up what is beyond its limit', () => {
    const list = Array.from({ length: 60 }, (_, i) => item(i, 60 - i));
    const { shown, more } = soonest(list, (x) => x.at, 24);
    expect(shown).toHaveLength(24);
    expect(shown[0]).toEqual(item(59, 1));
    expect(more).toBe(36);
  });
});

describe('a height', () => {
  it('is in metres low down and in km higher up', () => {
    expect(formatHeight(0)).toBe('0 m');
    expect(formatHeight(-3)).toBe('0 m');
    expect(formatHeight(431.4)).toBe('431 m');
    expect(formatHeight(1000)).toBe('1 km');
    expect([2540, 9960, 62_400].map(formatHeight)).toEqual(['2.5 km', '10 km', '62 km']);
    expect(formatHeight(Number.NaN)).toBe('-');
  });
});
