import { describe, expect, it } from 'vitest';

import { planLine, replacesOther, suggestName } from '../../src/ui/plans';

describe('the name filled in for saving', () => {
  it('is the one the plan has', () => {
    expect(suggestName('Valley', ['Valley', 'Plan 1'])).toBe('Valley');
    // Also when that save has been deleted.
    expect(suggestName('Valley', [])).toBe('Valley');
  });

  it('is the first free number for a plan that was never saved', () => {
    for (const current of ['New scenario', 'Quick start', 'Previous plan']) {
      expect(suggestName(current, [])).toBe('Plan 1');
      expect(suggestName(current, ['Plan 1', 'Plan 3', 'Valley'])).toBe('Plan 2');
      expect(suggestName(current, ['Plan 1', 'Plan 2'])).toBe('Plan 3');
    }
  });
});

describe('asking before a save is replaced', () => {
  const saved = ['Valley', 'Coast', 'Quick start'];

  it('asks for the name of another plan, however it is spaced', () => {
    expect(replacesOther('Coast', 'Valley', saved)).toBe(true);
    expect(replacesOther('  Coast ', 'New scenario', saved)).toBe(true);
    // A new quick start is not the plan saved under that name long ago.
    expect(replacesOther('Quick start', 'Quick start', saved)).toBe(true);
  });

  it('does not ask for the plan being worked on, or a free name', () => {
    expect(replacesOther('Valley', 'Valley', saved)).toBe(false);
    expect(replacesOther('Hills', 'Valley', saved)).toBe(false);
    expect(replacesOther('Plan 1', 'New scenario', saved)).toBe(false);
    expect(replacesOther('', 'New scenario', saved)).toBe(false);
  });
});

describe('the line under a saved plan', () => {
  it('counts what is in it', () => {
    /** As it reads: the spaces inside a count do not break. */
    const read = (...args: Parameters<typeof planLine>) => planLine(...args).replaceAll('\u00a0', ' ');
    expect(read({ sites: 3, defences: 9, launchers: 9 })).toBe('3 sites, 9 defences, 9 Red launchers');
    expect(read({ sites: 1, defences: 1, launchers: 0 })).toBe('1 site, 1 defence, 0 Red launchers');
  });
});
