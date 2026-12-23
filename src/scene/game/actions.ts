/** What a tap on the globe does, given the armed tool. No DOM, no Cesium. */
import { bearing } from '../../game';
import type { LonLat, Scenario } from '../../game';
import type { Selection, Tool, UnitGroup, UnitKind } from '../../state/types';

/** A thing a tap can hit. */
export type Hit = NonNullable<Selection>;

export type TapAction =
  | { type: 'place'; group: UnitGroup; kind: UnitKind; pos: LonLat }
  | { type: 'move'; id: string; pos: LonLat }
  /** Point the sensor fan of a defence at `pos`. */
  | { type: 'face'; id: string; pos: LonLat }
  | { type: 'order'; launcherId: string; targetId: string }
  | { type: 'select'; selection: Selection }
  /** The target picker stays armed; the player is reminded what to tap. */
  | { type: 'needTarget' }
  | { type: 'none' };

/** Which things a tap may hit under this tool: null when it goes to the ground. */
export function hitFilter(tool: Tool): ((hit: Hit) => boolean) | null {
  if (tool.type === 'place' || tool.type === 'move' || tool.type === 'face') return null;
  if (tool.type === 'pickTarget') return (hit) => hit.type === 'site' || hit.type === 'defence';
  return () => true;
}

/** `ground` is null for a tap on the sky. */
export function tapAction(tool: Tool, hit: Hit | null, ground: LonLat | null): TapAction {
  switch (tool.type) {
    case 'place':
      return ground ? { type: 'place', group: tool.group, kind: tool.kind, pos: ground } : { type: 'none' };
    case 'move':
      return ground ? { type: 'move', id: tool.id, pos: ground } : { type: 'none' };
    case 'face':
      return ground ? { type: 'face', id: tool.id, pos: ground } : { type: 'none' };
    case 'pickTarget':
      return hit && (hit.type === 'site' || hit.type === 'defence')
        ? { type: 'order', launcherId: tool.launcherId, targetId: String(hit.id) }
        : { type: 'needTarget' };
    case 'none':
      return { type: 'select', selection: hit };
  }
}

/** The compass bearing a defence has to face to look at `pos`; null when there is no such defence. */
export function facingTowards(scenario: Scenario, id: string, pos: LonLat): number | null {
  const unit = scenario.defences.find((d) => d.id === id);
  return unit ? bearing(unit.pos, pos) : null;
}
