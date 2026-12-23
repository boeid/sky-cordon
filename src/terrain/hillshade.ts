/** Relief shading from terrain heights, as a see-through layer of dark and light. Pure: no Cesium, no DOM. */

const EARTH_RADIUS_M = 6_371_000;
const RAD = Math.PI / 180;
/** The light comes from the north-west and half way up, as on printed maps. */
const LIGHT_AZIMUTH = 315 * RAD;
const LIGHT_ALTITUDE = 45 * RAD;
const FLAT = Math.sin(LIGHT_ALTITUDE);
const DARKEST = 0.62;
const LIGHTEST = 0.3;

export interface ShadeArea {
  /** Degrees. */
  north: number;
  south: number;
  west: number;
  east: number;
}

/** Slopes flatten out as the grid gets coarser; this makes up for part of it. */
export function reliefExaggeration(cellM: number): number {
  return Math.min(5, Math.max(1, (cellM / 60) ** 0.35));
}

/**
 * Shades a grid of `posts` x `posts` heights (row by row from the north-west)
 * into `posts - 1` squared RGBA pixels. Each pixel is worked out from the four
 * posts at its corners alone, so that neighbouring tiles meet without a seam.
 */
export function shadeRelief(heights: ArrayLike<number>, posts: number, area: Readonly<ShadeArea>): Uint8ClampedArray<ArrayBuffer> {
  const size = posts - 1;
  const out = new Uint8ClampedArray(size * size * 4);
  const cellNorth = ((area.north - area.south) / size) * RAD * EARTH_RADIUS_M;
  const cellEastAtEquator = ((area.east - area.west) / size) * RAD * EARTH_RADIUS_M;
  const steepen = reliefExaggeration(cellNorth);
  const lightEast = Math.sin(LIGHT_AZIMUTH) * Math.cos(LIGHT_ALTITUDE);
  const lightNorth = Math.cos(LIGHT_AZIMUTH) * Math.cos(LIGHT_ALTITUDE);
  for (let row = 0; row < size; row++) {
    const lat = area.north - ((row + 0.5) / size) * (area.north - area.south);
    const cellEast = Math.max(1, cellEastAtEquator * Math.cos(lat * RAD));
    for (let column = 0; column < size; column++) {
      const i = row * posts + column;
      const nw = heights[i] ?? 0;
      const ne = heights[i + 1] ?? 0;
      const sw = heights[i + posts] ?? 0;
      const se = heights[i + posts + 1] ?? 0;
      const slopeEast = ((ne + se - nw - sw) / (2 * cellEast)) * steepen;
      const slopeNorth = ((nw + ne - sw - se) / (2 * cellNorth)) * steepen;
      const length = Math.sqrt(slopeEast * slopeEast + slopeNorth * slopeNorth + 1);
      const light = Math.max(0, (FLAT - slopeEast * lightEast - slopeNorth * lightNorth) / length);
      const change = light / FLAT - 1;
      const p = (row * size + column) * 4;
      const tone = change > 0 ? 255 : 0;
      out[p] = tone;
      out[p + 1] = tone;
      out[p + 2] = tone;
      out[p + 3] = 255 * (change > 0 ? Math.min(1, change / (1 / FLAT - 1)) * LIGHTEST : -change * DARKEST);
    }
  }
  return out;
}
