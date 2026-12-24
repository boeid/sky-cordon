/** Menu, phase, time controls, camera and the main action. */
import { useRef } from 'preact/hooks';

import type { Store, TimeScale } from '../state/types';
import { formatClock } from './format';
import { useRunFrame } from './hooks';
import { Icon } from './icons';
import { CAMERA_MODES, CAMERA_NAMES, cameraAvailability, nextCameraMode } from './labels';

const SPEEDS: readonly TimeScale[] = [1, 4, 16, 60, 240];
const BACK_S = 10;
const PHASE_NAMES = { plan: 'Planning', run: 'Running', report: 'Report' } as const;

function TimeControls({ store, timelineOpen, onTimeline }: TimelineSwitch & { store: Store }) {
  useRunFrame(store, 100);
  const scale = store.timeScale.value;
  const skipping = store.skipping.value;
  const sim = store.sim.value;
  /** What Play goes on with: the last chosen speed, but 1x after going back, to see what was missed. */
  const last = useRef<TimeScale>(1);
  const jumps = store.jumped.value;
  const jumpsSeen = useRef(jumps);
  if (jumps !== jumpsSeen.current) {
    jumpsSeen.current = jumps;
    last.current = 1;
  }
  if (scale !== 0 && !skipping) last.current = scale;
  const time = sim?.time ?? 0;
  const nextLaunch = sim?.nextScheduledLaunch() ?? null;
  const paused = scale === 0 && !skipping;
  /** Any other time control takes over from a skip in progress. */
  const act = (action: () => void): void => {
    if (store.skipping.peek()) store.cancelSkip();
    action();
  };
  return (
    <div class="sc-group sc-panel sc-time">
      <button
        type="button"
        class={`sc-btn sc-clock${timelineOpen ? ' sc-on' : ''}`}
        aria-label="Timeline"
        aria-expanded={timelineOpen}
        aria-describedby="sc-sim-time"
        onClick={onTimeline}
      >
        <span id="sc-sim-time">{formatClock(time)}</span>
        <Icon name="down" size={12} />
      </button>
      <button
        type="button"
        class="sc-btn sc-icon-btn sc-back10"
        aria-label={`Back ${BACK_S} seconds`}
        disabled={time <= 0}
        onClick={() => act(() => store.rewind(BACK_S))}
      >
        <Icon name="rewind" size={18} />
        <small>{BACK_S} s</small>
      </button>
      <button
        type="button"
        class={`sc-btn sc-icon-btn${paused ? ' sc-on' : ''}`}
        aria-label={paused ? 'Play' : 'Pause'}
        onClick={() => act(() => store.setTimeScale(paused ? last.current : 0))}
      >
        <Icon name={paused ? 'play' : 'pause'} filled={paused} />
      </button>
      {SPEEDS.map((s) => {
        const on = !skipping && scale === s;
        return (
          <button
            key={s}
            type="button"
            class={`sc-btn sc-speed${on ? ' sc-on' : ''}`}
            aria-pressed={on}
            onClick={() => act(() => store.setTimeScale(s))}
          >
            {s}x
          </button>
        );
      })}
      <button
        type="button"
        class="sc-btn sc-icon-btn"
        aria-label="Skip to next launch"
        disabled={nextLaunch === null}
        onClick={() => act(() => store.skipToNextLaunch())}
      >
        <Icon name="skip" />
      </button>
      <button
        type="button"
        class={`sc-btn sc-icon-btn sc-to-action${skipping ? ' sc-on sc-working' : ''}`}
        aria-label={skipping ? 'Stop skipping' : 'Skip to the action'}
        onClick={() => (store.skipping.peek() ? store.cancelSkip() : store.skipToAction())}
      >
        <Icon name={skipping ? 'working' : 'action'} />
      </button>
    </div>
  );
}

function CameraButton({ store }: { store: Store }) {
  const mode = store.cameraMode.value;
  const available = cameraAvailability(store.phase.value, store.selection.value);
  return (
    <button
      type="button"
      class="sc-btn sc-panel sc-camera"
      aria-label={`Camera: ${CAMERA_NAMES[mode]}. Tap to change`}
      onClick={() => store.setCameraMode(nextCameraMode(mode, available))}
    >
      <span class="sc-camera-name">
        <Icon name="camera" size={16} />
        {CAMERA_NAMES[mode]}
      </span>
      <span class="sc-pips" aria-hidden="true">
        {CAMERA_MODES.map((m) => (
          <i key={m} class={m === mode ? 'sc-pip-on' : available[m] ? '' : 'sc-pip-off'} />
        ))}
      </span>
    </button>
  );
}

/** The clock opens and closes the timeline strip. */
export interface TimelineSwitch {
  timelineOpen: boolean;
  onTimeline: () => void;
}

export function TopBar({
  store,
  onMenu,
  onSave,
  ...timeline
}: TimelineSwitch & { store: Store; onMenu: () => void; onSave: () => void }) {
  const phase = store.phase.value;
  const busy = store.busy.value;
  return (
    <header class="sc-topbar">
      <button type="button" class="sc-btn sc-panel sc-icon-btn" aria-label="Menu" onClick={onMenu}>
        <Icon name="menu" />
      </button>
      <span class="sc-phase sc-panel">{PHASE_NAMES[phase]}</span>
      {phase === 'plan' && (
        <button type="button" class="sc-btn sc-panel" aria-label="Save the plan" onClick={onSave}>
          <Icon name="save" size={18} />
          Save
        </button>
      )}
      <span class="sc-spacer" />
      {phase === 'run' && <TimeControls store={store} {...timeline} />}
      <span class="sc-spacer" />
      <CameraButton store={store} />
      {phase === 'plan' ? (
        <button
          type="button"
          class="sc-btn sc-action sc-run"
          disabled={busy === 'Loading terrain'}
          onClick={() => void store.startRun()}
        >
          RUN
        </button>
      ) : (
        <button type="button" class={`sc-btn sc-action ${phase === 'run' ? 'sc-end' : 'sc-panel'}`} onClick={() => store.endRun()}>
          {phase === 'run' ? 'END' : 'PLAN'}
        </button>
      )}
    </header>
  );
}
