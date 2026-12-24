/**
 * Repairs what is wrong with the streamed imagery in whole regions. Pure: no DOM, no Cesium.
 *
 * - Over-exposed deserts: red and green of bright sand stand at the maximum, which looks
 *   glaring yellow, while blue still holds all the detail. A pixel is taken as a mix of grey
 *   and the region's sand, red and green are worked out from blue where they are lost, and the
 *   result is shown as the bundled map would show it.
 * - Haze over the sea along dusty coasts, grey and with a hard edge some 40 km out: it fades
 *   into the colour the service paints the open sea in.
 *
 * A small map of the world (public/basemap/tone.png) says how much of either a region needs
 * and what its ground really looks like. Everywhere else the pictures stay as they are.
 */
import { STREAMED_SEA } from './imageryPixels';
import type { RgbaPixels } from './terrarium';

/**
 * Cells of `cellDeg` from `west` and `north`. The picture holds two maps, one above the other:
 * the colour over-exposed ground has in the bundled map; and below it how much blue that ground
 * has in the service's pictures (red channel), how over-exposed the region is (green), and how
 * hazy its open sea is (blue). tools/basemap/build_tone.py makes it with the same numbers.
 */
export const TONE_MAP = { columns: 2048, rows: 768, west: -180, north: 75.05859375, cellDeg: 0.17578125 } as const;

/** A tile in the service's scheme: 2 x 1 tiles at level 0, rows from the north. */
export interface TileIndex {
  readonly x: number;
  readonly y: number;
  readonly level: number;
}

/** What the globe does to the streamed layer when it draws it: saturation first, then gamma. */
export interface LayerLook {
  readonly gamma: number;
  readonly saturation: number;
}

/** The bundled map holds light to this power. */
const GAMMA = 2.2;
/** Sand is drawn this much lighter and more colourful than there, and with more contrast (all compared in pictures). */
const BRIGHTER = 1.22;
const LIFT = 1.03;
const SATURATION = 1.45;
const CONTRAST = 0.42;
/** Plants among the sand keep more of their green; ground paler than the region's sand is drawn paler. */
const GREENER = 1.2;
const PALER = 0.5;

const LUMA_RED = 0.2125;
const LUMA_GREEN = 0.7154;
const LUMA_BLUE = 0.0721;

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

const table = (size: number, value: (index: number) => number): Float32Array =>
  Float32Array.from({ length: size }, (_, index) => value(index));

/** How close to the maximum a channel is: from here on it no longer tells how bright the ground really is. */
const LOST = table(256, (v) => smoothstep(0.88, 0.98, v / 255));
/** Dark ground and water have nothing to repair. */
const BRIGHT = table(256, (v) => smoothstep(0.16, 0.42, v / 255));

/** Powers of numbers from 0 to 4, to look up: `values[x * FINE]`. */
const FINE = 1024;
const LAST = 4 * FINE;
const powers = (exponent: number): Float32Array => table(LAST + 1, (index) => (index / FINE) ** exponent);
const TO_SCREEN = powers(1 / (GAMMA * BRIGHTER));
const MORE_CONTRAST = powers(CONTRAST);

/*
 * What is no haze, told by how two channels differ (measured on hazy coasts, islands and lava).
 * In haze green leads red, by 5 or more even where it is brown with dust. Rock, lava, sand and
 * roofs are redder than that, clear shallows and reefs far greener.
 */
const GROUND = table(511, (index) => smoothstep(-6, -2, index - 255));
const SHALLOW = table(511, (index) => smoothstep(26, 48, index - 255));
/** By how far green leads blue: in forest clearly, in haze by 9 at most. */
const FOREST = table(511, (index) => smoothstep(9, 18, index - 255));
const TOO_BRIGHT = table(256, (v) => smoothstep(110, 150, v));

/** What is needed at a pixel, in this order. */
const NUMBERS = 7;
const enum At {
  /** How much to repair, 0..1. */
  Sand,
  Haze,
  /** Red and green of the region's sand for each part of blue. */
  Red,
  Green,
  /** From the service's scale to the bundled map's. */
  Exposure,
  /** Brightness of the region's sand on the screen, and its blue in the service's pictures. */
  Shown,
  Blue,
}

export class RegionTone {
  private readonly unGamma: Float32Array;
  private readonly unSaturate: number;

  constructor(
    private readonly map: RgbaPixels,
    look: Readonly<LayerLook>,
  ) {
    const { columns, rows } = TONE_MAP;
    if (map.width !== columns || map.height !== 2 * rows) {
      throw new Error(`tone map is ${map.width} x ${map.height}, expected ${columns} x ${2 * rows}`);
    }
    // The result is stored so that it comes out right after the layer's own look has been applied to it.
    this.unGamma = powers(look.gamma);
    this.unSaturate = 1 / look.saturation;
  }

  /** Writes the numbers for one place, interpolated between the cells around it. Zero: nothing to do. */
  private at(lon: number, lat: number, out: Float32Array, offset: number): void {
    const { columns, rows, west, north, cellDeg } = TONE_MAP;
    const { data } = this.map;
    const u = (lon - west) / cellDeg - 0.5;
    const v = Math.min(Math.max((north - lat) / cellDeg - 0.5, 0), rows - 1);
    const left = Math.floor(u);
    const top = Math.min(Math.floor(v), rows - 2);
    let [red, green, blue, ground, sand, haze] = [0, 0, 0, 0, 0, 0];
    for (const [column, across] of [[left, 1 - (u - left)], [left + 1, u - left]] as const) {
      for (const [row, down] of [[top, 1 - (v - top)], [top + 1, v - top]] as const) {
        const share = across * down;
        const p = (row * columns + (((column % columns) + columns) % columns)) * 4;
        const q = p + rows * columns * 4;
        red += data[p]! * share;
        green += data[p + 1]! * share;
        blue += data[p + 2]! * share;
        ground += data[q]! * share;
        sand += data[q + 1]! * share;
        haze += data[q + 2]! * share;
      }
    }
    if (lat > north || lat < north - rows * cellDeg) return;
    out[offset + At.Haze] = haze / 255;
    if (!(sand > 0) || !(blue > 0) || !(ground > 0)) return;
    out[offset + At.Sand] = sand / 255;
    const light = (channel: number): number => (channel / 255) ** GAMMA;
    const sandBlue = light(blue);
    out[offset + At.Red] = light(red) / sandBlue;
    // A little above 1, because it is divided by.
    out[offset + At.Green] = Math.max(light(green) / sandBlue, 1.02);
    out[offset + At.Exposure] = sandBlue / (ground / 255);
    const shown = (channel: number): number => light(channel) ** (1 / (GAMMA * BRIGHTER));
    out[offset + At.Shown] = LUMA_RED * shown(red) + LUMA_GREEN * shown(green) + LUMA_BLUE * shown(blue);
    out[offset + At.Blue] = ground / 255;
  }

  /**
   * Repairs the RGBA pixels of one streamed tile in place. Neighbouring tiles agree along
   * their common edge.
   */
  repair(data: Uint8ClampedArray, width: number, height: number, tile: TileIndex): void {
    const size = 180 / 2 ** tile.level;
    // The map changes little within these squares; tiles of a wide view take in more of it.
    const step = tile.level < 5 ? 4 : tile.level < 7 ? 8 : 16;
    const across = Math.ceil(width / step);
    const down = Math.ceil(height / step);
    /** The numbers at the corners of the squares. */
    const nodes = new Float32Array((across + 1) * (down + 1) * NUMBERS);
    let sand = false;
    let haze = false;
    for (let j = 0, offset = 0; j <= down; j++) {
      const lat = 90 - (tile.y + (j * step) / height) * size;
      for (let i = 0; i <= across; i++, offset += NUMBERS) {
        this.at(-180 + (tile.x + (i * step) / width) * size, lat, nodes, offset);
        if (nodes[offset + At.Sand]! > 0) sand = true;
        if (nodes[offset + At.Haze]! > 0) haze = true;
      }
    }
    if (haze) clearHaze(data, width, height, step, nodes);
    if (sand) this.repairSand(data, width, height, step, nodes);
  }

  private repairSand(data: Uint8ClampedArray, width: number, height: number, step: number, nodes: Float32Array): void {
    const across = Math.ceil(width / step);
    fillEmpty(nodes);
    const { unGamma, unSaturate } = this;
    // One long loop without calls or objects: it runs for every pixel of every picture of a desert.
    for (let y = 0; y < height; y++) {
      const j = (y / step) | 0;
      const fy = (y + 0.5) / step - j;
      for (let i = 0; i < across; i++) {
        const above = (j * (across + 1) + i) * NUMBERS;
        const below = above + (across + 1) * NUMBERS;
        const left = (k: At): number => nodes[above + k]! * (1 - fy) + nodes[below + k]! * fy;
        const right = (k: At): number => nodes[above + NUMBERS + k]! * (1 - fy) + nodes[below + NUMBERS + k]! * fy;
        let much = left(At.Sand);
        const muchMore = (right(At.Sand) - much) / step;
        if (much <= 0 && muchMore <= 0) continue;
        let sandRed = left(At.Red);
        const sandRedMore = (right(At.Red) - sandRed) / step;
        let sandGreen = left(At.Green);
        const sandGreenMore = (right(At.Green) - sandGreen) / step;
        let exposure = left(At.Exposure);
        const exposureMore = (right(At.Exposure) - exposure) / step;
        // These two change so little within a square that its middle will do.
        const perSand = 2 / (left(At.Shown) + right(At.Shown));
        const pale = Math.min((left(At.Blue) + right(At.Blue)) / 2 + 0.03, 0.95);
        const perPale = 1 / (1 - pale);
        const end = (y * width + Math.min((i + 1) * step, width)) * 4;
        for (let p = (y * width + i * step) * 4; p < end; p += 4) {
          const r = data[p]!;
          const weight = much * BRIGHT[r]!;
          if (weight > 0) {
            const g = data[p + 1]!;
            const b = data[p + 2]!;
            const blue = (b > 5 ? b : 5) / 255;
            let red = r / 255;
            let green = g / 255;
            const plant = green - (red > blue ? red : blue);
            const lostRed = LOST[r]!;
            const lostGreen = LOST[g]!;
            if (lostRed > 0 || lostGreen > 0) {
              // Green against blue tells how sandy the ground is, as long as green is not lost itself.
              let sandy = 1;
              if (lostGreen < 1) {
                let seen = (green / blue - 1) / (sandGreen - 1);
                seen = seen < 0 ? 0 : seen > 1.3 ? 1.3 : seen;
                sandy = seen + (1 - seen) * lostGreen;
              }
              const moreRed = (blue * (1 + (sandRed - 1) * sandy) - red) * lostRed;
              const moreGreen = (blue * (1 + (sandGreen - 1) * sandy) - green) * lostGreen;
              if (moreRed > 0) red += moreRed;
              if (moreGreen > 0) green += moreGreen;
            }
            // As the bundled map would show it.
            const scale = exposure * FINE;
            red = TO_SCREEN[red * scale < LAST ? (red * scale + 0.5) | 0 : LAST]!;
            green = TO_SCREEN[green * scale < LAST ? (green * scale + 0.5) | 0 : LAST]!;
            let shown = TO_SCREEN[blue * scale < LAST ? (blue * scale + 0.5) | 0 : LAST]!;
            let luma = LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * shown;
            const ratio = luma * perSand * FINE;
            const gain = LIFT * MORE_CONTRAST[ratio < LAST ? (ratio + 0.5) | 0 : LAST]!;
            luma *= gain;
            let colour = SATURATION;
            if (lostGreen > 0 && blue > pale) {
              const t = (blue - pale) * perPale;
              colour *= 1 - PALER * lostGreen * t * t * (3 - 2 * t);
            }
            if (plant > 0) colour *= plant < 0.07 ? 1 + ((GREENER - 1) * plant) / 0.07 : GREENER;
            red = luma + (red * gain - luma) * colour;
            green = luma + (green * gain - luma) * colour;
            shown = luma + (shown * gain - luma) * colour;
            const top = red > green ? (red > shown ? red : shown) : green > shown ? green : shown;
            if (top > 1) {
              // Too bright turns pale, not into another hue: the more so the brighter, up to a quarter white.
              const white = top < 1.125 ? (top - 1) * 2 : 0.25;
              const rest = (1 - white) / top;
              red = white + rest * red;
              green = white + rest * green;
              shown = white + rest * shown;
            }
            red = red > 0 ? unGamma[(red * FINE + 0.5) | 0]! : 0;
            green = green > 0 ? unGamma[(green * FINE + 0.5) | 0]! : 0;
            shown = shown > 0 ? unGamma[(shown * FINE + 0.5) | 0]! : 0;
            luma = LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * shown;
            data[p] = r + ((luma + (red - luma) * unSaturate) * 255 - r) * weight;
            data[p + 1] = g + ((luma + (green - luma) * unSaturate) * 255 - g) * weight;
            data[p + 2] = b + ((luma + (shown - luma) * unSaturate) * 255 - b) * weight;
          }
          much += muchMore;
          sandRed += sandRedMore;
          sandGreen += sandGreenMore;
          exposure += exposureMore;
        }
      }
    }
  }
}

/** Hazy water fades into the open sea's colour. */
function clearHaze(data: Uint8ClampedArray, width: number, height: number, step: number, nodes: Float32Array): void {
  const across = Math.ceil(width / step);
  const [seaR, seaG, seaB] = STREAMED_SEA;
  for (let y = 0; y < height; y++) {
    const j = (y / step) | 0;
    const fy = (y + 0.5) / step - j;
    for (let i = 0; i < across; i++) {
      const above = (j * (across + 1) + i) * NUMBERS + At.Haze;
      const below = above + (across + 1) * NUMBERS;
      let much = nodes[above]! * (1 - fy) + nodes[below]! * fy;
      const more = (nodes[above + NUMBERS]! * (1 - fy) + nodes[below + NUMBERS]! * fy - much) / step;
      if (much <= 0 && more <= 0) continue;
      const end = (y * width + Math.min((i + 1) * step, width)) * 4;
      for (let p = (y * width + i * step) * 4; p < end; p += 4, much += more) {
        const r = data[p]!;
        const g = data[p + 1]!;
        const b = data[p + 2]!;
        let keep = GROUND[255 + r - g]!;
        if (keep === 1) continue;
        const forest = FOREST[255 + g - b]!;
        if (forest > keep) keep = forest;
        const shallow = SHALLOW[255 + g - r]!;
        if (shallow > keep) keep = shallow;
        const bright = TOO_BRIGHT[(0.2126 * r + 0.7152 * g + 0.0722 * b) | 0]!;
        if (bright > keep) keep = bright;
        const weight = much * (1 - keep);
        data[p] = r + (seaR - r) * weight;
        data[p + 1] = g + (seaG - g) * weight;
        data[p + 2] = b + (seaB - b) * weight;
      }
    }
  }
}

/** Corners without over-exposed ground have no sand of their own: they take the others', so that the repair fades out evenly. */
function fillEmpty(nodes: Float32Array): void {
  const sum = new Float64Array(NUMBERS);
  let count = 0;
  for (let n = 0; n < nodes.length; n += NUMBERS) {
    if (!(nodes[n + At.Sand]! > 0)) continue;
    count++;
    for (let k = At.Red as number; k < NUMBERS; k++) sum[k] = sum[k]! + nodes[n + k]!;
  }
  for (let n = 0; n < nodes.length; n += NUMBERS) {
    if (nodes[n + At.Sand]! > 0) continue;
    for (let k = At.Red as number; k < NUMBERS; k++) nodes[n + k] = sum[k]! / count;
  }
}
