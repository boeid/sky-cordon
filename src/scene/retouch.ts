/**
 * Prepares the streamed pictures for the globe: an even sea, no haze off the coasts, and
 * deserts in their own colours. This is work for every pixel of every picture, so it is done in
 * a worker, where it cannot make the map stutter.
 */
import { evenSea } from '../terrain/imageryPixels';
import { RegionTone, type LayerLook, type TileIndex } from '../terrain/regionTone';

export type ToWorker =
  | { readonly type: 'start'; readonly toneMap: Blob | null; readonly look: LayerLook }
  | { readonly type: 'picture'; readonly id: number; readonly picture: Blob; readonly tile: TileIndex };

export type FromWorker =
  | { readonly type: 'ready' }
  | { readonly type: 'done'; readonly id: number; readonly picture: ImageBitmap }
  | { readonly type: 'failed'; readonly id: number; readonly message: string };

async function pixelsOf(picture: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(picture, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('2D canvas context is not available');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, width, height);
}

/** Null when there is no map or it cannot be used: then deserts and haze are shown as they come. */
export async function readToneMap(toneMap: Blob | null, look: LayerLook): Promise<RegionTone | null> {
  if (!toneMap) return null;
  try {
    return new RegionTone(await pixelsOf(toneMap), look);
  } catch (error) {
    console.warn('The streamed imagery keeps its own colours:', error);
    return null;
  }
}

export async function retouch(picture: Blob, tile: TileIndex, tone: RegionTone | null): Promise<ImageBitmap> {
  const image = await pixelsOf(picture);
  evenSea(image.data, image.width, image.height);
  tone?.repair(image.data, image.width, image.height, tile);
  // The graphics card wants the last row first, and an ImageBitmap cannot be turned over on its way there.
  return createImageBitmap(image, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}
