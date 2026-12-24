/** What the selected battery is doing about the threats, in its panel during a run. */
import { useMemo, useRef } from 'preact/hooks';

import type { DefenceMode, FanNumber } from '../game';
import type { Store } from '../state/types';
import { firingLines } from './firingText';
import { useRunFrame } from './hooks';

/** Slow enough to read, and a passing answer does not flash by. */
const FOLLOW_MS = 500;

/** `mode` and `fan` are the player's own orders: the line follows those at once. */
export function FiringLine({
  store,
  id,
  gun,
  mode,
  fan,
}: {
  store: Store;
  id: string;
  gun: boolean;
  mode: DefenceMode;
  fan: FanNumber | null;
}) {
  const frame = useRunFrame(store, FOLLOW_MS);
  /** The threat named last time, which is named again while that answer holds. */
  const named = useRef<number | undefined>(undefined);
  const lines = useMemo(() => {
    const sim = store.sim.peek();
    const unit = sim?.defences.find((d) => d.id === id);
    if (!sim || !unit) return [];
    const state = sim.firingState(id, named.current);
    if (state && 'threatId' in state) named.current = state.threatId;
    return firingLines(state, gun, unit.busyChannels);
  }, [store, id, gun, mode, fan, frame]);
  if (lines.length === 0) return null;
  return (
    <p class="sc-firing">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </p>
  );
}
