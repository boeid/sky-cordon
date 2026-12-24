import { describe, expect, it } from 'vitest';

import { STREAMED_SEA } from '../src/terrain/imageryPixels';
import { RegionTone, TONE_MAP, type LayerLook, type TileIndex } from '../src/terrain/regionTone';
import { readPng } from './helpers/png';

type Rgb = readonly [number, number, number];

const LOOK: LayerLook = { gamma: 1.3, saturation: 1.2 };
/** What the globe makes of a pixel of the layer. */
function shown([r, g, b]: Rgb, look = LOOK): Rgb {
  const luma = 0.2125 * r + 0.7154 * g + 0.0721 * b;
  const one = (c: number): number => Math.min(Math.max((luma + (c - luma) * look.saturation) / 255, 0), 1) ** (1 / look.gamma) * 255;
  return [one(r), one(g), one(b)];
}

interface Region {
  sand?: number;
  haze?: number;
}
const SAND: Rgb = [206, 178, 138];
const SAND_BLUE = 190;

/** A map of the world that says the same everywhere, or by place. Like the real one it has no colours far from any sand. */
function toneMap(region: Region | ((lon: number, lat: number) => Region), look = LOOK): RegionTone {
  const { columns, rows, west, north, cellDeg } = TONE_MAP;
  const at = (column: number, row: number): Region =>
    typeof region === 'function' ? region(west + (column + 0.5) * cellDeg, north - (row + 0.5) * cellDeg) : region;
  const data = new Uint8ClampedArray(columns * rows * 2 * 4);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const { sand = 0, haze = 0 } = at(column, row);
      const near = [-4, 0, 4].some((side) => (at(column + side, row).sand ?? 0) > 0);
      const p = (row * columns + column) * 4;
      data.set(near ? [...SAND, 255] : [0, 0, 0, 255], p);
      data.set([near ? SAND_BLUE : 0, sand * 255, haze * 255, 255], p + rows * columns * 4);
    }
  }
  return new RegionTone({ width: columns, height: 2 * rows, data }, look);
}

/** The tile at a place. */
function tileAt(lon: number, lat: number, level = 10): TileIndex {
  const size = 180 / 2 ** level;
  return { x: Math.floor((lon + 180) / size), y: Math.floor((90 - lat) / size), level };
}
/** Over Arabia, 20 km wide. */
const TILE = tileAt(50.7, 25.2);
const SIZE = 64;

function tileOf(colour: Rgb): Uint8ClampedArray {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let p = 0; p < data.length; p += 4) data.set([...colour, 255], p);
  return data;
}

const pixel = (data: Uint8ClampedArray, x: number, y: number): Rgb => {
  const p = (y * SIZE + x) * 4;
  return [data[p]!, data[p + 1]!, data[p + 2]!];
};

/** The middle pixel of a tile of one colour after the repair. */
function repaired(tone: RegionTone, colour: Rgb, tile = TILE): Rgb {
  const data = tileOf(colour);
  tone.repair(data, SIZE, SIZE, tile);
  expect(data[3]).toBe(255);
  return pixel(data, SIZE / 2, SIZE / 2);
}

describe('RegionTone in over-exposed deserts', () => {
  const desert = toneMap({ sand: 1 });

  it('shows burnt sand in the colour of the bundled map', () => {
    const [r, g, b] = shown(repaired(desert, [255, 255, SAND_BLUE]));
    // The same hue as SAND, a little lighter and more colourful.
    expect(r - g).toBeGreaterThan(15);
    expect(g - b).toBeGreaterThan(30);
    expect(r).toBeGreaterThan(SAND[0]);
    expect(r).toBeLessThan(245);
    expect(g).toBeLessThan(215);
  });

  it('comes out the same whatever the globe does to the layer', () => {
    const plain: LayerLook = { gamma: 1, saturation: 1 };
    const other = toneMap({ sand: 1 }, plain);
    // Nothing dark: water and shadows are not repaired, so they do follow the layer's look.
    for (const colour of [[255, 255, 170], [255, 230, 190], [150, 150, 150], [120, 160, 100]] as const) {
      const [a, b] = [shown(repaired(desert, colour)), shown(repaired(other, colour), plain)];
      for (const channel of [0, 1, 2] as const) expect(Math.abs(a[channel] - b[channel]), `${colour}`).toBeLessThan(3);
    }
  });

  it('keeps the detail that only blue still holds', () => {
    const darker = shown(repaired(desert, [255, 255, 170]));
    const lighter = shown(repaired(desert, [255, 255, 210]));
    for (const channel of [0, 1, 2] as const) expect(lighter[channel] - darker[channel]).toBeGreaterThan(8);
  });

  it('leaves water and shadows as they are', () => {
    for (const colour of [[24, 44, 78], [30, 30, 28], [40, 95, 100]] as const) expect(repaired(desert, colour)).toEqual([...colour]);
  });

  it('keeps grey roads grey and parks green', () => {
    const [r, g, b] = shown(repaired(desert, [150, 150, 150]));
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(6);
    const park = shown(repaired(desert, [70, 110, 60]));
    expect(park[1]).toBeGreaterThan(park[0] + 10);
    expect(park[1]).toBeGreaterThan(park[2] + 10);
  });

  it('shows white roofs and salt paler than the sand', () => {
    const chroma = ([r, g, b]: Rgb): number => Math.max(r, g, b) - Math.min(r, g, b);
    expect(chroma(shown(repaired(desert, [255, 255, 255])))).toBeLessThan(chroma(shown(repaired(desert, [255, 255, 195]))));
  });
});

describe('RegionTone over hazy sea', () => {
  const hazy = toneMap({ haze: 1 });

  it('turns haze into the colour of the open sea', () => {
    // The last one is brown with dust.
    for (const colour of [[62, 74, 80], [84, 92, 96], [98, 108, 102]] as const) expect(repaired(hazy, colour)).toEqual([...STREAMED_SEA]);
  });

  it('leaves islands, roofs and clear shallows as they are', () => {
    // Sand, rock, bluish lava, plants, forest that is bluer than red, a white roof, shallows, a reef.
    const kept = [[190, 170, 130], [80, 80, 74], [37, 37, 45], [35, 60, 32], [37, 70, 51], [235, 238, 240], [30, 95, 100], [26, 78, 92]] as const;
    for (const colour of kept) expect(repaired(hazy, colour)).toEqual([...colour]);
  });
});

describe('RegionTone between regions', () => {
  it('changes nothing where the map asks for nothing', () => {
    expect(repaired(toneMap({}), [255, 255, 190])).toEqual([255, 255, 190]);
  });

  it('changes nothing beyond the map', () => {
    const everywhere = toneMap({ sand: 1, haze: 1 });
    expect(repaired(everywhere, [255, 255, 190], tileAt(50, 83))).toEqual([255, 255, 190]);
    expect(repaired(everywhere, [70, 80, 85], tileAt(50, -68))).toEqual([70, 80, 85]);
  });

  it('reads the map the right way up and round', () => {
    const quarter = toneMap((lon, lat) => ({ haze: lon > 40 && lat > 20 ? 1 : 0 }));
    const cleared = (lon: number, lat: number): boolean => repaired(quarter, [70, 80, 85], tileAt(lon, lat))[0] === STREAMED_SEA[0];
    expect([cleared(41, 21), cleared(39, 21), cleared(41, 19), cleared(-41, 21), cleared(41, -21)]).toEqual([true, false, false, false, false]);
    // One tile with the corner of that quarter in its middle: only its north-eastern part is cleared.
    const data = tileOf([70, 80, 85]);
    quarter.repair(data, SIZE, SIZE, tileAt(40, 20, 4));
    const corners = [[2, 2], [SIZE - 3, 2], [2, SIZE - 3], [SIZE - 3, SIZE - 3]] as const;
    expect(corners.map(([x, y]) => pixel(data, x, y)[0] === STREAMED_SEA[0])).toEqual([false, true, false, false]);
  });

  it('fades evenly, also from one tile to the next', () => {
    // The repair grows from nothing to full over two degrees, which is six tiles.
    const ramp = toneMap((lon) => ({ sand: Math.min(Math.max((lon - 50) / 2, 0), 1), haze: Math.min(Math.max((lon - 50) / 2, 0), 1) }));
    const level = 9;
    const size = 180 / 2 ** level;
    for (const colour of [[255, 255, 190], [70, 80, 85]] as const) {
      const row: Rgb[] = [];
      for (let x = Math.floor((49.8 + 180) / size); x * size - 180 < 52.3; x++) {
        const data = tileOf(colour);
        ramp.repair(data, SIZE, SIZE, { x, y: 184, level });
        for (let i = 0; i < SIZE; i++) row.push(pixel(data, i, 20));
      }
      const last = row.at(-1)!;
      expect(row[0]).toEqual([...colour]);
      expect(Math.abs(last[1] - colour[1])).toBeGreaterThan(20);
      for (let i = 1; i < row.length; i++) {
        for (const channel of [0, 1, 2] as const) {
          const [before, now, from, to] = [row[i - 1]![channel], row[i]![channel], colour[channel], last[channel]];
          expect(Math.abs(now - before), `step at ${i} of ${colour}`).toBeLessThanOrEqual(2);
          // No detour over another colour on the way.
          expect(now, `${channel} at ${i} of ${colour}`).toBeGreaterThanOrEqual(Math.min(from, to) - 2);
          expect(now, `${channel} at ${i} of ${colour}`).toBeLessThanOrEqual(Math.max(from, to) + 2);
        }
      }
    }
  });

  it('leaves no rim of another colour where a desert begins', () => {
    // Seen from far above, a desert may begin within one of the squares the repair works in.
    const edge = toneMap((lon) => ({ sand: lon > 50.3 ? 1 : 0 }));
    const data = tileOf([255, 255, 190]);
    edge.repair(data, SIZE, SIZE, { x: 163, y: 46, level: 7 }); // 49.2 E to 50.6 E
    const [from, to] = [pixel(data, 0, 20), pixel(data, SIZE - 1, 20)];
    expect(from).toEqual([255, 255, 190]);
    expect(to[1]).toBeLessThan(200);
    for (let x = 0; x < SIZE; x++) {
      const now = pixel(data, x, 20);
      // One colour turns into the other and into nothing else on the way.
      const share = (now[1] - from[1]) / (to[1] - from[1]);
      for (const channel of [0, 2] as const) {
        expect(Math.abs(from[channel] + (to[channel] - from[channel]) * share - now[channel]), `${channel} at ${x}: ${now}`).toBeLessThan(3);
      }
    }
  });

  it('knows no edge at the date line', () => {
    // Haze up to the line from the west: it fades out on the other side of it, not at it.
    const west = toneMap((lon) => ({ haze: lon > 179 ? 1 : 0 }));
    const [left, right] = [tileOf([70, 80, 85]), tileOf([70, 80, 85])];
    west.repair(left, SIZE, SIZE, { x: 1023, y: 200, level: 9 });
    west.repair(right, SIZE, SIZE, { x: 0, y: 200, level: 9 });
    const [before, after] = [pixel(left, SIZE - 1, 20)[0], pixel(right, 0, 20)[0]];
    expect(Math.abs(before - after)).toBeLessThanOrEqual(2);
    expect(after).toBeLessThan(60);
    expect(pixel(right, SIZE - 1, 20)[0]).toBe(70);
  });
});

describe('the tone map that ships with the game', () => {
  const map = readPng(new URL('../public/basemap/tone.png', import.meta.url));
  const shipped = new RegionTone(map, LOOK);
  const BURNT: Rgb = [255, 255, 190];
  const HAZE: Rgb = [70, 80, 85];

  it('gives the deserts their colour back', () => {
    const deserts = { Riyadh: [46.7, 24.5], Doha: [51.2, 25.2], Sahara: [5, 25], 'west of the Nile': [30.3, 29.2], Taklamakan: [83, 39] } as const;
    for (const [name, [lon, lat]] of Object.entries(deserts)) {
      const [r, g, b] = shown(repaired(shipped, BURNT, tileAt(lon, lat)));
      expect(r - g, name).toBeGreaterThan(8);
      expect(g - b, name).toBeGreaterThan(15);
      expect(g, name).toBeLessThan(230);
    }
  });

  it('draws no edges into even ground, however bright', () => {
    for (const [lon, lat] of [[-15.9, 18], [8.5, 30], [50, 21], [46.7, 24.5]] as const) {
      const data = tileOf(BURNT);
      shipped.repair(data, SIZE, SIZE, tileAt(lon, lat, 7));
      for (let y = 1; y < SIZE; y++) {
        for (let x = 1; x < SIZE; x++) {
          const [now, left, above] = [pixel(data, x, y), pixel(data, x - 1, y), pixel(data, x, y - 1)];
          const step = Math.max(...[0, 1, 2].map((c) => Math.max(Math.abs(now[c]! - left[c]!), Math.abs(now[c]! - above[c]!))));
          expect(step, `at ${x}, ${y} near ${lon}, ${lat}`).toBeLessThan(9);
        }
      }
    }
  });

  it('leaves clouds, snow, pale shores and everything green as it is', () => {
    const others = {
      'cloud over southern China': [107, 26.4],
      'cloud over Yunnan': [98.7, 27.33],
      'the Aral Sea': [59.3, 45],
      'the red centre of Australia': [138, -27],
      Paris: [2.3, 48.9],
      Amazon: [-62, -5],
      Greenland: [-40, 72],
    } as const;
    for (const [name, [lon, lat]] of Object.entries(others)) {
      const now = repaired(shipped, BURNT, tileAt(lon, lat));
      // The Aral Sea has a desert next to it: a trace of its repair is fine.
      for (const channel of [0, 1, 2] as const) expect(Math.abs(now[channel] - BURNT[channel]), name).toBeLessThan(15);
    }
  });

  it('clears the haze off dusty coasts, and nothing near land or in the open ocean', () => {
    const hazy = { 'east of Qatar': [52.3, 25.7], 'off Mauritania': [-17.6, 20.2], 'off Dubai': [54.6, 25.4] } as const;
    for (const [name, [lon, lat]] of Object.entries(hazy)) expect(repaired(shipped, HAZE, tileAt(lon, lat)), name).toEqual([...STREAMED_SEA]);
    const clear = { 'in Doha': [51.5, 25.3], 'in the Pacific': [-125, -25], 'in the Alps': [10, 46.5] } as const;
    for (const [name, [lon, lat]] of Object.entries(clear)) {
      const [r, , b] = repaired(shipped, HAZE, tileAt(lon, lat));
      expect(b - r, name).toBeLessThan(30);
    }
    // The bundled map does not know this island, so its place counts as hazy sea: the forest speaks for itself.
    expect(repaired(shipped, [37, 70, 51], tileAt(55.73, -4.33)), 'on Praslin').toEqual([37, 70, 51]);
  });

  it('is refused when it is not the size the code expects', () => {
    expect([map.width, map.height]).toEqual([TONE_MAP.columns, 2 * TONE_MAP.rows]);
    expect(() => new RegionTone({ width: 4, height: 4, data: new Uint8ClampedArray(64) }, LOOK)).toThrow(/tone map/);
  });
});
