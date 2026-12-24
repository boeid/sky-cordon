import { afterEach, describe, expect, it, vi } from 'vitest';

import { keptStorage } from '../src/app/keptStorage';
import type { Journal, Write } from '../src/app/keptStorage';
import { memoryStorage } from '../src/app/safeStorage';
import type { StorageLike } from '../src/state/types';

/** A phone: localStorage reaches its disk only when `flush` says so, the journal at once. */
function phone(roomFor = Infinity) {
  let disk = new Map<string, string>();
  let page = new Map<string, string>();
  const journal = new Map<string, Write>();
  let time = 1_000_000;
  const local: StorageLike = {
    getItem: (key) => page.get(key) ?? null,
    setItem(key, value) {
      const next = new Map(page).set(key, value);
      if ([...next].flat().join('').length > roomFor) throw new Error('quota');
      page = next;
    },
    removeItem: (key) => void page.delete(key),
  };
  const openJournal = (): Promise<Journal> =>
    Promise.resolve({
      since: (stamp) =>
        Promise.resolve([...journal].filter(([, w]) => w.stamp > stamp).sort(([, a], [, b]) => a.stamp - b.stamp)),
      put: (key, write) => void journal.set(key, write),
    });
  return {
    local,
    journal,
    openJournal,
    start: (open = openJournal): Promise<StorageLike> => keptStorage(local, open, () => time++),
    flush: () => void (disk = new Map(page)),
    kill: () => void (page = new Map(disk)),
    setClock: (to: number) => void (time = to),
    values: () => Object.fromEntries([...page].filter(([key]) => key !== 'skycordon.stamp')),
  };
}
const broken = (): Promise<Journal> => Promise.reject(new Error('no IndexedDB'));

afterEach(() => {
  vi.useRealTimers();
});

describe('storage that survives a killed app', () => {
  it('has what was written and removed a moment before', async () => {
    const p = phone();
    const first = await p.start();
    first.setItem('plan', 'old');
    first.setItem('gone', 'x');
    p.flush();
    first.setItem('plan', 'new');
    first.setItem('save', 'Doha');
    first.removeItem('gone');
    p.kill();
    expect(p.values()).toEqual({ plan: 'old', gone: 'x' });
    const second = await p.start();
    expect(second.getItem('plan')).toBe('new');
    expect(p.values()).toEqual({ plan: 'new', save: 'Doha' });
  });

  it('puts a write into the journal at once', async () => {
    const p = phone();
    const storage = await p.start();
    storage.setItem('plan', '1');
    expect(p.journal.get('plan')?.value).toBe('1');
  });

  it('has it also when the app is killed again before anything has reached the disk', async () => {
    const p = phone();
    (await p.start()).setItem('plan', '1');
    p.kill();
    (await p.start()).setItem('save', '2');
    p.kill();
    await p.start();
    expect(p.values()).toEqual({ plan: '1', save: '2' });
  });

  it('changes nothing when nothing is missing', async () => {
    const p = phone();
    const first = await p.start();
    first.setItem('plan', '1');
    first.setItem('plan', '2');
    p.flush();
    p.kill();
    const write = vi.spyOn(p.local, 'setItem');
    await p.start();
    expect(write).not.toHaveBeenCalled();
    expect(p.values()).toEqual({ plan: '2' });
  });

  it('keeps what an earlier version stored', async () => {
    const p = phone();
    p.local.setItem('save', 'from before');
    p.flush();
    (await p.start()).setItem('plan', '1');
    p.kill();
    await p.start();
    expect(p.values()).toEqual({ save: 'from before', plan: '1' });
  });

  it('never puts an old write over a newer one that was made without a journal', async () => {
    const p = phone();
    (await p.start()).setItem('plan', 'old');
    p.kill();
    // This time the journal does not open: the old write is not given back, and work goes on without it.
    (await p.start(broken)).setItem('plan', 'newer');
    p.flush();
    p.kill();
    await p.start();
    expect(p.values()).toEqual({ plan: 'newer' });
  });

  it('keeps the order when the clock is put back', async () => {
    const p = phone();
    const first = await p.start();
    first.setItem('plan', '1');
    p.flush();
    p.setClock(5);
    first.setItem('plan', '2');
    p.kill();
    const second = await p.start();
    expect(second.getItem('plan')).toBe('2');
    second.setItem('plan', '3');
    p.kill();
    expect((await p.start()).getItem('plan')).toBe('3');
  });
});

describe('putting back', () => {
  it('needs no more room than there was', async () => {
    const p = phone(42); // of which 22 for the stamp
    const first = await p.start();
    first.setItem('a', 'long value');
    p.flush();
    first.setItem('a', '');
    first.setItem('b', 'long value');
    first.setItem('a', 'x');
    p.kill();
    await p.start();
    expect(p.values()).toEqual({ a: 'x', b: 'long value' });
  });

  it('is done again when it was cut short', async () => {
    const p = phone();
    const first = await p.start();
    first.setItem('a', '1');
    first.setItem('b', '22');
    p.kill();
    const { setItem } = p.local;
    p.local.setItem = (key, value) => {
      if (key === 'b') throw new Error('killed');
      setItem(key, value);
    };
    await p.start();
    p.flush();
    p.local.setItem = setItem;
    await p.start();
    expect(p.values()).toEqual({ a: '1', b: '22' });
  });
});

describe('without a journal', () => {
  it('is the plain storage when it cannot be opened or fails later', async () => {
    const p = phone();
    const plain = await p.start(broken);
    plain.setItem('plan', '1');
    plain.setItem('gone', '1');
    plain.removeItem('gone');
    expect(p.values()).toEqual({ plan: '1' });
    const failing = await p.start(() =>
      Promise.resolve({
        since: () => Promise.resolve([]),
        put: () => {
          throw new Error('closed');
        },
      }),
    );
    failing.setItem('plan', '2');
    expect(failing.getItem('plan')).toBe('2');
  });

  it('does not hold up the start for longer than five seconds, and one that comes later has all that was written', async () => {
    vi.useFakeTimers();
    const p = phone();
    (await p.start()).setItem('plan', 'old');
    p.kill();
    const starting = p.start(() => new Promise((resolve) => setTimeout(() => resolve(p.openJournal()), 6000)));
    await vi.advanceTimersByTimeAsync(5000);
    const storage = await starting;
    storage.setItem('plan', '1');
    storage.setItem('save', '1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.values()).toEqual({ plan: '1', save: '1' });
    p.kill();
    await p.start();
    expect(p.values()).toEqual({ plan: '1', save: '1' });
  });

  it('leaves storage in memory as it is', async () => {
    const memory = { ...memoryStorage(), temporary: true };
    expect(await keptStorage(memory, broken)).toBe(memory);
  });

  it('says so when there is no room, and notes nothing down', async () => {
    const p = phone();
    const storage = await p.start();
    p.local.setItem = () => {
      throw new Error('quota');
    };
    expect(() => storage.setItem('plan', '1')).toThrow('quota');
    expect(p.journal.size).toBe(0);
  });
});
