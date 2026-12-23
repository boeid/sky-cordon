/**
 * The Android back button or back gesture. The app's native shell calls
 * `window.__skyOnBack()` and closes the app only when the answer is exactly false.
 */

import type { Store } from '../state/types';

/** A second press within this time at the root leaves the app. */
export const EXIT_WINDOW_MS = 2500;

/** What can be open, topmost first. */
export interface Layers {
  editor: boolean;
  menu: boolean;
  tool: boolean;
  timeline: boolean;
  selection: boolean;
}

const LAYER_ORDER: readonly (keyof Layers)[] = ['editor', 'menu', 'tool', 'timeline', 'selection'];

/** The one thing that back closes now, or null when nothing is open. */
export function topLayer(open: Readonly<Layers>): keyof Layers | null {
  return LAYER_ORDER.find((layer) => open[layer]) ?? null;
}

/** The panels the overlay keeps to itself, and how to close each. */
export interface OverlayLayers {
  editor: boolean;
  menu: boolean;
  timeline: boolean;
  closeEditor(): void;
  closeMenu(): void;
  closeTimeline(): void;
}

/**
 * Closes the topmost of the overlay's panels, the armed tool (placing, moving,
 * picking a target, pointing a radar) or the selection. False when nothing was open.
 */
export function closeTopLayer(
  store: Pick<Store, 'phase' | 'tool' | 'selection' | 'setTool' | 'select'>,
  ui: OverlayLayers,
): boolean {
  const layer = topLayer({
    editor: ui.editor,
    menu: ui.menu,
    tool: store.tool.peek().type !== 'none',
    timeline: ui.timeline && store.phase.peek() === 'run',
    selection: store.selection.peek() !== null,
  });
  if (layer === 'editor') ui.closeEditor();
  else if (layer === 'menu') ui.closeMenu();
  else if (layer === 'tool') store.setTool({ type: 'none' });
  else if (layer === 'timeline') ui.closeTimeline();
  else if (layer === 'selection') store.select(null);
  return layer !== null;
}

export interface BackSteps {
  /** Closes the topmost open panel or active tool. False when nothing was open. */
  closeTop(): boolean;
  /** Tells the player that one more press leaves. */
  warn(): void;
  /** Milliseconds, from any steady clock. */
  now(): number;
}

/**
 * Back closes one thing at a time. With nothing open the first press only
 * warns, so an accidental edge swipe while turning the globe cannot throw a
 * running game away.
 */
export function backHandler(steps: BackSteps): () => boolean {
  let warnedAt = Number.NEGATIVE_INFINITY;
  return () => {
    if (steps.closeTop()) {
      warnedAt = Number.NEGATIVE_INFINITY;
      return true;
    }
    const now = steps.now();
    if (now - warnedAt <= EXIT_WINDOW_MS) return false;
    warnedAt = now;
    steps.warn();
    return true;
  };
}

export type BackWindow = Window & { __skyOnBack?: () => boolean };
