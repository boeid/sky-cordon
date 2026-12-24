import { describe, expect, it } from 'vitest';

import { DEFAULT_CAMERA, DEFAULT_PARAMS, DEFAULT_SCENE_TIME, parseParams, saysWhere } from '../src/app/params';
import {
  HORIZON_RELIEF,
  IMAGERY_SHARPENING,
  QUALITY_PRESETS,
  RELIEF_PITCH,
  lodTileSize,
  resolutionScaleFor,
  screenSpaceErrorFor,
  widestImageryPixel,
} from '../src/app/quality';

describe('parseParams', () => {
  it('returns the defaults for an empty query', () => {
    expect(parseParams('')).toEqual(DEFAULT_PARAMS);
    expect(parseParams('?')).toEqual(DEFAULT_PARAMS);
    expect(DEFAULT_PARAMS.terrain).toBe('auto'); // bundled data first, network detail only when reachable
    expect(DEFAULT_PARAMS.hud).toBe(false);
  });

  it('reads a full deterministic view', () => {
    const params = parseParams('?lat=45.2&lon=7.2&height=30000&heading=20&pitch=-25&roll=1.5&quality=high&terrain=aws&hud=off');
    expect(params.camera).toEqual({ lat: 45.2, lon: 7.2, height: 30000, heading: 20, pitch: -25, roll: 1.5 });
    expect(params.quality).toBe('high');
    expect(params.terrain).toBe('aws');
    expect(params.hud).toBe(false);
  });

  it('works with or without the leading question mark and ignores unknown parameters', () => {
    expect(parseParams('lat=10&unknown=1').camera.lat).toBe(10);
    expect(parseParams('?lat=10&unknown=1').camera.lat).toBe(10);
  });

  it('falls back to defaults for missing or malformed numbers', () => {
    for (const query of ['?lat=abc', '?lat=', '?lat=%20', '?lat=NaN', '?lat=Infinity', '?lat=1e999']) {
      expect(parseParams(query).camera.lat).toBe(DEFAULT_CAMERA.lat);
    }
    expect(parseParams('?height=1e5').camera.height).toBe(100_000);
    expect(parseParams('?lon=-0.5').camera.lon).toBe(-0.5);
  });

  it('clamps and wraps out-of-range values', () => {
    expect(parseParams('?lat=123').camera.lat).toBe(90);
    expect(parseParams('?lat=-123').camera.lat).toBe(-90);
    expect(parseParams('?lon=190').camera.lon).toBe(-170);
    expect(parseParams('?lon=-190').camera.lon).toBe(170);
    expect(parseParams('?lon=180').camera.lon).toBe(-180);
    expect(parseParams('?heading=-90').camera.heading).toBe(270);
    expect(parseParams('?heading=725').camera.heading).toBe(5);
    expect(parseParams('?pitch=-120').camera.pitch).toBe(-90);
    expect(parseParams('?pitch=120').camera.pitch).toBe(90);
    expect(parseParams('?roll=270').camera.roll).toBe(-90);
    expect(parseParams('?height=-5').camera.height).toBe(1);
    expect(parseParams('?height=1e12').camera.height).toBe(500_000_000);
  });

  it('accepts only known quality and terrain names, case-insensitively', () => {
    expect(parseParams('?quality=LOW').quality).toBe('low');
    expect(parseParams('?quality=ultra').quality).toBe(DEFAULT_PARAMS.quality);
    expect(parseParams('?terrain=Off').terrain).toBe('off');
    expect(parseParams('?terrain=bundled').terrain).toBe('bundled');
    expect(parseParams('?terrain=AUTO').terrain).toBe('auto');
    expect(parseParams('?terrain=aws').terrain).toBe('aws');
    expect(parseParams('?terrain=https://evil.example/{z}/{x}/{y}.png').terrain).toBe(DEFAULT_PARAMS.terrain);
  });

  it('shows the HUD only when asked to', () => {
    for (const value of ['off', '0', 'false', '', 'yes']) {
      expect(parseParams(`?hud=${value}`).hud).toBe(false);
    }
    for (const value of ['on', 'ON', '1', 'true']) {
      expect(parseParams(`?hud=${value}`).hud).toBe(true);
    }
  });

  it('normalises the scene time', () => {
    expect(parseParams('').time).toBe(DEFAULT_SCENE_TIME);
    expect(parseParams('?time=now').time).toBe('now');
    expect(parseParams('?time=2030-01-02T03:04:05Z').time).toBe('2030-01-02T03:04:05.000Z');
    expect(parseParams('?time=2030-01-02T03:04:05%2B02:00').time).toBe('2030-01-02T01:04:05.000Z');
    expect(parseParams('?time=garbage').time).toBe(DEFAULT_SCENE_TIME);
    expect(Number.isFinite(Date.parse(DEFAULT_SCENE_TIME))).toBe(true);
  });
});

describe('saysWhere', () => {
  it('is true only when the address places the camera', () => {
    for (const search of ['?lat=46&lon=8', '?height=3000', '?lon=0', '?pitch=-20']) expect(saysWhere(search)).toBe(true);
    for (const search of ['', '?detail=off', '?quality=low&hud=on', '?lat=&lon=north']) expect(saysWhere(search)).toBe(false);
  });
});

describe('quality presets', () => {
  it('get more demanding from low to high', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    expect(low.maxPixelRatio).toBeLessThan(medium.maxPixelRatio);
    expect(medium.maxPixelRatio).toBeLessThan(high.maxPixelRatio);
    expect(low.maximumScreenSpaceError).toBeGreaterThan(high.maximumScreenSpaceError);
    expect(low.tileCacheSize).toBeLessThan(high.tileCacheSize);
    for (const preset of [low, medium, high]) {
      expect(QUALITY_PRESETS[preset.name]).toBe(preset);
      expect(preset.msaaSamples).toBeGreaterThanOrEqual(1);
      // Never both: FXAA on top of MSAA only blurs.
      expect(preset.fxaa && preset.msaaSamples > 1).toBe(false);
    }
  });

  it('caps the rendered pixel ratio', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    // The product devicePixelRatio * scale is what Cesium renders at.
    expect(3 * resolutionScaleFor(low, 3)).toBeCloseTo(low.maxPixelRatio, 12);
    expect(3 * resolutionScaleFor(medium, 3)).toBeCloseTo(medium.maxPixelRatio, 12);
    expect(3 * resolutionScaleFor(high, 3)).toBeCloseTo(high.maxPixelRatio, 12);
    expect(4 * resolutionScaleFor(high, 4)).toBeCloseTo(3, 12);
    // Never renders above the device's own resolution.
    expect(resolutionScaleFor(high, 1)).toBe(1);
    expect(resolutionScaleFor(medium, 1.25)).toBe(1);
    // Nonsense input falls back to a ratio of 1.
    expect(resolutionScaleFor(medium, 0)).toBe(1);
    expect(resolutionScaleFor(medium, Number.NaN)).toBe(1);
  });

  // Cesium chooses the map level for CSS pixels, at a coarse setting: on a phone that alone looks soft.
  it('draws the map about as sharp as a phone screen', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    const phone = 3;
    // One picture pixel across at most this many device pixels (and at least half of it).
    expect(widestImageryPixel(medium, phone)).toBeLessThanOrEqual(2.25);
    expect(widestImageryPixel(high, phone)).toBeLessThanOrEqual(1.5);
    expect(widestImageryPixel(low, phone)).toBeLessThanOrEqual(4.5);
    // And not finer than what is rendered: that would load pictures nobody can see.
    for (const preset of [low, medium, high]) {
      const rendered = Math.min(phone, preset.maxPixelRatio);
      expect(widestImageryPixel(preset, phone) / (phone / rendered)).toBeGreaterThanOrEqual(1);
    }
  });

  it('eases the level of detail towards the horizon, and only there', () => {
    const { medium } = QUALITY_PRESETS;
    const sharp = medium.maximumScreenSpaceError;
    expect(screenSpaceErrorFor(medium, -90)).toBe(sharp);
    expect(screenSpaceErrorFor(medium, RELIEF_PITCH.sharp)).toBe(sharp);
    expect(screenSpaceErrorFor(medium, RELIEF_PITCH.coarse)).toBeCloseTo(sharp * HORIZON_RELIEF, 12);
    expect(screenSpaceErrorFor(medium, 0)).toBeCloseTo(sharp * HORIZON_RELIEF, 12);
    expect(screenSpaceErrorFor(medium, 30)).toBeCloseTo(sharp * HORIZON_RELIEF, 12);
    const halfway = (RELIEF_PITCH.sharp + RELIEF_PITCH.coarse) / 2;
    expect(screenSpaceErrorFor(medium, halfway)).toBeCloseTo(sharp * (1 + (HORIZON_RELIEF - 1) / 2), 12);
    // Never sharper than the preset, never coarser than the relief allows, whatever the camera reports.
    for (const pitch of [-180, -90, -60, -30, -1, 0, 45, 90, Number.NaN, Number.POSITIVE_INFINITY]) {
      const value = screenSpaceErrorFor(medium, pitch);
      expect(value).toBeGreaterThanOrEqual(sharp);
      expect(value).toBeLessThanOrEqual(sharp * HORIZON_RELIEF);
    }
    expect(screenSpaceErrorFor(medium, Number.NaN)).toBe(sharp);
  });

  it('tells the globe a smaller tile than the real one, so it asks a level deeper', () => {
    expect(IMAGERY_SHARPENING).toBe(2);
    expect(lodTileSize(256)).toBe(128);
    expect(lodTileSize(512)).toBe(256);
    expect(lodTileSize(1)).toBe(1);
    expect(widestImageryPixel(QUALITY_PRESETS.medium, 1)).toBeCloseTo(QUALITY_PRESETS.medium.maximumScreenSpaceError / 2, 12);
  });
});
