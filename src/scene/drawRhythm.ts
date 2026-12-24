/**
 * How often the globe is worth drawing. Drawing it is most of what makes a phone warm, and
 * most of the time nothing on it moves. No DOM, no Cesium: the time comes in with every frame.
 */

/** Pictures a second. Nothing is ever drawn more often than `moving`, however fast the screen is. */
export const RATE = {
  /** The player moves the map, it glides on, or the camera flies. */
  moving: 60,
  /** A run plays, map pictures are arriving, or something has just changed. */
  lively: 30,
  /** Nothing is known to change. A change nobody announced still shows this soon. */
  resting: 2,
} as const;

/** Drawing goes on this long after a change: shapes, labels and pictures take some frames to be ready. */
export const AFTER_CHANGE_MS = 1000;
/** And for at least so many pictures: one may take longer than that second, and a flight only starts with the next. */
export const AFTER_CHANGE_PICTURES = 5;
/** A finger that stops for a moment, or the last bit of a glide, is still a movement. */
export const AFTER_MOVE_MS = 250;
/** The browser's frames come a little early or late; without this every other one would be missed. */
const SLACK_MS = 2;
/** On a 75 or 90 Hz screen a picture is up to this late for its turn; the next one makes up for it. */
const LATE_MS = 12;

/** Lets through at most so many frames a second, evenly, from frames that come more often. */
export class Pace {
  /** When the last frame let through was due, which is not quite when it came. */
  private last = Number.NEGATIVE_INFINITY;

  due(time: number, rate: number): boolean {
    const gap = 1000 / rate;
    if (time - this.last < gap - SLACK_MS) return false;
    // Counted from when it was due, or the average would be too low. After a longer wait it starts afresh.
    this.last = Math.max(this.last + gap, time - LATE_MS);
    return true;
  }

  /** Milliseconds until the next frame is due. */
  wait(time: number, rate: number): number {
    return this.last + 1000 / rate - time;
  }
}

export class DrawRhythm {
  /** Pictures a second of a run that plays; 0 when none does. */
  playing: 0 | 30 | 60 = 0;
  private readonly pace = new Pace();
  private changes = false;
  private moves = false;
  private changedUntil = Number.NEGATIVE_INFINITY;
  /** Pictures still to be drawn for the last change, however long they take. */
  private owed = 0;
  private movedUntil = Number.NEGATIVE_INFINITY;

  /** `wake` is called with every announcement, for a loop that has gone to sleep. */
  constructor(private readonly wake: () => void) {}

  /** Something the globe shows has changed, or is about to. */
  changed(): void {
    this.changes = true;
    this.wake();
  }

  /** The map moves under the player's finger or mouse, or by itself. */
  moved(): void {
    this.moves = true;
    this.changed();
  }

  /** Pictures a second at this time. */
  rate(time: number): number {
    // Announcements count from the next frame on, so only one clock is needed.
    if (this.changes) {
      this.changedUntil = time + AFTER_CHANGE_MS;
      this.owed = AFTER_CHANGE_PICTURES;
    }
    if (this.moves) this.movedUntil = time + AFTER_MOVE_MS;
    this.changes = this.moves = false;
    if (time < this.movedUntil) return RATE.moving;
    return Math.max(this.playing, time < this.changedUntil || this.owed > 0 ? RATE.lively : RATE.resting);
  }

  /** Whether to draw now. Ask once per frame of the screen. */
  due(time: number): boolean {
    const due = this.pace.due(time, this.rate(time));
    if (due && this.owed > 0) this.owed--;
    return due;
  }

  /** How long the loop may sleep: 0 while every frame of the screen may count. */
  sleep(time: number): number {
    return this.rate(time) > RATE.resting ? 0 : Math.max(0, this.pace.wait(time, RATE.resting));
  }
}
