/** One button for each unit with radar fans, to change its fan in a run without finding it on the map. */
import { useRef } from 'preact/hooks';

import type { Store } from '../state/types';
import { fanUnits } from './fans';
import { useRunFrame } from './hooks';
import { Icon, UnitIcon } from './icons';

/** A second tap on a button this soon is a double tap: it must not order the change back, which would cost another one. */
const DOUBLE_TAP_MS = 500;

/**
 * In the corner under END; `under` the name of a tucked away panel that stands there, or
 * `beside` the panel that does.
 */
export type FanPlace = 'corner' | 'under' | 'beside';

export function FanButtons({ store, place }: { store: Store; place: FanPlace }) {
  // The seconds of a change go by quickly at 4x: keep up with them.
  useRunFrame(store, 100);
  const lastTap = useRef({ id: '', at: -Infinity });
  const sim = store.sim.value;
  if (!sim) return null;
  const units = fanUnits(store.scenario.value, store.catalog.value, sim.defences);
  if (units.length === 0) return null;
  return (
    <div class={`sc-fans sc-scroll sc-fans-${place}`} role="group" aria-label="Radar fans">
      {units.map((u) => (
        <button
          key={u.id}
          type="button"
          class={`sc-btn sc-panel sc-fan-btn${u.left > 0 ? ' sc-changing' : ''}`}
          aria-label={u.label}
          onClick={(event) => {
            const { id, at } = lastTap.current;
            if (id === u.id && event.timeStamp - at < DOUBLE_TAP_MS) return;
            lastTap.current = { id: u.id, at: event.timeStamp };
            // The unit as it is now, which may be a moment ahead of the button.
            const now = store.sim.peek()?.defences.find((d) => d.id === u.id);
            if (now?.fan) store.setFan(u.id, now.fan === 1 ? 2 : 1);
          }}
        >
          <span class="sc-fan-icon">
            <UnitIcon kind={u.kind} />
            {u.number !== null && <b>{u.number}</b>}
          </span>
          <span class="sc-fan-text">
            <strong>Fan {u.fan}</strong>
            <span>{u.left > 0 ? `in ${u.left} s` : `on, ${u.looks}`}</span>
          </span>
          <Icon name="swap" size={18} />
          {u.left > 0 && <i class="sc-fan-left" style={{ width: `${u.share * 100}%` }} />}
        </button>
      ))}
    </div>
  );
}
