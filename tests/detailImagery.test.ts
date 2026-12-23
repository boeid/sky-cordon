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
  FAILURE_LIMIT,
  FIRST_RETRY_MS,
  LONGEST_RETRY_MS,
} from '../src/terrain/detailImagery';
import { HttpStatusError } from '../src/terrain/terrarium';

/** A switch with a hand-wound clock, network and server. */
function harness() {
  const probes: ((ok: boolean) => void)[] = [];
  let timers: { run: () => void; ms: number }[] = [];
  let changes = 0;
  const net = { online: true };
  const control = new DetailSwitch({
    probe: () => new Promise((resolve) => probes.push(resolve)),
    online: () => net.online,
    schedule: (run, ms) => {
      const timer = { run, ms };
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
    expect(hidesLayersBelow(1, true, false, false)).toBe(false);
    expect(hidesLayersBelow(1, true, true, false)).toBe(true);
    expect(hidesLayersBelow(1, true, false, true)).toBe(true);
    // Back at once when it fades, or when the network goes.
    expect(hidesLayersBelow(0.99, true, true, true)).toBe(false);
    expect(hidesLayersBelow(1, false, true, true)).toBe(false);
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
    expect(waits.slice(0, 3)).toEqual([FIRST_RETRY_MS, FIRST_RETRY_MS * 2, FIRST_RETRY_MS * 4]);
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
