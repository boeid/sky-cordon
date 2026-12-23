/** Which range rings and radar fans to draw. No Cesium import. */
import { sectorOf } from '../../game';
import type { Catalog, DefenceState, FanNumber, LonLat, Scenario } from '../../game';

export type RingRole = 'sensor' | 'weapon' | 'min' | 'max';

/**
 * 'on': the radar looks here. 'watch': the same, drawn lightly because nobody asked about the unit.
 * 'off': it does not look here now (the other fan, either fan during a change, a destroyed unit).
 */
export type FanLook = 'on' | 'watch' | 'off';

export interface RingSpec {
  id: string;
  center: LonLat;
  radiusM: number;
  role: RingRole;
  selected: boolean;
  /** Set for a sensor that only sees a fan: the ring is then the outline of that fan. */
  fan?: { facingDeg: number; sectorDeg: number; number: FanNumber; look: FanLook };
}

/** What a run says about a defence's fans. */
export type FanNow = Pick<DefenceState, 'id' | 'fan' | 'switching' | 'alive'>;

export interface RunFans {
  defences: readonly FanNow[];
  /** Show where every living unit looks, selected or not. */
  watch: boolean;
}

/** Changes exactly when a run has changed something about how fans are drawn. */
export function fanKey(defences: readonly FanNow[]): string {
  return defences
    .map((d) => (d.fan === null ? '' : `${d.id},${d.fan},${d.switching > 0 ? 1 : 0},${d.alive ? 1 : 0};`))
    .join('');
}

/** The bearing of the wedge at a unit's icon; null when it has no fan, or is changing and so looks nowhere. */
export function pointerDeg(
  scenario: Scenario,
  catalog: Catalog,
  defences: readonly FanNow[] | null,
  id: string,
): number | null {
  const unit = scenario.defences.find((d) => d.id === id);
  const spec = unit && catalog.defences[unit.kind];
  if (!unit || !spec) return null;
  const now = defences?.find((d) => d.id === id);
  if (now && now.switching > 0) return null;
  return sectorOf(spec, unit, now?.fan ?? unit.fan ?? 1)?.facingDeg ?? null;
}

/** Beyond this a ground circle stops making sense on a globe. */
export const MAX_RING_M = 9_000_000;

export function ringSpecs(
  scenario: Scenario,
  catalog: Catalog,
  selectedId: string | null,
  ranges: 'selected' | 'all',
  run: RunFans | null = null,
): RingSpec[] {
  const rings: RingSpec[] = [];
  const wanted = (id: string): boolean => ranges === 'all' || id === selectedId;
  const add = (id: string, center: LonLat, radiusKm: number, role: RingRole, fan: RingSpec['fan'] | null = null): void => {
    const radiusM = Math.min(radiusKm * 1000, MAX_RING_M);
    if (radiusM >= 1) rings.push({ id, center, radiusM, role, selected: id === selectedId, ...(fan ? { fan } : {}) });
  };
  for (const d of scenario.defences) {
    const spec = catalog.defences[d.kind];
    if (!spec) continue;
    const asked = wanted(d.id);
    const now = run?.defences.find((x) => x.id === d.id);
    const on = now?.fan ?? d.fan ?? 1;
    const fan = (number: FanNumber, look: FanLook): RingSpec['fan'] | null => {
      const sector = sectorOf(spec, d, number);
      return sector && { ...sector, number, look };
    };
    if (sectorOf(spec, d)) {
      const alive = now?.alive ?? true;
      const looking = alive && !((now?.switching ?? 0) > 0);
      if (asked) {
        add(d.id, d.pos, spec.sensorKm, 'sensor', fan(on, looking ? 'on' : 'off'));
        add(d.id, d.pos, spec.sensorKm, 'sensor', fan(on === 1 ? 2 : 1, 'off'));
      } else if (run?.watch && alive) {
        add(d.id, d.pos, spec.sensorKm, 'sensor', fan(on, looking ? 'watch' : 'off'));
      }
    } else if (asked) {
      add(d.id, d.pos, spec.sensorKm, 'sensor');
    }
    if (asked && spec.weapon) add(d.id, d.pos, spec.weapon.rangeKm, 'weapon');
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
      const fan = r.fan ? `,${r.fan.facingDeg},${r.fan.sectorDeg},${r.fan.number},${r.fan.look}` : '';
      return `${r.id},${r.center.lon},${r.center.lat},${r.radiusM},${r.role},${r.selected ? 1 : 0}${fan}`;
    })
    .join(';');
}
