/** The three-step first-run overlay. */
import { useState } from 'preact/hooks';

export const COACH_KEY = 'skycordon.coachDone';

const STEPS: readonly { title: string; text: string }[] = [
  { title: 'Look around', text: 'Drag to turn the globe, pinch to zoom, drag with two fingers to tilt.' },
  {
    title: 'Place or quick start',
    text: 'Pick units on the left and tap the map, or open the menu and choose Quick start here.',
  },
  {
    title: 'Press RUN',
    text: 'Watch the battle. Speed it up or rewind it; tap the clock for the timeline. Then read the report.',
  },
];

export function coachSeen(): boolean {
  try {
    return window.localStorage.getItem(COACH_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberCoach(): void {
  try {
    window.localStorage.setItem(COACH_KEY, '1');
  } catch {
    // Private mode or full storage: the help shows again next time.
  }
}

export function Coach({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0);
  const current = STEPS[step] ?? STEPS[0]!;
  const last = step === STEPS.length - 1;
  const done = (): void => {
    rememberCoach();
    onDone();
  };
  return (
    <div class="sc-coach sc-panel" role="dialog" aria-label="First steps">
      <h2>
        {step + 1}/{STEPS.length} {current.title}
      </h2>
      <p>{current.text}</p>
      <div class="sc-row">
        <button type="button" class="sc-btn" onClick={done}>
          Skip
        </button>
        <button type="button" class="sc-btn sc-primary" onClick={() => (last ? done() : setStep(step + 1))}>
          {last ? 'Got it' : 'Next'}
        </button>
      </div>
    </div>
  );
}
