/** The name written under a placed unit. No Cesium import. */
import type { Catalog, Scenario } from '../../game';

export type UnitGroupName = 'site' | 'defence' | 'launcher';

/**
 * Every unit's label by id: its own name if it has one, else the name of its
 * kind, numbered when there is more than one of the kind.
 */
export function unitNames(scenario: Scenario, catalog: Catalog): Map<string, string> {
  const names = new Map<string, string>();
  const groups = [
    [scenario.sites, catalog.sites],
    [scenario.defences, catalog.defences],
    [scenario.launchers, catalog.launchers],
  ] as const;
  for (const [units, table] of groups) {
    const specs = table as Readonly<Record<string, { name: string } | undefined>>;
    const total = new Map<string, number>();
    for (const u of units) total.set(u.kind, (total.get(u.kind) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const u of units) {
      const nth = (seen.get(u.kind) ?? 0) + 1;
      seen.set(u.kind, nth);
      const own = 'name' in u ? u.name : undefined;
      const kind = specs[u.kind]?.name ?? u.kind;
      names.set(u.id, own || ((total.get(u.kind) ?? 0) > 1 ? `${kind} ${nth}` : kind));
    }
  }
  return names;
}
