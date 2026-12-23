/** Hiding name labels that would be written over each other. No DOM. */

export interface LabelBox {
  /** Centre of the box, CSS px. */
  x: number;
  /** Top of the box. */
  y: number;
  width: number;
  height: number;
  /** Higher wins. */
  priority: number;
}

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return Math.abs(a.x - b.x) * 2 < a.width + b.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Something a label must not be written over, unless it belongs to the same owner. */
export interface Obstacle {
  /** Centre, CSS px. */
  x: number;
  y: number;
  /** Half the width of a square. */
  half: number;
  owner: number;
}

/**
 * Which boxes to show: taken in order of priority, each only if it covers none
 * already taken and no obstacle. An obstacle's `owner` is the index of its own box.
 */
export function declutter(boxes: readonly LabelBox[], obstacles: readonly Obstacle[] = []): boolean[] {
  const shown = boxes.map(() => false);
  const order = boxes.map((_, i) => i).sort((a, b) => (boxes[b] as LabelBox).priority - (boxes[a] as LabelBox).priority || a - b);
  // Boxes are filed by screen cell, so that many units stay cheap.
  const cells = new Map<string, LabelBox[]>();
  const CELL = 128;
  for (const i of order) {
    const box = boxes[i] as LabelBox;
    if (
      obstacles.some(
        (o) =>
          o.owner !== i &&
          Math.abs(o.x - box.x) < o.half + box.width / 2 &&
          o.y + o.half > box.y &&
          o.y - o.half < box.y + box.height,
      )
    ) {
      continue;
    }
    const keys: string[] = [];
    for (let cx = Math.floor((box.x - box.width / 2) / CELL); cx <= Math.floor((box.x + box.width / 2) / CELL); cx++) {
      for (let cy = Math.floor(box.y / CELL); cy <= Math.floor((box.y + box.height) / CELL); cy++) keys.push(`${cx},${cy}`);
    }
    if (keys.some((k) => cells.get(k)?.some((other) => overlaps(box, other)))) continue;
    shown[i] = true;
    for (const k of keys) {
      const list = cells.get(k);
      if (list) list.push(box);
      else cells.set(k, [box]);
    }
  }
  return shown;
}
