import { describe, expect, it } from 'vitest';

import { formatClock, formatNumber, formatPercent, formatTimeLeft, shareOf } from '../../src/ui/format';

describe('formatting', () => {
  it('writes the clock as m:ss, and h:mm:ss from an hour on', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65.9)).toBe('1:05');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });

  it('rounds time left up, so it does not read 0 early', () => {
    expect(formatTimeLeft(0.2)).toBe('1 s');
    expect(formatTimeLeft(59)).toBe('59 s');
    expect(formatTimeLeft(60)).toBe('1:00');
    expect(formatTimeLeft(Number.POSITIVE_INFINITY)).toBe('-');
  });

  it('drops trailing zeros', () => {
    expect(formatNumber(0.05)).toBe('0.05');
    expect(formatNumber(120)).toBe('120');
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatPercent(0.45)).toBe('45%');
  });

  it('says how far along the timeline a time is', () => {
    expect(shareOf(30, 120)).toBe(0.25);
    expect(shareOf(130, 120)).toBe(1);
    expect(shareOf(-1, 120)).toBe(0);
    expect(shareOf(0, 0)).toBe(0);
    expect(shareOf(Number.NaN, 120)).toBe(0);
  });
});
