/**
 * URL query parameters. They make a view reproducible, which the capture
 * harness (e2e/capture.mjs) and manual testing rely on.
 *
 *   lat, lon          camera position, degrees (default 30, 15)
 *   height            camera height above the ellipsoid, metres (default 20 000 000)
 *   heading           degrees clockwise from north (default 0)
 *   pitch             degrees, -90 looks straight down (default -90)
 *   roll              degrees (default 0)
 *   quality           low | medium | high (default: the player's setting)
 *   terrain           off | aws | bundled | auto (default auto)
 *                       off      smooth ellipsoid
 *                       bundled  only the terrain shipped with the app (global, plus theaters)
 *                       aws      streamed AWS terrarium tiles
 *                       auto     bundled and theater tiles, plus AWS for detail when it can be reached
 *   detail            on | off: the streamed sharp imagery (default: the player's setting). It
 *                     overrides the setting at start, until the player changes it. Tests use it.
 *   hud               on shows the debug HUD (default off)
 *   time              scene time for the sun, moon and stars: an ISO 8601 instant, or "now"
 *                     (default: a fixed instant, so captures are reproducible)
 */

export const QUALITY_LEVELS = ['low', 'medium', 'high'] as const;
export type Quality = (typeof QUALITY_LEVELS)[number];

export const TERRAIN_MODES = ['off', 'aws', 'bundled', 'auto'] as const;
export type TerrainMode = (typeof TERRAIN_MODES)[number];

/** A camera pose. Angles in DEGREES (this is the UI / URL boundary), height in metres above the ellipsoid. */
export interface CameraView {
  lon: number;
  lat: number;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
}

export interface AppParams {
  camera: CameraView;
  /** Null when the URL does not say. */
  quality: Quality | null;
  terrain: TerrainMode;
  /** Streamed detail imagery; null when the URL does not say. */
  detail: boolean | null;
  hud: boolean;
  /** ISO 8601 instant, or "now" for the wall clock. */
  time: string;
}

export const DEFAULT_CAMERA: Readonly<CameraView> = Object.freeze({
  lon: 15,
  lat: 30,
  height: 20_000_000,
  heading: 0,
  pitch: -90,
  roll: 0,
});

/** Northern summer solstice, late morning over Europe and Africa. Only matters for the sky, and for the globe once lighting is on. */
export const DEFAULT_SCENE_TIME = '2026-06-21T10:00:00.000Z';

export const DEFAULT_PARAMS: Readonly<AppParams> = Object.freeze({
  camera: DEFAULT_CAMERA,
  quality: null,
  terrain: 'auto',
  detail: null,
  hud: false,
  time: DEFAULT_SCENE_TIME,
});

const MIN_CAMERA_HEIGHT = 1;
const MAX_CAMERA_HEIGHT = 500_000_000;

function finiteNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Wraps degrees to [-180, 180). Values already in range are returned unchanged (no rounding). */
function wrapDegrees180(degrees: number): number {
  if (degrees >= -180 && degrees < 180) {
    return degrees;
  }
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

/** Wraps degrees to [0, 360). Values already in range are returned unchanged (no rounding). */
function wrapDegrees360(degrees: number): number {
  if (degrees >= 0 && degrees < 360) {
    return degrees;
  }
  return ((degrees % 360) + 360) % 360;
}

function oneOf<T extends string, F>(raw: string | null, allowed: readonly T[], fallback: F): T | F {
  const value = raw?.trim().toLowerCase();
  return allowed.find((candidate) => candidate === value) ?? fallback;
}

function parseTime(raw: string | null): string {
  const value = raw?.trim();
  if (!value) {
    return DEFAULT_SCENE_TIME;
  }
  if (value.toLowerCase() === 'now') {
    return 'now';
  }
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : DEFAULT_SCENE_TIME;
}

/**
 * Parses a query string such as "?lat=46.5&lon=10&height=30000&pitch=-25".
 * Unknown parameters are ignored; missing or invalid values fall back to the defaults;
 * out-of-range values are clamped or wrapped.
 */
export function parseParams(search: string): AppParams {
  const query = new URLSearchParams(search);
  const hud = query.get('hud')?.trim().toLowerCase();
  const detail = oneOf(query.get('detail'), ['on', 'off'], null);
  return {
    camera: {
      lon: wrapDegrees180(finiteNumber(query.get('lon')) ?? DEFAULT_CAMERA.lon),
      lat: clamp(finiteNumber(query.get('lat')) ?? DEFAULT_CAMERA.lat, -90, 90),
      height: clamp(finiteNumber(query.get('height')) ?? DEFAULT_CAMERA.height, MIN_CAMERA_HEIGHT, MAX_CAMERA_HEIGHT),
      heading: wrapDegrees360(finiteNumber(query.get('heading')) ?? DEFAULT_CAMERA.heading),
      pitch: clamp(finiteNumber(query.get('pitch')) ?? DEFAULT_CAMERA.pitch, -90, 90),
      roll: wrapDegrees180(finiteNumber(query.get('roll')) ?? DEFAULT_CAMERA.roll),
    },
    quality: oneOf(query.get('quality'), QUALITY_LEVELS, DEFAULT_PARAMS.quality),
    terrain: oneOf(query.get('terrain'), TERRAIN_MODES, DEFAULT_PARAMS.terrain),
    detail: detail === null ? null : detail === 'on',
    hud: hud === 'on' || hud === '1' || hud === 'true',
    time: parseTime(query.get('time')),
  };
}

/** Whether the address says where the camera is to look. */
export function saysWhere(search: string): boolean {
  const query = new URLSearchParams(search);
  return ['lat', 'lon', 'height', 'heading', 'pitch', 'roll'].some((key) => finiteNumber(query.get(key)) !== undefined);
}
