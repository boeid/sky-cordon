/** A tiny Web Audio synthesiser: every sound is made here, there are no audio files. */

export type SoundName = 'blip' | 'launch' | 'intercept' | 'impact';

/** The shortest time between two plays of one sound, ms: a fast run would otherwise be a roar. */
export const MIN_GAP_MS: Readonly<Record<SoundName, number>> = {
  blip: 40,
  launch: 140,
  intercept: 90,
  impact: 120,
};

/** Longer than the longest sound. A silent audio context still keeps the phone's sound hardware awake. */
export const REST_AFTER_MS = 3000;

export interface Synth {
  /** Creates or wakes the audio context. Call it from a user gesture. */
  unlock(): void;
  play(name: SoundName): void;
  suspend(): void;
  close(): void;
}

export interface SynthOptions {
  enabled: () => boolean;
  /** Default: a browser `AudioContext`, where there is one. */
  createContext?: () => AudioContext | null;
  now?: () => number;
}

function browserContext(): AudioContext | null {
  return typeof AudioContext === 'undefined' ? null : new AudioContext();
}

function tone(
  context: AudioContext,
  out: AudioNode,
  type: OscillatorType,
  from: number,
  to: number,
  seconds: number,
  level: number,
): void {
  const t = context.currentTime;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, t);
  oscillator.frequency.exponentialRampToValueAtTime(to, t + seconds);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(level, t + Math.min(0.01, seconds / 4));
  gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
  oscillator.connect(gain).connect(out);
  oscillator.start(t);
  oscillator.stop(t + seconds + 0.02);
}

const VOICES: Readonly<Record<SoundName, (context: AudioContext, out: AudioNode) => void>> = {
  blip: (c, out) => tone(c, out, 'sine', 740, 880, 0.05, 0.12),
  // Rising.
  launch: (c, out) => tone(c, out, 'sawtooth', 180, 720, 0.4, 0.12),
  // A short, bright pop.
  intercept: (c, out) => tone(c, out, 'square', 900, 140, 0.11, 0.2),
  // A low thud.
  impact: (c, out) => {
    tone(c, out, 'sine', 110, 32, 0.45, 0.7);
    tone(c, out, 'triangle', 70, 28, 0.3, 0.35);
  },
};

export function createSynth(options: SynthOptions): Synth {
  const make = options.createContext ?? browserContext;
  const clock = options.now ?? (() => performance.now());
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  const lastPlayed = new Map<SoundName, number>();
  let resting: ReturnType<typeof setTimeout> | undefined;

  const suspend = (): void => {
    if (context?.state === 'running') void context.suspend();
  };
  /** Wakes the context for a sound, and lets it rest again some time after the last one. */
  const wake = (): void => {
    if (context?.state === 'suspended') void context.resume();
    clearTimeout(resting);
    resting = setTimeout(suspend, REST_AFTER_MS);
  };

  return {
    unlock() {
      if (!options.enabled()) return;
      try {
        if (!context) {
          context = make();
          if (!context) return;
          master = context.createGain();
          master.gain.value = 0.5;
          master.connect(context.destination);
        }
        wake();
      } catch {
        context = null;
      }
    },
    play(name) {
      // Nothing is heard before the first gesture has unlocked the context.
      if (!context || !master || !options.enabled()) return;
      const t = clock();
      if (t - (lastPlayed.get(name) ?? -Infinity) < MIN_GAP_MS[name]) return;
      lastPlayed.set(name, t);
      wake();
      VOICES[name](context, master);
    },
    suspend,
    close() {
      clearTimeout(resting);
      void context?.close();
      context = null;
      master = null;
    },
  };
}
