import type { StorageLike } from '../state/types';

/** Storage that lasts as long as the page. */
export function memoryStorage(): StorageLike {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/**
 * The browser's localStorage, or storage in memory where that is switched off
 * (merely reading `window.localStorage` can throw).
 */
export function safeStorage(
  open: () => StorageLike & { readonly length?: number } = () => window.localStorage,
): StorageLike {
  let storage: ReturnType<typeof open> | null = null;
  try {
    storage = open();
    const probe = 'skycordon.probe';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    // Full, but it can be read: the player's plans are in there.
    if (storage?.length) return storage;
    // The game is told, so that it can tell the player that nothing will be kept.
    return { ...memoryStorage(), temporary: true };
  }
}
