/** Where the camera is looking, from its position and direction alone (no Cesium import). */
import type { LonLat } from '../game';

export interface Xyz {
  x: number;
  y: number;
  z: number;
}

const A = 6_378_137;
const B = 6_356_752.314245;
const E2 = 1 - (B * B) / (A * A);
const DEG = 180 / Math.PI;

const toLonLat = (p: Xyz): LonLat => ({
  lon: Math.atan2(p.y, p.x) * DEG,
  lat: Math.atan2(p.z, Math.hypot(p.x, p.y) * (1 - E2)) * DEG,
});

/**
 * Where the view ray meets the ellipsoid. When it misses (looking at the sky),
 * the point below the camera. Coordinates are Earth-fixed, in metres.
 */
export function lookPoint(position: Xyz, direction: Xyz): LonLat | null {
  // Squashed so that the ellipsoid becomes the unit sphere.
  const px = position.x / A;
  const py = position.y / A;
  const pz = position.z / B;
  const dx = direction.x / A;
  const dy = direction.y / A;
  const dz = direction.z / B;
  const a = dx * dx + dy * dy + dz * dz;
  const b = 2 * (px * dx + py * dy + pz * dz);
  const c = px * px + py * py + pz * pz - 1;
  if (!(a > 0) || !Number.isFinite(c)) return null;
  const root = b * b - 4 * a * c;
  const t = root >= 0 ? (-b - Math.sqrt(root)) / (2 * a) : -1;
  if (t <= 0) return toLonLat(position);
  return toLonLat({
    x: position.x + t * direction.x,
    y: position.y + t * direction.y,
    z: position.z + t * direction.z,
  });
}

/** The fallback for `extras.viewCenter`: asks the viewer the app publishes as `window.__sky`. */
export function viewCenterFromApp(): LonLat | null {
  if (typeof window === 'undefined') return null;
  const camera = window.__sky?.viewer.camera;
  return camera ? lookPoint(camera.positionWC, camera.directionWC) : null;
}
