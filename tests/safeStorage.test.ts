import { describe, expect, it } from 'vitest';

import { memoryStorage, safeStorage } from '../src/app/safeStorage';

describe('safeStorage', () => {
  it('uses the real storage and leaves nothing behind in it', () => {
    const real = memoryStorage();
    expect(safeStorage(() => real)).toBe(real);
    expect(real.getItem('skycordon.probe')).toBeNull();
  });

  it('falls back to memory when storage cannot be opened or written', () => {
    const blocked = (): never => {
      throw new Error('denied');
    };
    for (const open of [blocked, () => ({ getItem: () => null, setItem: blocked, removeItem: () => undefined })]) {
      const storage = safeStorage(open);
      expect(storage.temporary).toBe(true);
      storage.setItem('a', '1');
      expect(storage.getItem('a')).toBe('1');
      storage.removeItem('a');
      expect(storage.getItem('a')).toBeNull();
    }
  });

  it('stays with full storage that has something in it, so that saved plans are not out of sight', () => {
    const full = {
      length: 1,
      getItem: () => 'a plan',
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    expect(safeStorage(() => full)).toBe(full);
  });
});
