/** Hands the streamed pictures to the worker that retouches them, or does it here if there is none. */
import type { LayerLook, TileIndex } from '../terrain/regionTone';
import { readToneMap, retouch, type FromWorker, type ToWorker } from './retouch';

/** A worker that has not started by then is given up. Without a limit a phone on which it never does would get no sharp map. */
export const START_LIMIT_MS = 8000;
/**
 * One that leaves pictures waiting without a single answer for this many looks in a row is given up
 * too. Looks and not time: a phone that was put away stops both sides, and the clock runs on.
 */
export const LOOK_MS = 5000;
export const SILENT_LOOKS = 4;

/** The part of Worker that is used. */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface RetoucherParts {
  /** May throw. */
  startWorker(): WorkerLike;
  /** The map of the regions to repair. It ships with the game; if it cannot be read, nothing is repaired. */
  toneMap(): Promise<Blob>;
  readonly look: LayerLook;
  /** Runs `run` after `ms`, unless the returned function is called first. */
  schedule(run: () => void, ms: number): () => void;
  /** Makes the function that retouches on this thread. */
  here?(toneMap: Blob | null, look: LayerLook): Retouch;
}

type Retouch = (picture: Blob, tile: TileIndex) => Promise<ImageBitmap>;

export interface Retoucher {
  /** Settles once pictures can be handed in. Never rejects. */
  readonly ready: Promise<void>;
  readonly retouch: Retouch;
}

interface Waiting {
  readonly picture: Blob;
  readonly tile: TileIndex;
  resolve(picture: ImageBitmap): void;
  reject(error: Error): void;
}

export function createRetoucher(parts: RetoucherParts): Retoucher {
  const { look } = parts;
  const waiting = new Map<number, Waiting>();
  let worker: WorkerLike | null = null;
  let nextId = 0;
  let silentLooks = 0;
  let cancelLook: (() => void) | null = null;
  let cancelLimit = (): void => undefined;
  let isReady = (): void => undefined;
  const ready = new Promise<void>((resolve) => (isReady = resolve));

  const toneMap = parts.toneMap().catch((error: unknown) => {
    console.warn('The streamed imagery keeps its own colours:', error);
    return null;
  });
  let hereReady: Promise<Retouch> | undefined;
  const here: Retouch = async (picture, tile) => {
    hereReady ??= toneMap.then((map) => (parts.here ?? retouchHere)(map, look));
    return (await hereReady)(picture, tile);
  };

  function giveUp(reason: string): void {
    console.warn('Map pictures are prepared without a worker:', reason);
    cancelLimit();
    cancelLook?.();
    cancelLook = null;
    if (worker) {
      worker.onmessage = worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    isReady();
    const left = [...waiting.values()];
    waiting.clear();
    for (const { picture, tile, resolve, reject } of left) here(picture, tile).then(resolve, reject);
  }

  /** Looks at a worker that has pictures to do until it has none: it might end without a word. */
  function watch(): void {
    cancelLook ??= parts.schedule(() => {
      cancelLook = null;
      if (!worker || waiting.size === 0) return;
      if (++silentLooks >= SILENT_LOOKS) giveUp('it does not answer');
      else watch();
    }, LOOK_MS);
  }

  function hear(data: FromWorker): void {
    if (data.type === 'ready') {
      cancelLimit();
      isReady();
      return;
    }
    silentLooks = 0;
    const one = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.type === 'done') one?.resolve(data.picture);
    else one?.reject(new Error(data.message));
  }

  void toneMap.then((map) => {
    cancelLimit = parts.schedule(() => giveUp('it did not start'), START_LIMIT_MS);
    try {
      worker = parts.startWorker();
      worker.onerror = (event) => giveUp(event.message || 'it broke down');
      worker.onmessage = ({ data }) => hear(data);
      worker.postMessage({ type: 'start', toneMap: map, look });
    } catch (error) {
      giveUp(String(error));
    }
  });

  return {
    ready,
    retouch(picture, tile) {
      const to = worker;
      if (!to) return here(picture, tile);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { picture, tile, resolve, reject });
        to.postMessage({ type: 'picture', id, picture, tile });
        // Counted from the first picture of a batch: before it there was nothing to answer.
        if (waiting.size === 1) silentLooks = 0;
        watch();
      });
    },
  };
}

function retouchHere(toneMap: Blob | null, look: LayerLook): Retouch {
  const tone = readToneMap(toneMap, look);
  return async (picture, tile) => retouch(picture, tile, await tone);
}
