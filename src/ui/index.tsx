/** The overlay UI. It talks to the rest of the game through the store's signals and actions only. */
import { render } from 'preact';

import type { Store } from '../state/types';
import '../styles/ui.css';
import { App } from './App';
import type { UiExtras } from './types';

export { loadPlaces } from './places';
export type { PlaceRow, TheaterLink, UiExtras } from './types';

/**
 * Puts the UI into `container` (which should let pointer events through, as `#ui`
 * does) without touching what else is in it. Calling it again for the same
 * container updates the extras. Returns a function that removes the UI.
 */
export function mountGameUi(container: HTMLElement, store: Store, extras: UiExtras): () => void {
  let host = container.querySelector<HTMLElement>(':scope > .sc-host');
  if (!host) {
    host = document.createElement('div');
    host.className = 'sc-host';
    container.appendChild(host);
  }
  const mounted = host;
  render(<App store={store} extras={extras} />, mounted);
  return () => {
    render(null, mounted);
    mounted.remove();
  };
}
