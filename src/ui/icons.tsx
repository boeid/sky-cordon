/** Units as they look on the map, and small inline icons on a 24 x 24 grid in the current colour. */
import type { ComponentChildren } from 'preact';

import type { ThreatKind } from '../game';
import { iconKey } from '../scene/game/iconKeys';
import type { IconId } from '../scene/game/iconKeys';
import { makeIcon } from '../scene/game/icons';
import type { UnitKind } from '../state/types';

function Svg({ children, size = 22 }: { children: ComponentChildren; size?: number | undefined }) {
  return (
    <svg
      class="sc-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const SITE_KINDS: readonly string[] = ['city', 'airfield', 'power', 'harbour', 'refinery'];
const THREAT_KINDS: readonly string[] = ['ballistic', 'cruise', 'drone', 'rocket'];

const pictures = new Map<string, string>();
/** The picture the map uses, as an image address. Drawn once. */
function picture(id: IconId): string {
  const key = iconKey(id);
  let url = pictures.get(key);
  if (url === undefined) {
    url = makeIcon(id).toDataURL();
    pictures.set(key, url);
  }
  return url;
}

function Picture({ id, size }: { id: IconId; size: number }) {
  return <img class="sc-icon" src={picture(id)} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}

/** A placed unit, exactly as it looks on the map. */
export function UnitIcon({ kind, size = 28 }: { kind: UnitKind; size?: number | undefined }) {
  const group = SITE_KINDS.includes(kind) ? 'site' : THREAT_KINDS.includes(kind) ? 'launcher' : 'defence';
  return <Picture id={{ type: 'unit', group, kind } as IconId} size={size} />;
}

/** Something flying, exactly as it looks on the map. */
export function ThreatIcon({ kind, size = 24 }: { kind: ThreatKind | 'interceptor'; size?: number | undefined }) {
  return <Picture id={{ type: 'flyer', kind }} size={size} />;
}

const PATHS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  play: 'M7 4.500v15L19.500 12z',
  pause: 'M8 5v14M16 5v14',
  skip: 'M5 5l10 7-10 7zM18.500 5v14',
  camera: 'M3 8h4l2-3h6l2 3h4v11H3zM12 16.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  star: 'M12 2.500l2.900 6 6.600.900-4.800 4.600 1.200 6.500-5.900-3.200-5.900 3.200 1.200-6.500L2.500 9.400l6.600-.900z',
  units: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  rewind: 'M11.500 6l-8 6 8 6zM20.500 6l-8 6 8 6z',
  action: 'M2.500 7l7 5-7 5zM17 4.500v4M17 15.500v4M12.500 12h2M19.500 12h2.500M13.500 8.500l1.500 1.500M20.500 8.500 19 10M13.500 15.500 15 14M20.500 15.500 19 14',
  working: 'M12 3.500a8.500 8.500 0 1 0 8.500 8.500',
  down: 'M6 9l6 6 6-6',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4',
  swap: 'M4 8h15l-4-4M20 16H5l4 4',
  save: 'M4 4h12l4 4v12H4zM8 4v5h7V4M7 20v-6h10v6',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size, filled = false }: { name: IconName; size?: number | undefined; filled?: boolean }) {
  return (
    <Svg size={size}>
      <path d={PATHS[name]} fill={filled ? 'currentColor' : 'none'} />
    </Svg>
  );
}
