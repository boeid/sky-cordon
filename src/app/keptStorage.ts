/** Storage that has what was written also when the app is killed a moment later. */
import type { StorageLike } from '../state/types';

/** When localStorage was last written to. It reaches the disk together with the values. */
const STAMP_KEY = 'skycordon.stamp';
/** The game does not start later than this because the journal is slow. */
const OPEN_LIMIT_MS = 2000;

export interface Write {
  /** Later writes have higher ones. */
  readonly stamp: number;
  /** Null for a value that was removed. */
  readonly value: string | null;
}

/** A second place for every write, which has it on the disk within moments. */
export interface Journal {
  /** The last write of each key, as it was at the start. */
  readonly writes: ReadonlyMap<string, Write>;
  /** Does not wait. May throw. */
  put(key: string, write: Write): void;
}

/**
 * `local`, with every write also put into the journal. A browser holds back what is written to
 * localStorage, for up to a minute when there is much of it, and loses it when the app's process
 * is killed before that, which is what swiping the app away does. What localStorage has missed is
 * put back here, at the start.
 */
export async function keptStorage(
  local: StorageLike,
  open: () => Promise<Journal> = openJournal,
  now: () => number = Date.now,
): Promise<StorageLike> {
  if (local.temporary) return local;
  const lastStamp = (): number => Number(local.getItem(STAMP_KEY)) || 0;
  let put: Journal['put'] | null = null;
  try {
    const journal = await within(OPEN_LIMIT_MS, open());
    ({ put } = journal);
    restore(local, journal.writes, lastStamp());
  } catch {
    // Without a journal, or with no room for all of it, localStorage alone has to do.
  }
  const note = (key: string, value: string | null): void => {
    try {
      // By the clock, so that a write made while there was no journal counts as newer than what is in
      // it, and always above the last one, also when the clock was put back.
      const stamp = Math.max(lastStamp() + 1, now());
      local.setItem(STAMP_KEY, String(stamp));
      put?.(key, { stamp, value });
    } catch {
      // localStorage has it.
    }
  };
  return {
    getItem: (key) => local.getItem(key),
    setItem(key, value) {
      local.setItem(key, value);
      note(key, value);
    },
    removeItem(key) {
      local.removeItem(key);
      note(key, null);
    },
  };
}

/** Makes the writes that are newer than `had` once more, in their order. */
function restore(local: StorageLike, writes: Journal['writes'], had: number): void {
  const missed = [...writes].filter(([, write]) => write.stamp > had).sort(([, a], [, b]) => a.stamp - b.stamp);
  for (const [key, { stamp, value }] of missed) {
    if (value === null) local.removeItem(key);
    else local.setItem(key, value);
    local.setItem(STAMP_KEY, String(stamp));
  }
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The journal did not open in time')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const WRITES = 'writes';

/** The journal in IndexedDB. */
async function openJournal(): Promise<Journal> {
  const opening = indexedDB.open('skycordon', 1);
  opening.onupgradeneeded = () => void opening.result.createObjectStore(WRITES);
  const db = await done(opening);
  const store = db.transaction(WRITES).objectStore(WRITES);
  const [keys, writes] = await Promise.all([done(store.getAllKeys()), done<Write[]>(store.getAll())]);
  return {
    writes: new Map(keys.map((key, i) => [String(key), writes[i] as Write])),
    put(key, write) {
      const transaction = db.transaction(WRITES, 'readwrite');
      transaction.objectStore(WRITES).put(write, key);
      // Now, not once this page finds the time to hear that the write was taken.
      transaction.commit();
    },
  };
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
  });
}
