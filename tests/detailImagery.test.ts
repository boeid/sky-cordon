import { describe, expect, it } from 'vitest';

import { parseParams } from '../src/app/params';
import {
  creditList,
  DETAIL_CREDIT_HTML,
  DETAIL_CREDIT_SENTENCE,
  DETAIL_CREDIT_TEXT,
  DETAIL_HEIGHTS,
  detailPreference,
  detailTileUrl,
  DetailSwitch,
  detailView,
  hidesLayersBelow,
  loadClock,
  FAILURE_LIMIT,
  FIRST_RETRY_MS,
  LOADED_FRAMES,
  LONGEST_RETRY_MS,
  QUICK_RETRY_MS,
  SILENCE_MS,
  SLOW_LOAD_MS,
} from '../src/terrain/detailImagery';
import { HttpStatusError } from '../src/terrain/terrarium';

/** A switch with a hand-wound clock, network and server. */
function harness() {
  const probes: ((ok: boolean) => void)[] = [];
  let timers: { run: () => void; ms: number; at: number }[] = [];
  let changes = 0;
  let now = 0;
  const net = { online: true };
  const control = new DetailSwitch({
    probe: () => new Promise((resolve) => probes.push(resolve)),
    online: () => net.online,
    schedule: (run, ms) => {
      const timer = { run, ms, at: now + ms };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    changed: () => changes++,
  });
  return {
    control,
    net,
    probes,
    changes: () => changes,
    waits: () => timers.map((t) => t.ms),
    async answer(ok: boolean) {
      probes.at(-1)!(ok);
      await Promise.resolve();
    },
    fire() {
      const [timer] = timers.splice(0, 1);
      timer!.run();
    },
    /** Lets `ms` pass and runs the timers that fall due. */
    wait(ms: number) {
      now += ms;
      for (const timer of timers.filter((t) => t.at <= now)) {
        timers = timers.filter((t) => t !== timer);
        timer.run();
      }
    },
  };
}

const lost = () => new Error('net::ERR_INTERNET_DISCONNECTED');
import { STREAMED_SEA, evenSea } from '../src/terrain/imageryPixels';

describe('detail tile addresses', () => {
  it('address the 2016 layer of the geographic matrix set, row before column', () => {
    expect(detailTileUrl(6, 66, 18)).toBe('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless/default/WGS84/6/18/66.jpg');
    expect(detailTileUrl(0, 1, 0)).toBe('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless/default/WGS84/0/0/1.jpg');
  });
});

describe('detail imagery credit', () => {
  it('has the wording the service asks for, with links on the map', () => {
    expect(DETAIL_CREDIT_SENTENCE).toBe(
      'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)',
    );
    const shown = DETAIL_CREDIT_HTML.replace(/<[^>]+>/g, '');
    expect(shown).toBe(`${DETAIL_CREDIT_SENTENCE}, CC BY 4.0`);
    expect(DETAIL_CREDIT_HTML).toContain('href="https://cloudless.eox.at"');
    expect(DETAIL_CREDIT_HTML).toContain('href="https://creativecommons.org/licenses/by/4.0/"');
  });

  it('is in the list while the imagery is in use and only then', () => {
    const bundled = ['NASA', 'ESA', 'ESA', '', 'Terrain'];
    expect(creditList(bundled, false)).toEqual(['NASA', 'ESA', 'Terrain']);
    const on = creditList(bundled, true);
    expect(on).toEqual(['NASA', 'ESA', 'Terrain', DETAIL_CREDIT_TEXT]);
    // Fed its own output (or a list that already has the credit) it still behaves.
    expect(creditList(on, false)).toEqual(['NASA', 'ESA', 'Terrain']);
    expect(creditList(on, true)).toEqual(on);
  });
});

describe('when detail is drawn', () => {
  it('asks for nothing from high up and fades in on the way down', () => {
    expect(detailView(20_000_000, false)).toEqual({ show: false, alpha: 0 });
    expect(detailView(DETAIL_HEIGHTS.fadeStart, false).show).toBe(false);
    const halfway = detailView((DETAIL_HEIGHTS.fadeStart + DETAIL_HEIGHTS.full) / 2, false);
    expect(halfway).toEqual({ show: true, alpha: 0.5 });
    expect(detailView(DETAIL_HEIGHTS.full, true)).toEqual({ show: true, alpha: 1 });
    expect(detailView(500, false)).toEqual({ show: true, alpha: 1 });
  });

  it('does not flicker around the threshold', () => {
    const between = (DETAIL_HEIGHTS.fadeStart + DETAIL_HEIGHTS.off) / 2;
    expect(detailView(between, true).show).toBe(true);
    expect(detailView(between, false).show).toBe(false);
    expect(detailView(DETAIL_HEIGHTS.off, true).show).toBe(false);
  });

  it('switches the layers below off only while nothing of them can be seen', () => {
    // Not before a view is complete, and then without a break while new places load.
    expect(hidesLayersBelow(1, true, 0, false)).toBe(false);
    expect(hidesLayersBelow(1, true, null, false)).toBe(true);
    expect(hidesLayersBelow(1, true, 0, true)).toBe(true);
    // Back at once when it fades, or when the network goes.
    expect(hidesLayersBelow(0.99, true, null, true)).toBe(false);
    expect(hidesLayersBelow(1, false, null, true)).toBe(false);
  });

  it('brings the layers below back while a place is slow to load, once', () => {
    const clock = loadClock();
    let hidden = false;
    let changes = 0;
    let now = 0;
    const frames = (loaded: boolean, count: number, every = 100): boolean => {
      for (let i = 0; i < count; i++) {
        const next = hidesLayersBelow(1, true, clock(loaded, (now += every)), hidden);
        if (next !== hidden) changes++;
        hidden = next;
      }
      return hidden;
    };
    expect(frames(true, LOADED_FRAMES)).toBe(true);
    changes = 0;
    // A new place: hidden for SLOW_LOAD_MS from the first incomplete frame, then shown.
    expect(frames(false, 1)).toBe(true);
    expect(frames(false, 1, SLOW_LOAD_MS - 1)).toBe(true);
    expect(frames(false, 1, 1)).toBe(false);
    // A queue that is empty for a moment between two batches is not a loaded globe, nor a new start.
    expect(frames(true, LOADED_FRAMES - 1)).toBe(false);
    expect(frames(false, 5)).toBe(false);
    expect(frames(true, LOADED_FRAMES)).toBe(true);
    expect(changes).toBe(2);
    // The next place has the whole time again.
    expect(frames(false, 1, SLOW_LOAD_MS)).toBe(true);
  });

  it('counts a loading time only while the globe is incomplete', () => {
    const clock = loadClock();
    expect([clock(false, 1000), clock(false, 1500)]).toEqual([0, 500]);
    // One empty queue does not stop the clock.
    expect([clock(true, 2000), clock(false, 2500)]).toEqual([1000, 1500]);
    for (let i = 1; i < LOADED_FRAMES; i++) expect(clock(true, 3000)).not.toBeNull();
    expect([clock(true, 3000), clock(true, 9000), clock(false, 9500)]).toEqual([null, null, 0]);
  });

  it('can be set back, to take a place that is loading already for a slow one', () => {
    const clock = loadClock();
    clock(false, 1000);
    clock(false, 2000 - SLOW_LOAD_MS);
    expect(clock(false, 2016)).toBeGreaterThanOrEqual(SLOW_LOAD_MS);
  });
});

describe('detail preference', () => {
  it('follows the setting when the URL says nothing', () => {
    const wanted = detailPreference(null);
    expect([wanted(true), wanted(false), wanted(true)]).toEqual([true, false, true]);
  });

  it('lets the URL win until the player changes the setting', () => {
    const wanted = detailPreference(false);
    expect([wanted(true), wanted(true)]).toEqual([false, false]);
    expect(wanted(false)).toBe(false);
    expect(wanted(true)).toBe(true);
    expect(detailPreference(true)(false)).toBe(true);
  });

  it('reads the detail URL parameter', () => {
    expect(parseParams('').detail).toBeNull();
    expect(parseParams('?detail=on').detail).toBe(true);
    expect(parseParams('?detail=OFF').detail).toBe(false);
    expect(parseParams('?detail=maybe').detail).toBeNull();
  });
});

describe('detail switch', () => {
  it('is used only once the service has answered', async () => {
    const h = harness();
    expect([h.control.inUse, h.control.mayFetch, h.probes.length]).toEqual([false, false, 0]);
    h.control.setWanted(true);
    expect([h.control.inUse, h.control.mayFetch, h.probes.length]).toEqual([false, false, 1]);
    await h.answer(true);
    expect([h.control.inUse, h.control.mayFetch, h.control.generation, h.changes()]).toEqual([true, true, 0, 1]);
  });

  it('switches off and on with the setting', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    h.control.setWanted(false);
    expect([h.control.inUse, h.control.mayFetch]).toEqual([false, false]);
    h.control.setWanted(true);
    await h.answer(true);
    expect([h.control.inUse, h.control.mayFetch]).toEqual([true, true]);
  });

  it('ignores an answer that arrives after it was switched off', async () => {
    const h = harness();
    h.control.setWanted(true);
    h.control.setWanted(false);
    await h.answer(true);
    expect([h.control.inUse, h.control.mayFetch, h.waits()]).toEqual([false, false, []]);
  });

  it('asks an unreachable service once at a time, further apart each time', async () => {
    const h = harness();
    h.control.setWanted(true);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      await h.answer(false);
      expect(h.waits()).toHaveLength(1);
      waits.push(h.waits()[0]!);
      h.fire();
    }
    expect(waits.slice(0, 4)).toEqual([QUICK_RETRY_MS, FIRST_RETRY_MS, FIRST_RETRY_MS * 2, FIRST_RETRY_MS * 4]);
    expect(waits.at(-1)).toBe(LONGEST_RETRY_MS);
    expect(h.probes).toHaveLength(8);
    expect([h.control.inUse, h.changes()]).toEqual([false, 0]);
  });

  it('does not try while the device is offline, and tries when it comes back', async () => {
    const h = harness();
    h.net.online = false;
    h.control.setWanted(true);
    expect([h.probes.length, h.waits()]).toEqual([0, []]);
    h.net.online = true;
    h.control.networkChanged();
    expect(h.probes).toHaveLength(1);
    await h.answer(true);
    expect(h.control.mayFetch).toBe(true);
  });

  it('keeps what it has when the network goes, and reloads when it returns', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    h.net.online = false;
    h.control.networkChanged();
    expect([h.control.inUse, h.control.mayFetch, h.probes.length]).toEqual([true, false, 1]);
    h.net.online = true;
    h.control.networkChanged();
    await h.answer(true);
    expect([h.control.mayFetch, h.control.generation]).toEqual([true, 1]);
  });

  it('stops asking after several failed tiles in a row', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    for (let i = 1; i < FAILURE_LIMIT; i++) h.control.tileFailed(lost());
    h.control.tileLoaded();
    for (let i = 1; i < FAILURE_LIMIT; i++) h.control.tileFailed(lost());
    expect(h.control.mayFetch).toBe(true);
    h.control.tileFailed(lost());
    expect([h.control.inUse, h.control.mayFetch, h.waits()]).toEqual([true, false, [FIRST_RETRY_MS]]);
    // The rest of the batch that was in flight changes nothing.
    for (let i = 0; i < 20; i++) h.control.tileFailed(lost());
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
  });

  it('waits longer when the service answers but tiles still fail', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    const fail = () => {
      for (let i = 0; i < FAILURE_LIMIT; i++) h.control.tileFailed(new HttpStatusError(503, 'u'));
    };
    fail();
    h.fire();
    await h.answer(true);
    fail();
    expect(h.waits()).toEqual([FIRST_RETRY_MS * 2]);
    h.fire();
    await h.answer(true);
    h.control.tileLoaded();
    fail();
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
  });

  it('tries again soon after the very first failure only', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(false);
    expect(h.waits()).toEqual([QUICK_RETRY_MS]);
    h.fire();
    await h.answer(true);
    h.control.tileLoaded();
    // Not after a later one, whether of pictures or of a test request.
    for (let i = 0; i < FAILURE_LIMIT; i++) h.control.tileFailed(lost());
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
    h.control.setWanted(false);
    h.control.setWanted(true);
    await h.answer(false);
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
  });

  it('counts failed pictures as the first failure too', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    for (let i = 0; i < FAILURE_LIMIT; i++) h.control.tileFailed(lost());
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
    h.fire();
    await h.answer(false);
    expect(h.waits()).toEqual([FIRST_RETRY_MS * 2]);
  });

  it('takes a silent service for gone and cancels what is open', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    const cancelled: number[] = [];
    h.control.tileAsked(() => cancelled.push(1));
    h.wait(SILENCE_MS / 2);
    // A later picture does not give the service more time.
    const over = h.control.tileAsked(() => cancelled.push(2));
    h.wait(SILENCE_MS / 2 - 1);
    expect([h.control.mayFetch, cancelled]).toEqual([true, []]);
    h.wait(1);
    expect([h.control.inUse, h.control.mayFetch, cancelled, h.waits()]).toEqual([true, false, [1, 2], [FIRST_RETRY_MS]]);
    // The cancelled requests end afterwards, which changes nothing.
    over();
    expect(h.waits()).toEqual([FIRST_RETRY_MS]);
    // Tried again by the usual rules.
    h.wait(FIRST_RETRY_MS);
    await h.answer(true);
    expect([h.control.mayFetch, h.control.generation]).toEqual([true, 1]);
  });

  it('waits on while pictures trickle in, however old one of them is', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    let cancelled = 0;
    h.control.tileAsked(() => cancelled++);
    for (let i = 0; i < 20; i++) {
      const over = h.control.tileAsked(() => cancelled++);
      h.wait(SILENCE_MS - 1);
      over();
      // A picture, or an error page: both are answers.
      if (i % 2) h.control.tileLoaded();
      else h.control.tileFailed(new HttpStatusError(404, 'u'));
    }
    expect([h.control.mayFetch, cancelled]).toEqual([true, 0]);
    h.wait(SILENCE_MS);
    expect([h.control.mayFetch, cancelled]).toEqual([false, 1]);
  });

  it('counts silence only while a picture is waited for', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    // Cancelled by Cesium: no longer waited for, and no failure.
    h.control.tileAsked(() => undefined)();
    expect(h.waits()).toEqual([]);
    h.wait(10 * SILENCE_MS);
    h.control.tileAsked(() => undefined);
    h.wait(SILENCE_MS - 1);
    expect(h.control.mayFetch).toBe(true);
  });

  it('does not count the time the app is off the screen, and starts anew when it is back', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    let cancelled = 0;
    h.control.tileAsked(() => cancelled++);
    h.wait(SILENCE_MS - 1);
    h.control.screenChanged(false);
    // Asked for just before the page was put to sleep.
    h.control.tileAsked(() => cancelled++);
    h.wait(10 * SILENCE_MS);
    expect([h.control.mayFetch, cancelled, h.waits()]).toEqual([true, 0, []]);
    h.control.screenChanged(true);
    h.wait(SILENCE_MS - 1);
    expect(h.control.mayFetch).toBe(true);
    h.wait(1);
    expect([h.control.mayFetch, cancelled]).toEqual([false, 2]);
  });

  it('tries an absent service at once when the app is back on the screen', async () => {
    const h = harness();
    h.control.screenChanged(true);
    expect(h.probes).toHaveLength(0);
    h.control.setWanted(true);
    await h.answer(false);
    h.wait(QUICK_RETRY_MS);
    await h.answer(false);
    expect([h.probes.length, h.waits()]).toEqual([2, [FIRST_RETRY_MS]]);
    h.control.screenChanged(false);
    h.control.screenChanged(true);
    expect([h.probes.length, h.waits()]).toEqual([3, []]);
    // Not twice when it is asked already.
    h.control.screenChanged(true);
    expect(h.probes).toHaveLength(3);
    await h.answer(true);
    expect(h.control.mayFetch).toBe(true);
  });

  it('cancels what is open when it stops for another reason', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    let cancelled = 0;
    h.control.tileAsked(() => cancelled++);
    h.control.setWanted(false);
    expect([cancelled, h.waits()]).toEqual([1, []]);
  });

  it('does not take a missing tile for a lost connection', async () => {
    const h = harness();
    h.control.setWanted(true);
    await h.answer(true);
    for (let i = 0; i < 50; i++) h.control.tileFailed(new HttpStatusError(404, 'u'));
    expect(h.control.mayFetch).toBe(true);
  });
});

describe('the colour of the sea in the streamed pictures', () => {
  type Colour = readonly [number, number, number];
  const SIDE = 64;
  /** A tile painted by `paint`, after the edit; returns its colour at a place. */
  const edited = (paint: (x: number, y: number) => Colour): ((x: number, y: number) => number[]) => {
    const data = new Uint8ClampedArray(SIDE * SIDE * 4);
    for (let i = 0; i < SIDE * SIDE; i++) data.set([...paint(i % SIDE, Math.floor(i / SIDE)), 255], i * 4);
    evenSea(data, SIDE, SIDE);
    return (x, y) => [...data.subarray((y * SIDE + x) * 4, (y * SIDE + x) * 4 + 4)];
  };
  const off = (colour: readonly number[]): number =>
    Math.hypot(...STREAMED_SEA.map((c, i) => c - colour[i]!));

  // Colours read from the service's tiles, 23 December 2026.
  it('is the same near the coast as far out', () => {
    for (const water of [STREAMED_SEA, [12, 25, 43], [18, 30, 50], [30, 43, 64]] as const) {
      const colour = edited(() => water)(20, 20);
      expect(off(colour)).toBeLessThan(3);
      expect(colour[3]).toBe(255);
    }
  });

  it('does not show the colour blocks of the picture in a harbour', () => {
    // Greenish water whose blue lead jumps from block to block, on the edge of what counts as blue.
    const at = edited((x, y) => ((x >> 4) + (y >> 4)) % 2 ? [10, 30, 38] : [10, 28, 44]);
    expect(Math.abs(off(at(24, 24)) - off(at(40, 24)))).toBeLessThan(3);
  });

  it('leaves land, shadow, shallows, cloud and desert alone', () => {
    for (const ground of [[15, 29, 32], [18, 28, 18], [120, 95, 70], [20, 95, 98], [250, 252, 255], [250, 240, 170], [90, 95, 120]] as const) {
      expect(edited(() => ground)(20, 20)).toEqual([...ground, 255]);
    }
    // A dark, slightly blue roof or shadow in the middle of land is no water.
    const at = edited((x, y) => (Math.hypot(x - 32, y - 32) < 4 ? [20, 25, 31] : [120, 95, 70]));
    expect(at(32, 32)).toEqual([20, 25, 31, 255]);
  });
});
