import { afterEach, describe, expect, it, vi } from 'vitest';

import { keptStorage } from '../src/app/keptStorage';
import type { Journal, Write } from '../src/app/keptStorage';
import { memoryStorage } from '../src/app/safeStorage';
import type { StorageLike } from '../src/state/types';

/** A phone: localStorage reaches its disk only when `flush` says so, the journal at once. */
function phone() {
  let disk = new Map<string, string>();
  let page = new Map<string, string>();
  const journal = new Map<string, Write>();
  let time = 1_000_000;
  const local: StorageLike = {
    getItem: (key) => page.get(key) ?? null,
    setItem: (key, value) => void page.set(key, value),
    removeItem: (key) => void page.delete(key),
  };
  const openJournal = (): Promise<Journal> =>
    Promise.resolve({ writes: new Map(journal), put: (key, write) => void journal.set(key, write) });
  return {
    local,
    journal,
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
        writes: new Map(),
        put: () => {
          throw new Error('closed');
        },
      }),
    );
    failing.setItem('plan', '2');
    expect(failing.getItem('plan')).toBe('2');
  });

  it('does not hold up the start for longer than two seconds', async () => {
    vi.useFakeTimers();
    const p = phone();
    const starting = p.start(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(2000);
    (await starting).setItem('plan', '1');
    expect(p.values()).toEqual({ plan: '1' });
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
