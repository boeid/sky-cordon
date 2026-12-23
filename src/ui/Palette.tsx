/** The planning palette: what can be placed. */
import { Fragment } from 'preact';

import type { Catalog } from '../game';
import type { Store, UnitGroup, UnitKind } from '../state/types';
import { capabilityLine } from './capabilities';
import { Icon, UnitIcon } from './icons';

export type PaletteTab = 'site' | 'defence' | 'launcher';

const TABS: readonly { id: PaletteTab; text: string; side: string }[] = [
  { id: 'site', text: 'Sites', side: 'blue' },
  { id: 'defence', text: 'Blue', side: 'blue' },
  { id: 'launcher', text: 'Red', side: 'red' },
];

function entries(catalog: Catalog, group: UnitGroup): { kind: UnitKind; name: string; cost: number | null }[] {
  if (group === 'defence') {
    return Object.entries(catalog.defences).map(([kind, d]) => ({ kind: kind as UnitKind, name: d.name, cost: d.cost }));
  }
  const table = group === 'site' ? catalog.sites : catalog.launchers;
  return Object.entries(table).map(([kind, d]) => ({ kind: kind as UnitKind, name: d.name, cost: null }));
}

export function Palette({
  store,
  tab,
  onTab,
  onClose,
}: {
  store: Store;
  tab: PaletteTab;
  onTab: (tab: PaletteTab) => void;
  onClose: () => void;
}) {
  const catalog = store.catalog.value;
  const tool = store.tool.value;
  const spent = store.scenario.value.defences.reduce((sum, d) => sum + catalog.defences[d.kind].cost, 0);
  const side = tab === 'launcher' ? 'red' : 'blue';
  return (
    <section class={`sc-panel sc-palette sc-${side}`} aria-label="Units">
      <div class="sc-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === tab}
            class={`sc-btn sc-tab sc-${t.side}${t.id === tab ? ' sc-on' : ''}`}
            onClick={() => onTab(t.id)}
          >
            {t.text}
          </button>
        ))}
        <button type="button" class="sc-btn sc-icon-btn" aria-label="Hide the unit panel" onClick={onClose}>
          <Icon name="back" />
        </button>
      </div>
      <div class="sc-scroll">
        <div class="sc-entries">
          {entries(catalog, tab).map((e) => {
            const armed = tool.type === 'place' && tool.group === tab && tool.kind === e.kind;
            return (
              <button
                key={e.kind}
                type="button"
                class={`sc-btn sc-entry${armed ? ' sc-on' : ''}`}
                aria-pressed={armed}
                onClick={() => store.setTool(armed ? { type: 'none' } : { type: 'place', group: tab, kind: e.kind })}
              >
                <UnitIcon kind={e.kind} />
                <span class="sc-entry-name">{e.name}</span>
                <span class="sc-entry-can">
                  {/* Breaks only between the parts: a number stays with its unit. */}
                  {capabilityLine(catalog, tab, e.kind)
                    .split(', ')
                    .map((part, i, all) => (
                      <Fragment key={part}>
                        <span>{i < all.length - 1 ? `${part},` : part}</span>{' '}
                      </Fragment>
                    ))}
                </span>
                {e.cost !== null && <span class="sc-cost">cost {e.cost}</span>}
              </button>
            );
          })}
        </div>
        {tab === 'defence' && spent > 0 && <p class="sc-dim sc-note">Total cost placed: {spent}</p>}
      </div>
    </section>
  );
}
