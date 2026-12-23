/**
 * Rendering quality presets. Phones have high-density screens and modest GPUs,
 * so the levers are how many device pixels are actually rendered and how fine a
 * level of the map is asked for.
 */

import type { Quality } from './params';

export interface QualityPreset {
  name: Quality;
  /**
   * Upper limit for the rendered pixel ratio. The scene renders at
   * min(devicePixelRatio, maxPixelRatio) device pixels per CSS pixel.
   */
  maxPixelRatio: number;
  /** MSAA sample count; 1 turns multisampling off. */
  msaaSamples: number;
  /** Cheap post-process anti-aliasing. */
  fxaa: boolean;
  /**
   * Globe level-of-detail target, in CSS pixels whatever the screen's density (Cesium divides
   * by the pixel ratio); higher loads fewer, coarser tiles. Cesium's default is 2. See
   * `widestImageryPixel` for what it does to the map's sharpness.
   */
  maximumScreenSpaceError: number;
  /** Number of globe tiles kept in memory. Cesium keeps the tiles of the current view whatever this says. */
  tileCacheSize: number;
  /** Anisotropic texture filtering: sharper imagery towards the horizon, at some GPU cost. */
  anisotropicFiltering: boolean;
  /** Bloom around the sun disc (a full-screen post-process). */
  sunBloom: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<Quality, QualityPreset>> = {
  low: {
    name: 'low',
    maxPixelRatio: 1,
    msaaSamples: 1,
    fxaa: false,
    maximumScreenSpaceError: 3,
    tileCacheSize: 50,
    anisotropicFiltering: false,
    sunBloom: false,
  },
  medium: {
    name: 'medium',
    maxPixelRatio: 2,
    msaaSamples: 1,
    fxaa: true,
    maximumScreenSpaceError: 1.5,
    tileCacheSize: 80,
    anisotropicFiltering: true,
    sunBloom: false,
  },
  high: {
    name: 'high',
    maxPixelRatio: 3,
    msaaSamples: 2,
    fxaa: false,
    maximumScreenSpaceError: 1,
    tileCacheSize: 120,
    anisotropicFiltering: true,
    sunBloom: true,
  },
};

/**
 * The Cesium `resolutionScale` that renders at min(devicePixelRatio, maxPixelRatio)
 * when `useBrowserRecommendedResolution` is false (Cesium then multiplies the
 * scale by devicePixelRatio).
 */
export function resolutionScaleFor(preset: Readonly<QualityPreset>, devicePixelRatio: number): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(ratio, preset.maxPixelRatio) / ratio;
}

/**
 * How much sharper than Cesium's own choice the map is drawn.
 *
 * Cesium picks the imagery level whose pixels are about as large as a terrain tile's
 * allowed error, and it measures that error in CSS pixels. One imagery pixel is then
 * drawn across up to `maximumScreenSpaceError` CSS pixels, which is several device
 * pixels on a phone with three device pixels to the CSS pixel: a soft map, however good
 * the pictures are. Telling Cesium that a tile is half as wide as it is makes it ask one
 * level deeper, so four pictures lie on a terrain tile instead of one: twice as sharp,
 * with no more terrain to load.
 *
 * Used for the base map, the demo areas and the streamed layer. Each terrain tile then
 * holds four times as many pictures of a layer, so layers nobody can see are switched
 * off (see src/scene/detailImagery.ts).
 */
export const IMAGERY_SHARPENING = 2;

/** The tile width to tell Cesium for a map layer whose tiles are `pixels` wide. */
export function lodTileSize(pixels: number): number {
  return Math.max(1, Math.round(pixels / IMAGERY_SHARPENING));
}

/**
 * The widest one imagery pixel is drawn, in device pixels, on a screen with
 * `devicePixelRatio` device pixels to the CSS pixel, while the layer has a level that
 * fine (the narrowest is half of it).
 */
export function widestImageryPixel(preset: Readonly<QualityPreset>, devicePixelRatio: number): number {
  return (preset.maximumScreenSpaceError / IMAGERY_SHARPENING) * devicePixelRatio;
}

/**
 * How much coarser the globe may be when the camera looks along the ground rather than
 * down at it. A view towards the horizon holds several times as many tiles as a view of
 * the same ground from above, most of them far away and seen edge-on, and in the follow
 * and unit views the camera keeps moving, so nothing fine has the time to arrive.
 */
export const HORIZON_RELIEF = 2;
/** Camera pitch, degrees (-90 is straight down): at or below the first the map is drawn at its sharpest, at or above the second at its coarsest. */
export const RELIEF_PITCH = { sharp: -45, coarse: -15 } as const;

/** The globe's level-of-detail target for a camera pitch in degrees. */
export function screenSpaceErrorFor(preset: Readonly<QualityPreset>, pitchDegrees: number): number {
  const pitch = Number.isFinite(pitchDegrees) ? pitchDegrees : -90;
  const t = Math.min(1, Math.max(0, (pitch - RELIEF_PITCH.sharp) / (RELIEF_PITCH.coarse - RELIEF_PITCH.sharp)));
  return preset.maximumScreenSpaceError * (1 + (HORIZON_RELIEF - 1) * t);
}
