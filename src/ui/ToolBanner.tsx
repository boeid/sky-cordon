/** Says what the armed tool will do with the next tap on the map. */
import type { Store, Tool } from '../state/types';
import { kindName, unitLabel } from './labels';

export function toolMessage(store: Pick<Store, 'scenario' | 'catalog'>, tool: Tool): string | null {
  switch (tool.type) {
    case 'place':
      return `Tap the map to place ${kindName(store.catalog.value, tool.group, tool.kind)}`;
    case 'move':
      return `Tap the map to move ${unitLabel(store.scenario.value, store.catalog.value, tool.id)}`;
    case 'pickTarget':
      return 'Tap a Blue site or unit';
    case 'face': {
      const fan = store.scenario.value.defences.find((d) => d.id === tool.id)?.fan ?? 1;
      return `Tap the map where fan ${fan} should point`;
    }
    case 'none':
      return null;
  }
}

export function ToolBanner({ store }: { store: Store }) {
  const tool = store.tool.value;
  const message = toolMessage(store, tool);
  if (message === null) return null;
  return (
    <div class="sc-banner sc-panel" role="status">
      <span>{message}</span>
      <button
        type="button"
        class="sc-btn sc-primary"
        onClick={() => {
          // Finished placing: leave the map clear. The other tools go back to what was open.
          if (tool.type === 'place') store.select(null);
          store.setTool({ type: 'none' });
        }}
      >
        {tool.type === 'place' ? 'Done' : 'Cancel'}
      </button>
    </div>
  );
}
