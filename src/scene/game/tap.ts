/** Telling a tap from a drag that moves the camera, for touch, pen and mouse. No DOM. */

export interface PointerSample {
  id: number;
  x: number;
  y: number;
  /** Milliseconds. */
  time: number;
  /** `PointerEvent.pointerType`. */
  type: string;
  /** `PointerEvent.button`; only the main button taps. */
  button?: number;
  /** `PointerEvent.isPrimary`: the first finger of a new gesture. */
  primary?: boolean;
}

/** How far a pointer may wander and still be a tap, CSS px. */
export function tapSlop(type: string): number {
  return type === 'mouse' ? 5 : type === 'pen' ? 8 : 12;
}

/** A press held longer than this is not a tap. */
export const TAP_MAX_MS = 700;

export class TapDetector {
  private readonly down_ = new Set<number>();
  private candidate: PointerSample | null = null;

  down(p: PointerSample): void {
    // A new first finger means that any pointer still on record was lost without an "up".
    if (p.primary) this.reset();
    this.down_.add(p.id);
    // A second finger makes it a pinch or a tilt, not a tap.
    this.candidate = this.down_.size === 1 && (p.button ?? 0) === 0 ? p : null;
  }

  move(id: number, x: number, y: number): void {
    const c = this.candidate;
    if (c && c.id === id && Math.hypot(x - c.x, y - c.y) > tapSlop(c.type)) this.candidate = null;
  }

  /** The tap that this release completes, or null. */
  up(id: number, x: number, y: number, time: number): PointerSample | null {
    this.move(id, x, y);
    this.down_.delete(id);
    const c = this.candidate;
    if (!c || c.id !== id) return null;
    this.candidate = null;
    return time - c.time <= TAP_MAX_MS ? { ...c, x, y, time } : null;
  }

  cancel(id: number): void {
    this.down_.delete(id);
    if (this.candidate?.id === id) this.candidate = null;
  }

  reset(): void {
    this.down_.clear();
    this.candidate = null;
  }
}
