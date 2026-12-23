/**
 * Browser implementation of the terrarium `PixelLoader`: fetch an image and
 * read back its exact 8-bit RGBA pixels.
 *
 * Exactness matters because the pixels encode heights. Elevation PNGs are
 * opaque, so canvas alpha premultiplication does not alter them, and colour
 * space conversion is switched off when decoding.
 */

import { HttpStatusError, type PixelLoader, type RgbaPixels } from './terrarium';

const DEFAULT_TIMEOUT_MS = 20_000;

let scratchCanvas: OffscreenCanvas | undefined;
let scratchContext: OffscreenCanvasRenderingContext2D | undefined;

function scratchContextFor(width: number, height: number): OffscreenCanvasRenderingContext2D {
  if (!scratchCanvas || !scratchContext) {
    scratchCanvas = new OffscreenCanvas(width, height);
    const context = scratchCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('2D canvas context is not available');
    }
    scratchContext = context;
  } else if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  return scratchContext;
}

/** Creates a pixel loader. Relative URLs resolve against the page, as with any fetch. */
export function createBrowserPixelLoader(timeoutMs = DEFAULT_TIMEOUT_MS): PixelLoader {
  return async (url, signal): Promise<RgbaPixels> => {
    // Aborts on the time limit or when the caller gives up, whichever comes first.
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) {
      abort();
    }
    let blob: Blob;
    try {
      const response = await fetch(url, { mode: 'cors', credentials: 'omit', signal: controller.signal });
      if (!response.ok) {
        throw new HttpStatusError(response.status, url);
      }
      blob = await response.blob();
    } finally {
      clearTimeout(timer);
    }
    const bitmap = await createImageBitmap(blob, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    try {
      // Draw and read back synchronously, so the shared scratch canvas is never used by two tiles at once.
      const context = scratchContextFor(bitmap.width, bitmap.height);
      context.globalCompositeOperation = 'copy';
      context.drawImage(bitmap, 0, 0);
      const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
      return { width: image.width, height: image.height, data: image.data };
    } finally {
      bitmap.close();
    }
  };
}
