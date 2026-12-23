/** Choosing what a tap hit, in screen coordinates. No DOM. */

export interface PickCandidate<T> {
  item: T;
  x: number;
  y: number;
  /** Pixels taken off the distance, to prefer this kind of thing when two are close. */
  bias?: number;
}

/** Finger-sized hit areas; a mouse can be more exact. CSS px. */
export function hitRadius(pointerType: string): number {
  return pointerType === 'mouse' ? 18 : 30;
}

/** The candidate nearest to the point among those within `radius` of it, or null. */
export function pickNearest<T>(
  candidates: Iterable<PickCandidate<T>>,
  x: number,
  y: number,
  radius: number,
): T | null {
  let best: T | null = null;
  let score = Infinity;
  for (const c of candidates) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (!(d <= radius)) continue;
    const s = d - (c.bias ?? 0);
    if (s < score) {
      score = s;
      best = c.item;
    }
  }
  return best;
}
