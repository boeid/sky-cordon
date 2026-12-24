/**
 * The history of one run, so that it can be rewound.
 *
 * The simulation is deterministic, so a past moment is reached by restoring a
 * snapshot taken before it (a keyframe) and stepping forward again, giving the
 * player's inputs again at the times they were given. Every step of a run must
 * go through `advance` here, or keyframes, inputs and events get out of step
 * with the clock. All times are counted in whole simulation steps.
 *
 * Keyframes are taken every `KEYFRAME_STEPS` steps while something is in the
 * air (waiting for a launch costs nothing to repeat), and always at step 0.
 * There are never more than `MAX_KEYFRAMES` of them, nor more than about
 * `MAX_KEYFRAME_OBJECTS` copied objects in all of them together (the one at
 * step 0 excepted): when either is passed, the spacing doubles and every other
 * keyframe is dropped. A long run therefore rewinds a little more slowly, and
 * never needs more memory than a shorter one.
 */
import { DT } from '../game';
import type { DefenceMode, FanNumber, SimEvent, SimSnapshot, Simulation } from '../game';

export const STEPS_PER_S = Math.round(1 / DT);
/** 5 simulated seconds between keyframes, until the bounds below double it. */
export const KEYFRAME_STEPS = 100;
export const MAX_KEYFRAMES = 512;
export const MAX_KEYFRAME_OBJECTS = 60_000;

/** The step the clock stands at. */
export function stepAt(time: number): number {
  return Math.round(time * STEPS_PER_S);
}

export type PlayerInput =
  | { type: 'mode'; id: string; mode: DefenceMode }
  | { type: 'fan'; id: string; fan: FanNumber }
  | { type: 'priority'; threatId: number; on: boolean };

interface Keyframe {
  readonly step: number;
  /** Roughly how many objects it holds. */
  readonly weight: number;
  readonly snapshot: SimSnapshot;
}

export class Timeline {
  /** In step order; the first is the one at step 0. */
  private keyframes: Keyframe[] = [];
  private weight = 0;
  private spacing = KEYFRAME_STEPS;
  /** In step order, and at one step in the order given. */
  private inputs: { step: number; input: PlayerInput }[] = [];
  /** Every event up to `reachedStep`, in time order. */
  private log: SimEvent[] = [];
  /** The furthest step the run has been to, since the last input that cut off what came after. */
  private reachedStep = 0;

  /** `run` must not have been advanced yet. */
  constructor(private readonly run: Simulation) {
    this.keep();
  }

  get step(): number {
    return stepAt(this.run.time);
  }

  /** `reachedStep` in seconds. */
  get reached(): number {
    return this.reachedStep / STEPS_PER_S;
  }

  get keyframeCount(): number {
    return this.keyframes.length;
  }

  get keyframeSpacing(): number {
    return this.spacing;
  }

  get keyframeObjects(): number {
    return this.weight;
  }

  /** Runs `seconds` (finite) of simulated time and returns what happened in it. */
  advance(seconds: number): SimEvent[] {
    const events: SimEvent[] = [];
    let left = seconds;
    while (left > 1e-9) {
      // Stop at the next keyframe or remembered input, so as to deal with it on its step.
      const from = this.step;
      const boundary = this.boundaryAfter(from);
      const gap = (boundary - from) / STEPS_PER_S;
      const piece = left >= gap - 1e-9 ? gap : left;
      left -= piece;
      const fresh = this.run.advance(piece);
      this.note(fresh);
      if (this.step === boundary) this.arrive(boundary);
      for (const event of fresh) events.push(event);
    }
    return events;
  }

  /**
   * Puts the run at `target` (0 to the step reached), silently: the events of the
   * steps passed over again are already in the log.
   */
  seek(target: number): void {
    let at = this.keyframes.length - 1;
    while (at > 0 && this.keyframes[at]!.step > target) at--;
    const keyframe = this.keyframes[at]!;
    // Going on from where the run is beats restoring when it is between the two.
    if (this.step > target || this.step < keyframe.step) {
      this.run.restore(keyframe.snapshot);
      this.give(keyframe.step);
    }
    this.advance((target - this.step) / STEPS_PER_S);
  }

  /**
   * The player does something now. It is remembered, and what had been recorded
   * for later than now (inputs, events, keyframes) is forgotten: the run takes a
   * new course from here. Something that changes nothing (a mode already set, a
   * threat that is not there) is not an input and cuts nothing off.
   */
  input(input: PlayerInput): void {
    if (!this.changes(input)) return;
    const now = this.step;
    this.inputs = this.inputs.filter((i) => i.step <= now);
    this.log.length = this.eventsUntil(now);
    while (this.keyframes.at(-1)!.step > now) this.weight -= this.keyframes.pop()!.weight;
    this.reachedStep = now;
    this.inputs.push({ step: now, input });
    this.apply(input);
  }

  /** The last `limit` events that had happened when the clock stood at `step`. */
  eventsThrough(step: number, limit: number): SimEvent[] {
    const end = this.eventsUntil(step);
    return this.log.slice(Math.max(0, end - limit), end);
  }

  /** How many events of the log belong to the steps up to `step`. */
  private eventsUntil(step: number): number {
    // What is due at time 0 happens in the first step, so at step 0 nothing has happened yet.
    if (step === 0) return 0;
    let low = 0;
    let high = this.log.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (stepAt(this.log[middle]!.time) <= step) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** Adds what is new to the log; steps being played again are in it already. */
  private note(events: readonly SimEvent[]): void {
    const known = this.reachedStep;
    for (const event of events) {
      if (known === 0 || stepAt(event.time) > known) this.log.push(event);
    }
    this.reachedStep = Math.max(known, this.step);
  }

  private boundaryAfter(step: number): number {
    const keyframe = (Math.floor(step / this.spacing) + 1) * this.spacing;
    const input = this.inputs.find((i) => i.step > step);
    return input ? Math.min(input.step, keyframe) : keyframe;
  }

  private arrive(step: number): void {
    this.give(step);
    this.keep();
  }

  /** Gives the inputs remembered for this step (again: giving one twice does no harm). */
  private give(step: number): void {
    for (const i of this.inputs) if (i.step === step) this.apply(i.input);
  }

  private apply(input: PlayerInput): void {
    if (input.type === 'mode') this.run.setDefenceMode(input.id, input.mode);
    else if (input.type === 'fan') this.run.switchFan(input.id, input.fan);
    else this.run.setPriority(input.threatId, input.on);
  }

  private changes(input: PlayerInput): boolean {
    if (input.type === 'mode') return this.run.defences.some((d) => d.id === input.id && d.mode !== input.mode);
    if (input.type === 'fan') {
      return this.run.defences.some((d) => d.id === input.id && d.alive && d.fan !== null && d.fan !== input.fan);
    }
    return this.run.threats.some((t) => t.id === input.threatId && t.priority !== input.on);
  }

  /** Takes a keyframe here if one is due. */
  private keep(): void {
    const run = this.run;
    const step = this.step;
    const flying = run.threats.length + run.interceptors.length + run.debris.length;
    if (step % this.spacing !== 0 || (step > 0 && flying === 0)) return;
    let at = this.keyframes.length;
    while (at > 0 && this.keyframes[at - 1]!.step >= step) at--;
    if (this.keyframes[at]?.step === step) return;
    const stands = run.defences.reduce((sum, d) => sum + d.stands.length, 0);
    const units = run.sites.length + run.defences.length + run.launchers.length + stands;
    const weight = 1 + flying + Math.ceil(units / 4);
    this.keyframes.splice(at, 0, { step, weight, snapshot: run.snapshot() });
    this.weight += weight;
    this.thin();
  }

  private thin(): void {
    while ((this.keyframes.length > MAX_KEYFRAMES || this.weight > MAX_KEYFRAME_OBJECTS) && this.keyframes.length > 1) {
      this.spacing *= 2;
      this.keyframes = this.keyframes.filter((k) => k.step % this.spacing === 0);
      this.weight = this.keyframes.reduce((sum, k) => sum + k.weight, 0);
    }
  }
}
