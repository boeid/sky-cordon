import { describe, expect, it } from 'vitest';

import type { Selection } from '../../src/state/types';
import { sidePanels } from '../../src/ui/panels';
import type { PanelsNow } from '../../src/ui/panels';

const missile: Selection = { type: 'threat', id: 1 };
const battery: Selection = { type: 'defence', id: 'd1' };
const open = { inspectorOpen: true, paletteOpen: true };

const planning: PanelsNow = { selection: null, aside: null, pageAllowed: true, unitsAllowed: true };
const running: PanelsNow = { ...planning, unitsAllowed: false };

describe('the info page', () => {
  it('opens for every selection while the player leaves it open', () => {
    for (const selection of [missile, battery]) {
      expect(sidePanels(open, { ...running, selection }).page).toBe('open');
    }
    expect(sidePanels(open, running).page).toBeNull();
  });

  it('stays small for every selection once made small, in planning and in a run', () => {
    const small = { ...open, inspectorOpen: false };
    for (const now of [planning, running]) {
      for (const selection of [missile, battery, { type: 'interceptor', id: 4 } as const, { ...missile }]) {
        expect(sidePanels(small, { ...now, selection }).page).toBe('small');
        // Also the one the units had put aside before.
        expect(sidePanels(small, { ...now, selection, aside: selection }).page).toBe('small');
      }
    }
  });

  it('is not there at all without a selection, or where no page can be', () => {
    for (const choices of [open, { ...open, inspectorOpen: false }]) {
      expect(sidePanels(choices, planning).page).toBeNull();
      expect(sidePanels(choices, { ...running, selection: missile, pageAllowed: false }).page).toBeNull();
    }
  });

  it('is put aside by "Units" for that selection only', () => {
    expect(sidePanels(open, { ...planning, selection: battery, aside: battery })).toEqual({
      page: 'small',
      units: 'open',
    });
    // Another one, and the same unit picked again, have their page.
    for (const selection of [{ type: 'site', id: 's1' } as const, { ...battery }]) {
      expect(sidePanels(open, { ...planning, selection, aside: battery }).page).toBe('open');
    }
  });
});

describe('the unit panel', () => {
  it('makes room for an open page', () => {
    expect(sidePanels(open, planning)).toEqual({ page: null, units: 'open' });
    expect(sidePanels(open, { ...planning, selection: battery })).toEqual({ page: 'open', units: 'small' });
  });

  it('stays small until "Units" is tapped', () => {
    const small = { ...open, paletteOpen: false };
    for (const selection of [null, battery]) {
      expect(sidePanels(small, { ...planning, selection }).units).toBe('small');
    }
  });

  it('is left as it is by a selection while the page is small', () => {
    for (const paletteOpen of [true, false]) {
      const choices = { inspectorOpen: false, paletteOpen };
      expect(sidePanels(choices, { ...planning, selection: battery }).units).toBe(
        sidePanels(choices, planning).units,
      );
    }
  });

  it('is not there outside planning', () => {
    expect(sidePanels(open, { ...running, selection: battery }).units).toBeNull();
  });
});
