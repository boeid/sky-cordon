/** Buttons, steppers and switches shared by the panels. */
import type { ComponentChildren, TargetedEvent, TargetedKeyboardEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

import { holdMultiplier } from './editorValues';

const HOLD_DELAY_MS = 450;
const HOLD_REPEAT_MS = 90;

/**
 * A button that fires once when tapped, and over and over while held. Nothing
 * fires when the touch turns into a scroll.
 */
export function HoldButton({
  label,
  text,
  disabled,
  onFire,
}: {
  label: string;
  text: string;
  disabled?: boolean | undefined;
  onFire: (multiplier: number) => void;
}) {
  const fire = useRef(onFire);
  fire.current = onFire;
  const state = useRef<{ delay: number; repeat: number; repeats: number }>({ delay: 0, repeat: 0, repeats: 0 });
  const stop = (): void => {
    clearTimeout(state.current.delay);
    clearInterval(state.current.repeat);
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      class="sc-btn sc-step"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        stop();
        state.current.repeats = 0;
        state.current.delay = window.setTimeout(() => {
          state.current.repeat = window.setInterval(() => {
            fire.current(holdMultiplier(state.current.repeats++));
          }, HOLD_REPEAT_MS);
        }, HOLD_DELAY_MS);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onClick={() => {
        stop();
        // A hold has already done its work.
        if (state.current.repeats === 0) fire.current(1);
        state.current.repeats = 0;
      }}
    >
      {text}
    </button>
  );
}

/** Lets a text field keep the browser's own selection and paste menus, which the app turns off elsewhere. */
export const textFieldGuards = {
  onContextMenu: (e: Event): void => e.stopPropagation(),
  onSelectStart: (e: Event): void => e.stopPropagation(),
};

/** A number with minus and plus buttons; with `onType`, it can also be typed. */
export function Stepper({
  label,
  value,
  display,
  onStep,
  onType,
}: {
  label: string;
  value: number;
  display?: string | undefined;
  onStep: (direction: 1 | -1, times: number) => void;
  onType?: ((text: string) => void) | undefined;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (): void => {
    if (draft !== null) onType?.(draft);
    setDraft(null);
  };
  return (
    <span class="sc-stepper">
      <HoldButton label={`Decrease ${label}`} text={'\u2212'} onFire={(times) => onStep(-1, times)} />
      {onType ? (
        <input
          class="sc-input sc-number"
          type="text"
          inputMode="decimal"
          aria-label={label}
          enterKeyHint="done"
          value={draft ?? String(value)}
          onFocus={(e: TargetedEvent<HTMLInputElement>) => e.currentTarget.select()}
          onInput={(e: TargetedEvent<HTMLInputElement>) => setDraft(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(e: TargetedKeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          {...textFieldGuards}
        />
      ) : (
        <span class="sc-value">{display ?? value}</span>
      )}
      <HoldButton label={`Increase ${label}`} text="+" onFire={(times) => onStep(1, times)} />
    </span>
  );
}

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: readonly { value: T; text: ComponentChildren; label?: string }[];
  value: T | null;
  onPick: (value: T) => void;
}) {
  return (
    <div class="sc-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          class={`sc-btn${o.value === value ? ' sc-on' : ''}`}
          aria-pressed={o.value === value}
          aria-label={o.label}
          onClick={() => onPick(o.value)}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
}

/** A button that asks to be tapped twice. */
export function ConfirmButton({
  text,
  confirm,
  onConfirm,
  cls = '',
  ask = true,
}: {
  text: ComponentChildren;
  confirm: string;
  onConfirm: () => void;
  cls?: string;
  /** False when there is nothing to lose: one tap is enough. */
  ask?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      type="button"
      class={`sc-btn ${cls}${armed ? ' sc-danger' : ''}`}
      onClick={() => {
        if (ask && !armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
    >
      {armed ? confirm : text}
    </button>
  );
}
