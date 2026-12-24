import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FromWorker, ToWorker } from '../src/scene/retouch';
import { createRetoucher, START_LIMIT_MS, type RetoucherParts, type WorkerLike } from '../src/scene/retoucher';

const LOOK = { gamma: 1.3, saturation: 1.2 };
const MAP = new Blob(['map']);
const PICTURE = new Blob(['picture']);
const TILE = { x: 1, y: 2, level: 3 };
const byWorker = 'by the worker' as unknown as ImageBitmap;
const byPage = 'by the page' as unknown as ImageBitmap;

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  readonly got: ToWorker[] = [];
  terminated = false;
  postMessage(message: ToWorker): void {
    this.got.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  say(data: FromWorker): void {
    this.onmessage?.({ data } as MessageEvent<FromWorker>);
  }
}

function harness(change: Partial<RetoucherParts> = {}) {
  const worker = new FakeWorker();
  const timers: { run: () => void; ms: number }[] = [];
  const here = vi.fn((_map: Blob | null) => async () => byPage);
  const retoucher = createRetoucher({
    startWorker: () => worker,
    toneMap: async () => MAP,
    look: LOOK,
    schedule: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    },
    here,
    ...change,
  });
  let isReady = false;
  void retoucher.ready.then(() => (isReady = true));
  return { worker, timers, here, retoucher, isReady: () => isReady };
}

/** Lets everything that is already settled run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('createRetoucher', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('gives the worker the map first, and the pictures once it is ready', async () => {
    const { worker, timers, retoucher, isReady } = harness();
    await settle();
    expect(worker.got).toEqual([{ type: 'start', toneMap: MAP, look: LOOK }]);
    expect(isReady()).toBe(false);
    worker.say({ type: 'ready' });
    await settle();
    expect(isReady()).toBe(true);
    expect(timers).toEqual([]);

    const first = retoucher.retouch(PICTURE, TILE);
    const second = retoucher.retouch(PICTURE, TILE);
    expect(worker.got.slice(1)).toEqual([
      { type: 'picture', id: 0, picture: PICTURE, tile: TILE },
      { type: 'picture', id: 1, picture: PICTURE, tile: TILE },
    ]);
    // Answers may come in any order, and one bad picture is only its own problem.
    worker.say({ type: 'failed', id: 1, message: 'damaged' });
    worker.say({ type: 'done', id: 0, picture: byWorker });
    await expect(first).resolves.toBe(byWorker);
    await expect(second).rejects.toThrow('damaged');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does the work itself when there can be no worker', async () => {
    const { here, retoucher, isReady } = harness({
      startWorker: () => {
        throw new Error('not allowed');
      },
    });
    await settle();
    expect(isReady()).toBe(true);
    await expect(retoucher.retouch(PICTURE, TILE)).resolves.toBe(byPage);
    await expect(retoucher.retouch(PICTURE, TILE)).resolves.toBe(byPage);
    // The map is read once.
    expect(here).toHaveBeenCalledTimes(1);
    expect(here).toHaveBeenCalledWith(MAP, LOOK);
  });

  it('does not wait for ever for a worker that never starts', async () => {
    const { worker, timers, retoucher, isReady } = harness();
    await settle();
    expect(timers.map((t) => t.ms)).toEqual([START_LIMIT_MS]);
    timers[0]!.run();
    await settle();
    expect(isReady()).toBe(true);
    expect(worker.terminated).toBe(true);
    await expect(retoucher.retouch(PICTURE, TILE)).resolves.toBe(byPage);
  });

  it('takes over the open pictures when the worker breaks down', async () => {
    const { worker, retoucher } = harness();
    await settle();
    worker.say({ type: 'ready' });
    const open = retoucher.retouch(PICTURE, TILE);
    worker.onerror!({ message: 'out of memory' } as ErrorEvent);
    await expect(open).resolves.toBe(byPage);
    await expect(retoucher.retouch(PICTURE, TILE)).resolves.toBe(byPage);
    expect(worker.got.filter((m) => m.type === 'picture')).toHaveLength(1);
  });

  it('works without the map: the pictures then keep their own colours', async () => {
    const { worker, retoucher } = harness({ toneMap: () => Promise.reject(new Error('missing')) });
    await settle();
    expect(worker.got).toEqual([{ type: 'start', toneMap: null, look: LOOK }]);
    worker.say({ type: 'ready' });
    const open = retoucher.retouch(PICTURE, TILE);
    worker.say({ type: 'done', id: 0, picture: byWorker });
    await expect(open).resolves.toBe(byWorker);
  });
});
