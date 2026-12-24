import { describe, expect, it } from 'vitest';

import { ENEMY_KINDS } from '../../src/game';
import type { ThreatKind } from '../../src/game';
import { enemyLine, tapEnemy } from '../../src/ui/enemy';

const all = [...ENEMY_KINDS];

describe('choosing enemy weapons', () => {
  it('takes one tap from all to one kind', () => {
    for (const kind of ENEMY_KINDS) expect(tapEnemy(all, kind)).toEqual([kind]);
  });

  it('adds and removes kinds with further taps', () => {
    expect(tapEnemy(['rocket'], 'drone')).toEqual(['drone', 'rocket']);
    expect(tapEnemy(['drone', 'rocket'], 'rocket')).toEqual(['drone']);
    expect(tapEnemy(['cruise'], 'ballistic')).toEqual(['ballistic', 'cruise']);
  });

  it('is all again when the last kind goes, when all four are on, and after "All"', () => {
    expect(tapEnemy(['rocket'], 'rocket')).toEqual(all);
    expect(tapEnemy(['ballistic', 'cruise', 'drone'], 'rocket')).toEqual(all);
    expect(tapEnemy(['rocket'], 'all')).toEqual(all);
    expect(tapEnemy(all, 'all')).toEqual(all);
  });

  it('never comes to nothing, whatever is tapped', () => {
    let chosen: ThreatKind[] = all;
    for (let i = 0; i < 200; i++) {
      chosen = tapEnemy(chosen, ENEMY_KINDS[(i * 7 + Math.floor(i / 5)) % 4]!);
      expect(chosen.length).toBeGreaterThan(0);
    }
  });

  it('says in one line what will come', () => {
    expect(enemyLine(all)).toBe('All kinds of weapons.');
    expect(enemyLine(['ballistic'])).toBe('Only ballistic missiles.');
    expect(enemyLine(['drone', 'rocket'])).toBe('Drones and rockets.');
    expect(enemyLine(['rocket', 'ballistic'])).toBe('Ballistic missiles and rockets.');
    expect(enemyLine(['cruise', 'drone', 'rocket'])).toBe('Cruise missiles, drones and rockets.');
  });
});
