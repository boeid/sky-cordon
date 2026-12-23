/** Returns a number in [0, 1). */
export type Rng = () => number;

/** A generator whose state can be read and put back, so that a run can be saved and restored. */
export interface SeededRng extends Rng {
  getState(): number;
  setState(state: number): void;
}

export function mulberry32(seed: number): SeededRng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, {
    getState: (): number => a,
    setState: (state: number): void => {
      a = state >>> 0;
    },
  });
}
