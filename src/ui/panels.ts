/** Which of the two side panels is up, and which is only the small button that opens it. Pure. */
import type { Selection, Settings } from '../state/types';

export type PanelLook = 'open' | 'small' | null;

export interface PanelsNow {
  selection: Selection | null;
  /**
   * The selection whose page "Units" put aside, as there is room for one panel only. That is not
   * the player making the page small: the next selection has its page again.
   */
  aside: Selection | null;
  /** Whether a page, or the units, can be on the screen at all. */
  pageAllowed: boolean;
  unitsAllowed: boolean;
}

/** `choices` are the player's: only their own taps on a panel's buttons change them. */
export function sidePanels(
  choices: Pick<Settings, 'inspectorOpen' | 'paletteOpen'>,
  { selection, aside, pageAllowed, unitsAllowed }: PanelsNow,
): { page: PanelLook; units: PanelLook } {
  let page: PanelLook = null;
  if (selection && pageAllowed) page = choices.inspectorOpen && selection !== aside ? 'open' : 'small';
  let units: PanelLook = null;
  if (unitsAllowed) units = choices.paletteOpen && page !== 'open' ? 'open' : 'small';
  return { page, units };
}
