/** Which range rings to draw. No Cesium import. */
import { sectorOf } from '../../game';
import type { Catalog, LonLat, Scenario } from '../../game';

export type RingRole = 'sensor' | 'weapon' | 'min' | 'max';

export interface RingSpec {
  id: string;
  center: LonLat;
  radiusM: number;
  role: RingRole;
  selected: boolean;
  /** Set for a sensor that only sees a fan: the ring is then the outline of that fan. */
  fan?: { facingDeg: number; sectorDeg: number };
}

/** Beyond this a ground circle stops making sense on a globe. */
export const MAX_RING_M = 9_000_000;

export function ringSpecs(
  scenario: Scenario,
  catalog: Catalog,
  selectedId: string | null,
  ranges: 'selected' | 'all',
): RingSpec[] {
  const rings: RingSpec[] = [];
  const wanted = (id: string): boolean => ranges === 'all' || id === selectedId;
  const add = (id: string, center: LonLat, radiusKm: number, role: RingRole, fan: RingSpec['fan'] | null = null): void => {
    const radiusM = Math.min(radiusKm * 1000, MAX_RING_M);
    if (radiusM >= 1) rings.push({ id, center, radiusM, role, selected: id === selectedId, ...(fan ? { fan } : {}) });
  };
  for (const d of scenario.defences) {
    const spec = catalog.defences[d.kind];
    if (!wanted(d.id) || !spec) continue;
    add(d.id, d.pos, spec.sensorKm, 'sensor', sectorOf(spec, d));
    if (spec.weapon) add(d.id, d.pos, spec.weapon.rangeKm, 'weapon');
  }
  for (const l of scenario.launchers) {
    const spec = catalog.launchers[l.kind];
    if (!wanted(l.id) || !spec) continue;
    add(l.id, l.pos, spec.minReachKm, 'min');
    add(l.id, l.pos, spec.maxReachKm, 'max');
  }
  return rings;
}

/** Two lists with the same key draw the same rings. */
export function ringKey(rings: readonly RingSpec[]): string {
  return rings
    .map((r) => {
      const fan = r.fan ? `,${r.fan.facingDeg},${r.fan.sectorDeg}` : '';
      return `${r.id},${r.center.lon},${r.center.lat},${r.radiusM},${r.role},${r.selected ? 1 : 0}${fan}`;
    })
    .join(';');
}
