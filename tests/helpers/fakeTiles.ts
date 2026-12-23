import { tileXToLon, tileYToLat } from '../../src/terrain/mercator';
import { metresToTerrarium, type RgbaPixels } from '../../src/terrain/terrarium';

/** A terrarium tile of `size` x `size` pixels whose pixel centres hold `heightAt(lon, lat)`. */
export function fakeTile(z: number, x: number, y: number, size: number, heightAt: (lon: number, lat: number) => number): RgbaPixels {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let j = 0; j < size; j++) {
    const lat = tileYToLat(y + (j + 0.5) / size, z);
    for (let i = 0; i < size; i++) {
      const lon = tileXToLon(x + (i + 0.5) / size, z);
      const [r, g, b] = metresToTerrarium(heightAt(lon, lat));
      data.set([r, g, b, 255], (j * size + i) * 4);
    }
  }
  return { width: size, height: size, data };
}

/** Splits a URL of the form "<source>/<z>/<x>/<y>.png". */
export function parseTileUrl(url: string): { source: string; z: number; x: number; y: number } {
  const match = /^(.*)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url);
  if (!match) {
    throw new Error(`not a tile URL: ${url}`);
  }
  const [, source = '', z, x, y] = match;
  return { source, z: Number(z), x: Number(x), y: Number(y) };
}
