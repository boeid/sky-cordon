/** The worker side of `retoucher.ts`. */
import type { RegionTone } from '../terrain/regionTone';
import { readToneMap, retouch, type FromWorker, type ToWorker } from './retouch';

/** The part of a worker's own scope that is used (the DOM library describes a page's). */
const scope = self as unknown as {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
};

let tone: RegionTone | null = null;

scope.onmessage = async ({ data }) => {
  if (data.type === 'start') {
    tone = await readToneMap(data.toneMap, data.look);
    scope.postMessage({ type: 'ready' });
    return;
  }
  const { id } = data;
  try {
    const picture = await retouch(data.picture, data.tile, tone);
    scope.postMessage({ type: 'done', id, picture }, [picture]);
  } catch (error) {
    scope.postMessage({ type: 'failed', id, message: String(error) });
  }
};
