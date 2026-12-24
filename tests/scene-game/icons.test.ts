import { describe, expect, it } from 'vitest';

import { IconCache, iconKey, iconSize } from '../../src/scene/game/iconKeys';
import type { IconId } from '../../src/scene/game/iconKeys';

const ids: IconId[] = [
  ...(['city', 'airfield', 'power', 'harbour'] as const).map((kind) => ({ type: 'unit', group: 'site', kind }) as const),
  ...(['radar', 'longRange', 'highAltitude', 'mediumRange', 'shortRange', 'gun'] as const).map(
    (kind) => ({ type: 'unit', group: 'defence', kind }) as const,
  ),
  ...(['ballistic', 'cruise', 'drone', 'rocket'] as const).map(
    (kind) => ({ type: 'unit', group: 'launcher', kind }) as const,
  ),
  ...(['ballistic', 'cruise', 'drone', 'rocket', 'interceptor'] as const).map(
    (kind) => ({ type: 'flyer', kind }) as const,
  ),
  ...(['highlight', 'stand', 'standEmpty', 'standChosen', 'standChosenEmpty', 'reticle', 'flash', 'burst', 'puff', 'smoke', 'scorch'] as const).map(
    (mark) => ({ type: 'mark', mark }) as const,
  ),
];

describe('icon keys', () => {
  it('differ for every icon, dead or alive', () => {
    const dead = ids.filter((id) => id.type === 'unit').map((id) => ({ ...id, dead: true }) as IconId);
    const all = [...ids, ...dead];
    expect(new Set(all.map(iconKey)).size).toBe(all.length);
  });

  it('do not depend on how the id object was made', () => {
    expect(iconKey({ type: 'unit', group: 'defence', kind: 'gun', dead: false })).toBe(
      iconKey({ kind: 'gun', group: 'defence', type: 'unit' }),
    );
  });

  it('keep units and moving objects readable', () => {
    for (const id of ids) {
      if (id.type === 'unit') {
        expect(iconSize(id)).toBeGreaterThanOrEqual(24);
        expect(iconSize(id)).toBeLessThanOrEqual(32);
      }
    }
  });
});

describe('icon cache', () => {
  it('draws each icon once', () => {
    let made = 0;
    const cache = new IconCache(() => ++made);
    const first = cache.get({ type: 'flyer', kind: 'drone' });
    const again = cache.get({ type: 'flyer', kind: 'drone' });
    cache.get({ type: 'flyer', kind: 'cruise' });
    expect(made).toBe(2);
    expect(cache.size).toBe(2);
    expect(again).toEqual(first);
    expect(first.key).toBe('sc:flyer:drone');
  });
});
