/**
 * Pixel work for the imagery layers: the theater edge feather and sea colour
 * match, and the polar caps. Pure: no DOM, no Cesium.
 */

import { tileXToLon, tileYToLat, type Bounds } from './mercator';
import { formatTileUrl } from './terrarium';

export type Rgb = readonly [number, number, number];

/**
 * URL of a theater imagery tile. `x`, `y` and `level` are Cesium's indices in
 * the Web Mercator tiling scheme, which are the XYZ indices of the files
 * whatever the tile size is: a 512 px tile covers the same ground as a 256 px
 * tile of the same zoom, just with twice the pixels. So 512 px tiles of zoom z
 * are as sharp as 256 px tiles of zoom z + 1, and Cesium (told the tile size)
 * asks for one level less.
 */
export function theaterImageUrl(template: string, x: number, y: number, level: number): string {
  return formatTileUrl(template, level, x, y);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

const METRES_PER_DEGREE = 111_320;

/** Width of the fade at a theater's edge, metres: a slice of its short side, within limits. */
export function featherWidth(bounds: Readonly<Bounds>): number {
  const midLat = (bounds.south + bounds.north) / 2;
  const width = (bounds.east - bounds.west) * METRES_PER_DEGREE * Math.cos((midLat * Math.PI) / 180);
  const height = (bounds.north - bounds.south) * METRES_PER_DEGREE;
  return Math.min(Math.max(0.05 * Math.min(Math.abs(width), height), 300), 4000);
}

/** Dark, blue-dominant pixels: open water in either image source. */
export function looksLikeSea([r, g, b]: Rgb): boolean {
  return b > r + 14 && b >= g && 0.2126 * r + 0.7152 * g + 0.0722 * b < 105;
}

export interface SeaTint {
  /** The theater's deep sea colour. */
  from: Rgb;
  /** The base map's sea colour at the same places. */
  to: Rgb;
}

/**
 * Compares the two images at the same places and returns how to move the
 * theater's sea colour onto the base map's, or undefined when there is too
 * little sea to judge.
 */
export function seaTintFrom(theater: readonly Rgb[], base: readonly Rgb[]): SeaTint | undefined {
  const from: Rgb[] = [];
  const to: Rgb[] = [];
  theater.forEach((pixel, i) => {
    const other = base[i];
    if (other && looksLikeSea(pixel) && looksLikeSea(other)) {
      from.push(pixel);
      to.push(other);
    }
  });
  if (from.length < 8) {
    return undefined;
  }
  const median = (pixels: readonly Rgb[], channel: 0 | 1 | 2): number =>
    pixels.map((pixel) => pixel[channel]).sort((a, b) => a - b)[Math.floor(pixels.length / 2)]!;
  return {
    from: [median(from, 0), median(from, 1), median(from, 2)],
    to: [median(to, 0), median(to, 1), median(to, 2)],
  };
}

export interface TheaterPixelOptions {
  bounds: Readonly<Bounds>;
  featherMetres: number;
  seaTint?: SeaTint | undefined;
}

/**
 * Edits the RGBA pixels of one theater tile in place: moves sea colours towards
 * the base map and fades the tile out towards the theater's edges.
 */
export function blendTheaterTile(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tile: Readonly<{ x: number; y: number; level: number }>,
  options: Readonly<TheaterPixelOptions>,
): void {
  const { bounds, featherMetres, seaTint } = options;
  const eastDistance = new Float64Array(width); // degrees of longitude to the nearer side edge
  for (let i = 0; i < width; i++) {
    const lon = tileXToLon(tile.x + (i + 0.5) / width, tile.level);
    eastDistance[i] = Math.min(lon - bounds.west, bounds.east - lon);
  }
  for (let j = 0; j < height; j++) {
    const lat = tileYToLat(tile.y + (j + 0.5) / height, tile.level);
    const northMetres = Math.min(lat - bounds.south, bounds.north - lat) * METRES_PER_DEGREE;
    const metresPerDegreeEast = METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
    for (let i = 0, p = j * width * 4; i < width; i++, p += 4) {
      if (seaTint) {
        const dr = data[p]! - seaTint.from[0];
        const dg = data[p + 1]! - seaTint.from[1];
        const db = data[p + 2]! - seaTint.from[2];
        const weight = 1 - smoothstep(12, 40, Math.sqrt(dr * dr + dg * dg + db * db));
        if (weight > 0) {
          data[p] = data[p]! + (seaTint.to[0] - seaTint.from[0]) * weight;
          data[p + 1] = data[p + 1]! + (seaTint.to[1] - seaTint.from[1]) * weight;
          data[p + 2] = data[p + 2]! + (seaTint.to[2] - seaTint.from[2]) * weight;
        }
      }
      const distance = Math.min(northMetres, eastDistance[i]! * metresPerDegreeEast);
      if (distance < featherMetres) {
        data[p + 3] = data[p + 3]! * smoothstep(0, featherMetres, distance);
      }
    }
  }
}

/** The one colour the streamed imagery paints the open sea in (read from its tiles). */
export const STREAMED_SEA: Rgb = [24, 44, 78];

/** Side of the squares, in pixels, in which `evenSea` asks whether a place is open water. */
const SEA_CELL = 16;

/** `smoothstep` for the whole numbers 0 to 255: `evenSea` needs several for every pixel. */
const stepTable = (edge0: number, edge1: number): Float32Array =>
  Float32Array.from({ length: 256 }, (_, value) => smoothstep(edge0, edge1, value));
/** By how far blue leads the other two. */
const SEA_HARDLY_BLUE = stepTable(1, 6);
const SEA_FAIRLY_BLUE = stepTable(5, 13);
const SEA_CLEARLY_BLUE = stepTable(8, 18);
/** By brightness: deep water is dark. */
const SEA_DARK = stepTable(45, 70).map((bright) => 1 - bright);

/**
 * Edits the RGBA pixels of one streamed tile in place, so that deep water is one colour. The
 * service has real, darker water near the coast and a flat colour beyond: seen from above,
 * every coast would have a ragged dark collar.
 *
 * Deep water is dark and more blue than red or green. On the service's tiles that lead is
 * mostly 14 or more; in dark forest and mountain shadow it is under 6. In between, where the
 * JPEG's colour blocks would show as squares, the surroundings decide. Turquoise shallows,
 * hazy water and narrow dark rivers stay as they are.
 */
export function evenSea(data: Uint8ClampedArray, width: number, height: number): void {
  const count = width * height;
  /** How far blue leads, 0..255, and how dark the pixel is, 0..1. Lead 0: no water at all. */
  const lead = new Uint8Array(count);
  const dark = new Float32Array(count);
  const columns = Math.ceil(width / SEA_CELL);
  const rows = Math.ceil(height / SEA_CELL);
  const cells = new Float32Array(columns * rows);
  let any = false;
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(y / SEA_CELL) * columns;
    for (let x = 0; x < width; x++, i++) {
      const r = data[i * 4]!;
      const g = data[i * 4 + 1]!;
      const b = data[i * 4 + 2]!;
      const blue = b - (r > g ? r : g);
      if (blue <= 1) continue;
      const darkness = SEA_DARK[(0.2126 * r + 0.7152 * g + 0.0722 * b + 0.5) | 0]!;
      if (darkness === 0) continue;
      any = true;
      lead[i] = blue;
      dark[i] = darkness;
      const cell = row + ((x / SEA_CELL) | 0);
      cells[cell] = cells[cell]! + SEA_FAIRLY_BLUE[blue]! * darkness;
    }
  }
  if (!any) return;
  const open = blurCells(cells, columns, rows);
  const [seaR, seaG, seaB] = STREAMED_SEA;
  for (let y = 0, i = 0; y < height; y++) {
    const v = Math.min(Math.max((y + 0.5) / SEA_CELL - 0.5, 0), rows - 1);
    const row = Math.floor(v) * columns;
    const below = Math.min(Math.floor(v) + 1, rows - 1) * columns;
    const fy = v - Math.floor(v);
    for (let x = 0; x < width; x++, i++) {
      const blue = lead[i]!;
      if (blue === 0) continue;
      let weight = SEA_CLEARLY_BLUE[blue]!;
      if (weight < 1) {
        const u = Math.min(Math.max((x + 0.5) / SEA_CELL - 0.5, 0), columns - 1);
        const left = u | 0;
        const right = Math.min(left + 1, columns - 1);
        const fx = u - left;
        const around =
          (open[row + left]! * (1 - fx) + open[row + right]! * fx) * (1 - fy) +
          (open[below + left]! * (1 - fx) + open[below + right]! * fx) * fy;
        if (around > 0.2) weight = Math.max(weight, smoothstep(0.2, 0.5, around) * SEA_HARDLY_BLUE[blue]!);
        if (weight === 0) continue;
      }
      weight *= dark[i]!;
      const p = i * 4;
      data[p] = data[p]! + (seaR - data[p]!) * weight;
      data[p + 1] = data[p + 1]! + (seaG - data[p + 1]!) * weight;
      data[p + 2] = data[p + 2]! + (seaB - data[p + 2]!) * weight;
    }
  }
}

/** The mean of each square, mixed with its neighbours'. */
function blurCells(sums: Float32Array, columns: number, rows: number): Float32Array {
  const out = new Float32Array(sums.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = Math.min(Math.max(y + dy, 0), rows - 1) * columns;
        for (let dx = -1; dx <= 1; dx++) {
          sum += sums[row + Math.min(Math.max(x + dx, 0), columns - 1)]! * (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
        }
      }
      out[y * columns + x] = sum / 16 / (SEA_CELL * SEA_CELL);
    }
  }
  return out;
}

/** How far below the Mercator limit a polar cap starts to fade in, degrees. */
export const POLAR_FADE_DEGREES = 2.5;

/** Opacity of a polar cap at a latitude: 0 away from the pole, 1 from just below the Mercator limit on. */
export function polarCapAlpha(absLat: number, limit: number): number {
  return smoothstep(limit - POLAR_FADE_DEGREES, limit - 0.15, absLat);
}

/**
 * RGBA pixels of a polar cap covering latitudes (limit - fade) to 90 in equal
 * steps, one solid colour with the alpha ramp. Row 0 is the northern edge.
 */
export function polarCapPixels(rgb: Rgb, limit: number, north: boolean, width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const low = limit - POLAR_FADE_DEGREES;
  for (let j = 0; j < height; j++) {
    const fromTop = (j + 0.5) / height;
    const absLat = north ? 90 - fromTop * (90 - low) : low + fromTop * (90 - low);
    const alpha = Math.round(255 * polarCapAlpha(absLat, limit));
    for (let i = 0; i < width; i++) {
      data.set([rgb[0], rgb[1], rgb[2], alpha], (j * width + i) * 4);
    }
  }
  return data;
}
