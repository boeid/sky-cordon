/**
 * Relief shading for the whole globe, drawn from the terrain itself. The global
 * base map is far blurrier than the terrain: this is what makes hills and valleys
 * outside the detailed areas readable.
 */
import { GeographicTilingScheme, ImageryLayer, UrlTemplateImageryProvider } from 'cesium';

import { shadeRelief } from '../terrain/hillshade';
import type { TerrainPyramid } from '../terrain/pyramid';

const POSTS = 65;
/** Twice the real size: Cesium then picks tiles one level finer than the terrain mesh, not two or three. */
const NOMINAL_TILE = 128;
/** Terrain detail below this adds nothing that can be seen from where the game is played. */
const MAX_LEVEL = 12;

class HillshadeProvider extends UrlTemplateImageryProvider {
  private readonly pyramid: TerrainPyramid;

  constructor(pyramid: TerrainPyramid) {
    super({
      // Never requested: every tile is made in requestImage.
      url: 'hillshade/{z}/{x}/{y}',
      tilingScheme: new GeographicTilingScheme(),
      tileWidth: NOMINAL_TILE,
      tileHeight: NOMINAL_TILE,
      maximumLevel: Math.min(MAX_LEVEL, pyramid.maxDetail + 1),
      hasAlphaChannel: true,
      enablePickFeatures: false,
    });
    this.pyramid = pyramid;
  }

  override requestImage(x: number, y: number, level: number): Promise<HTMLCanvasElement> | undefined {
    const span = 180 / 2 ** level;
    const north = 90 - y * span;
    const west = -180 + x * span;
    return this.pyramid.heightGrid(level, x, y, POSTS)?.then((heights) => {
      const pixels = shadeRelief(heights, POSTS, { north, south: north - span, west, east: west + span });
      const canvas = document.createElement('canvas');
      canvas.width = POSTS - 1;
      canvas.height = POSTS - 1;
      canvas.getContext('2d')?.putImageData(new ImageData(pixels, POSTS - 1, POSTS - 1), 0, 0);
      return canvas;
    });
  }
}

export function createHillshadeLayer(pyramid: TerrainPyramid): ImageryLayer {
  return new ImageryLayer(new HillshadeProvider(pyramid));
}
