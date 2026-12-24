/** Which icon is which, and a cache so that each is drawn once. No DOM. */
import type { DefenceKind, SiteKind, ThreatKind } from '../../game';

/** A battery's launcher, also with nothing left on it, and of the selected battery. */
export type StandMark = 'stand' | 'standEmpty' | 'standChosen' | 'standChosenEmpty';
export type MarkName = StandMark | 'highlight' | 'facing' | 'reticle' | 'flash' | 'burst' | 'puff' | 'smoke' | 'scorch';

export type IconId =
  | { type: 'unit'; group: 'site'; kind: SiteKind; dead?: boolean }
  | { type: 'unit'; group: 'defence'; kind: DefenceKind; dead?: boolean }
  | { type: 'unit'; group: 'launcher'; kind: ThreatKind; dead?: boolean }
  | { type: 'flyer'; kind: ThreatKind | 'interceptor' }
  | { type: 'mark'; mark: MarkName };

/** Also the id under which Cesium keeps the image in its texture atlas. */
export function iconKey(id: IconId): string {
  switch (id.type) {
    case 'unit':
      return `sc:unit:${id.group}:${id.kind}${id.dead ? ':dead' : ''}`;
    case 'flyer':
      return `sc:flyer:${id.kind}`;
    case 'mark':
      return `sc:mark:${id.mark}`;
  }
}

/** Size on screen in CSS px. */
export function iconSize(id: IconId): number {
  if (id.type === 'unit') return id.group === 'site' ? 32 : 28;
  if (id.type === 'flyer') return id.kind === 'interceptor' ? 20 : 28;
  if (id.mark === 'reticle') return 54;
  // Its wedge lies outside the unit's icon and the selection ring.
  if (id.mark === 'facing') return 60;
  // A battery's launcher: a detail next to the units.
  if (id.mark === 'stand' || id.mark === 'standEmpty') return 16;
  // The same symbol, with room for a line around it.
  if (id.mark === 'standChosen' || id.mark === 'standChosenEmpty') return 21;
  return id.mark === 'highlight' ? 46 : 32;
}

export class IconCache<T> {
  private readonly images = new Map<string, T>();

  constructor(private readonly make: (id: IconId) => T) {}

  get size(): number {
    return this.images.size;
  }

  get(id: IconId): { key: string; image: T; size: number } {
    const key = iconKey(id);
    let image = this.images.get(key);
    if (image === undefined) {
      image = this.make(id);
      this.images.set(key, image);
    }
    return { key, image, size: iconSize(id) };
  }
}
