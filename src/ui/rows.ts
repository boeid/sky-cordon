/** What a row of things in the air along the bottom shows. Pure. */

/**
 * The first `most`, soonest first, and how many there are beyond them. Things due at the same
 * moment go by their number, so that they do not change places between two looks.
 */
export function soonest<T extends { id: number }>(
  list: readonly T[],
  timeOf: (item: T) => number,
  most: number,
): { shown: T[]; more: number } {
  const sorted = [...list].sort((a, b) => timeOf(a) - timeOf(b) || a.id - b.id);
  return { shown: sorted.slice(0, most), more: Math.max(0, sorted.length - most) };
}
