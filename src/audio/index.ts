/** Connects the synthesiser to the game: UI taps and what happens in a run. */
import type { SimEvent } from '../game';
import type { Store } from '../state/types';
import { createSynth } from './synth';
import type { SoundName, Synth } from './synth';

export { MIN_GAP_MS, createSynth } from './synth';
export type { SoundName, Synth, SynthOptions } from './synth';

/** Which sounds a batch of events calls for, each at most once. */
export function soundsFor(events: readonly Pick<SimEvent, 'type'>[]): SoundName[] {
  const names = new Set<SoundName>();
  for (const event of events) {
    if (event.type === 'launch') names.add('launch');
    else if (event.type === 'intercept') names.add('intercept');
    else if (event.type === 'impact') names.add('impact');
  }
  return [...names];
}

/**
 * Plays the game's sounds; `ui` is where button taps are listened for. The first
 * tap or key press anywhere unlocks audio. Returns a function that disconnects.
 */
export function connectSound(store: Pick<Store, 'settings' | 'onEvents'>, ui: HTMLElement, synth?: Synth): () => void {
  const player = synth ?? createSynth({ enabled: () => store.settings.peek().sound });
  const unlock = (): void => player.unlock();
  const tap = (event: Event): void => {
    const button = (event.target as Element | null)?.closest?.('button');
    if (!button || button.disabled) return;
    player.unlock();
    player.play('blip');
  };
  const visibility = (): void => {
    if (document.hidden) player.suspend();
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('pointerup', unlock, true);
  window.addEventListener('keydown', unlock, true);
  document.addEventListener('visibilitychange', visibility);
  ui.addEventListener('click', tap, true);
  const stopEvents = store.onEvents((events) => {
    for (const name of soundsFor(events)) player.play(name);
  });
  return () => {
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('pointerup', unlock, true);
    window.removeEventListener('keydown', unlock, true);
    document.removeEventListener('visibilitychange', visibility);
    ui.removeEventListener('click', tap, true);
    stopEvents();
    player.close();
  };
}
