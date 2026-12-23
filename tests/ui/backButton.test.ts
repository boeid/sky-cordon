import { describe, expect, it } from 'vitest';

import { EXIT_WINDOW_MS, backHandler, topLayer } from '../../src/ui/backButton';

function setup(open: number) {
  const state = { open, warnings: 0, time: 1000 };
  const back = backHandler({
    closeTop: () => {
      if (state.open === 0) return false;
      state.open--;
      return true;
    },
    warn: () => {
      state.warnings++;
    },
    now: () => state.time,
  });
  return { state, back };
}

describe('backHandler', () => {
  it('closes one open thing per press and stays in the app', () => {
    const { state, back } = setup(2);
    expect(back()).toBe(true);
    expect(state.open).toBe(1);
    expect(back()).toBe(true);
    expect(state.open).toBe(0);
    expect(state.warnings).toBe(0);
  });

  it('warns on the first press at the root and leaves on a quick second press', () => {
    const { state, back } = setup(0);
    expect(back()).toBe(true);
    expect(state.warnings).toBe(1);
    state.time += EXIT_WINDOW_MS;
    expect(back()).toBe(false);
  });

  it('warns again when the second press comes too late', () => {
    const { state, back } = setup(0);
    expect(back()).toBe(true);
    state.time += EXIT_WINDOW_MS + 1;
    expect(back()).toBe(true);
    expect(state.warnings).toBe(2);
  });

  it('forgets the warning once something was closed in between', () => {
    const { state, back } = setup(0);
    expect(back()).toBe(true);
    state.open = 1;
    expect(back()).toBe(true);
    expect(back()).toBe(true);
    expect(state.warnings).toBe(2);
  });
});

describe('topLayer', () => {
  const all = { editor: true, menu: true, tool: true, timeline: true, selection: true };

  it('closes the timeline after a tool and before the selection', () => {
    expect(topLayer(all)).toBe('editor');
    expect(topLayer({ ...all, editor: false })).toBe('menu');
    expect(topLayer({ ...all, editor: false, menu: false })).toBe('tool');
    expect(topLayer({ ...all, editor: false, menu: false, tool: false })).toBe('timeline');
    expect(topLayer({ ...all, editor: false, menu: false, tool: false, timeline: false })).toBe('selection');
  });

  it('is null when nothing is open', () => {
    expect(topLayer({ editor: false, menu: false, tool: false, timeline: false, selection: false })).toBeNull();
  });
});
