import { describe, expect, it, vi } from 'vitest';

import { createSynth, soundsFor } from '../../src/audio';
import { REST_AFTER_MS } from '../../src/audio/synth';

/** Just enough of an AudioContext to count the oscillators started. */
function fakeContext(started: { count: number }): AudioContext {
  const param = { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = { connect: (next: unknown) => next, gain: param, frequency: param, type: 'sine' };
  return {
    state: 'running',
    currentTime: 0,
    destination: {},
    createGain: () => ({ ...node }),
    createOscillator: () => ({ ...node, start: () => void started.count++, stop() {} }),
    resume: async () => {},
    suspend: async () => {},
    close: async () => {},
  } as unknown as AudioContext;
}

describe('sound', () => {
  it('plays each kind of event once per batch', () => {
    expect(soundsFor([{ type: 'launch' }, { type: 'launch' }, { type: 'impact' }, { type: 'miss' }])).toEqual([
      'launch',
      'impact',
    ]);
  });

  it('is silent before a gesture and when sound is off, and limits repeats', () => {
    const started = { count: 0 };
    let on = true;
    let time = 0;
    const synth = createSynth({ enabled: () => on, createContext: () => fakeContext(started), now: () => time });
    synth.play('blip');
    expect(started.count).toBe(0);
    synth.unlock();
    synth.play('blip');
    synth.play('blip');
    expect(started.count).toBe(1);
    time = 1000;
    synth.play('blip');
    expect(started.count).toBe(2);
    on = false;
    time = 2000;
    synth.play('blip');
    expect(started.count).toBe(2);
  });

  it('lets the sound hardware rest when nothing has been heard for a while', () => {
    vi.useFakeTimers();
    try {
      const context = { ...fakeContext({ count: 0 }) } as { state: string } & AudioContext;
      const set = (state: string) => async () => void Object.assign(context, { state });
      Object.assign(context, { suspend: set('suspended'), resume: set('running') });
      let time = 0;
      const synth = createSynth({ enabled: () => true, createContext: () => context, now: () => time });
      synth.unlock();
      vi.advanceTimersByTime(REST_AFTER_MS - 1);
      synth.play('impact');
      vi.advanceTimersByTime(REST_AFTER_MS - 1);
      expect(context.state).toBe('running');
      vi.advanceTimersByTime(1);
      expect(context.state).toBe('suspended');
      time = 10_000;
      synth.play('launch');
      expect(context.state).toBe('running');
      synth.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
