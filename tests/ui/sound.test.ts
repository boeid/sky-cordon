import { describe, expect, it } from 'vitest';

import { createSynth, soundsFor } from '../../src/audio';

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
});
