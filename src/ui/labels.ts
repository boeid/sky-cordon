/** Names for units, threats and camera modes. Pure. */
import type { Catalog, Scenario, ThreatKind } from '../game';
import { isFlying } from '../state/types';
import type { CameraMode, Phase, Selection, UnitGroup, UnitKind } from '../state/types';

export const THREAT_NAMES: Readonly<Record<ThreatKind, string>> = {
  ballistic: 'Ballistic missile',
  cruise: 'Cruise missile',
  drone: 'Drone',
  rocket: 'Rocket',
};

export const THREAT_SHORT: Readonly<Record<ThreatKind, string>> = {
  ballistic: 'Ballistic',
  cruise: 'Cruise',
  drone: 'Drone',
  rocket: 'Rocket',
};

export const THREAT_KINDS: readonly ThreatKind[] = ['ballistic', 'cruise', 'drone', 'rocket'];

/** The display name of a kind, as the player may have edited it. */
export function kindName(catalog: Catalog, group: UnitGroup, kind: UnitKind): string {
  const table = group === 'site' ? catalog.sites : group === 'defence' ? catalog.defences : catalog.launchers;
  return (table as Readonly<Record<string, { name: string }>>)[kind]?.name ?? kind;
}

/**
 * What to call one placed unit: its own name if it has one, else the name of its
 * kind, numbered when there is more than one of the kind.
 */
export function unitLabel(scenario: Scenario, catalog: Catalog, id: string): string {
  const groups = [
    ['site', scenario.sites],
    ['defence', scenario.defences],
    ['launcher', scenario.launchers],
  ] as const;
  for (const [group, list] of groups) {
    const unit = list.find((u) => u.id === id);
    if (!unit) continue;
    if ('name' in unit && unit.name) return unit.name;
    const same = list.filter((u) => u.kind === unit.kind);
    const name = kindName(catalog, group, unit.kind);
    return same.length > 1 ? `${name} ${same.indexOf(unit) + 1}` : name;
  }
  return 'Unknown';
}

export const CAMERA_MODES: readonly CameraMode[] = ['free', 'follow', 'topDown', 'unitView'];

export const CAMERA_NAMES: Readonly<Record<CameraMode, string>> = {
  free: 'Free',
  follow: 'Follow',
  topDown: 'Top down',
  unitView: 'Unit view',
};

/** Follow needs a threat or an interceptor; unit view needs something selected. */
export function cameraAvailability(phase: Phase, selection: Selection): Record<CameraMode, boolean> {
  return {
    free: true,
    follow: phase !== 'plan' && isFlying(selection),
    topDown: true,
    unitView: selection !== null,
  };
}

/** The next usable mode after `current`, in cycling order. */
export function nextCameraMode(current: CameraMode, available: Readonly<Record<CameraMode, boolean>>): CameraMode {
  const from = CAMERA_MODES.indexOf(current);
  for (let step = 1; step <= CAMERA_MODES.length; step++) {
    const mode = CAMERA_MODES[(from + step) % CAMERA_MODES.length] as CameraMode;
    if (available[mode]) return mode;
  }
  return 'free';
}
