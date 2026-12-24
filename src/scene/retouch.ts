/**
 * Prepares the streamed pictures for the globe: an even sea, no haze off the coasts, and
 * deserts in their own colours. This is work for every pixel of every picture, so it is done in
 * a worker, where it cannot make the map stutter.
 */
import { readPixels, toGlobePicture } from '../terrain/browserPixelLoader';
import { evenSea } from '../terrain/imageryPixels';
import { RegionTone, type LayerLook, type TileIndex } from '../terrain/regionTone';

export type ToWorker =
  | { readonly type: 'start'; readonly toneMap: Blob | null; readonly look: LayerLook }
  | { readonly type: 'picture'; readonly id: number; readonly picture: Blob; readonly tile: TileIndex };

export type FromWorker =
  | { readonly type: 'ready' }
  | { readonly type: 'done'; readonly id: number; readonly picture: ImageBitmap }
  | { readonly type: 'failed'; readonly id: number; readonly message: string };

/** Null when there is no map or it cannot be used: then deserts and haze are shown as they come. */
export async function readToneMap(toneMap: Blob | null, look: LayerLook): Promise<RegionTone | null> {
  if (!toneMap) return null;
  try {
    return new RegionTone(await readPixels(toneMap), look);
  } catch (error) {
    console.warn('The streamed imagery keeps its own colours:', error);
    return null;
  }
}

export async function retouch(picture: Blob, tile: TileIndex, tone: RegionTone | null): Promise<ImageBitmap> {
  const image = await readPixels(picture);
  evenSea(image.data, image.width, image.height);
  tone?.repair(image.data, image.width, image.height, tile);
  return toGlobePicture(image);
}
