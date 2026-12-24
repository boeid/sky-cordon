/** Hands the streamed pictures to the worker that retouches them, or does it here if there is none. */
import type { LayerLook, TileIndex } from '../terrain/regionTone';
import { readToneMap, retouch, type FromWorker, type ToWorker } from './retouch';

/** A worker that has not started by then is given up. Without a limit a phone on which it never does would get no sharp map. */
export const START_LIMIT_MS = 8000;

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

  const toneMap = parts.toneMap().catch((error: unknown) => {
    console.warn('The streamed imagery keeps its own colours:', error);
    return null;
  });
  let hereReady: Promise<Retouch> | undefined;
  const here: Retouch = async (picture, tile) => {
    hereReady ??= toneMap.then((map) => (parts.here ?? retouchHere)(map, look));
    return (await hereReady)(picture, tile);
  };

  const ready = toneMap.then(
    (map) =>
      new Promise<void>((isReady) => {
        const giveUp = (reason: string): void => {
          cancelLimit();
          console.warn('Map pictures are prepared without a worker:', reason);
          if (worker) {
            worker.onmessage = worker.onerror = null;
            worker.terminate();
            worker = null;
          }
          isReady();
          const left = [...waiting.values()];
          waiting.clear();
          for (const { picture, tile, resolve, reject } of left) here(picture, tile).then(resolve, reject);
        };
        const cancelLimit = parts.schedule(() => giveUp('it did not start'), START_LIMIT_MS);
        try {
          worker = parts.startWorker();
          worker.onerror = (event) => giveUp(event.message || 'it broke down');
          worker.onmessage = ({ data }) => {
            if (data.type === 'ready') {
              cancelLimit();
              isReady();
              return;
            }
            const one = waiting.get(data.id);
            waiting.delete(data.id);
            if (data.type === 'done') one?.resolve(data.picture);
            else one?.reject(new Error(data.message));
          };
          worker.postMessage({ type: 'start', toneMap: map, look });
        } catch (error) {
          giveUp(String(error));
        }
      }),
  );

  return {
    ready,
    retouch(picture, tile) {
      const to = worker;
      if (!to) return here(picture, tile);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { picture, tile, resolve, reject });
        to.postMessage({ type: 'picture', id, picture, tile });
      });
    },
  };
}

function retouchHere(toneMap: Blob | null, look: LayerLook): Retouch {
  const tone = readToneMap(toneMap, look);
  return async (picture, tile) => retouch(picture, tile, await tone);
}
