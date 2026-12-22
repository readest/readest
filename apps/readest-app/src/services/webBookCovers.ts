import type { Book } from '@/types/book';
import { getCoverFilename } from '@/utils/book';
import { createSerialRunner } from '@/utils/concurrency';
import { getImageMimeType, getImageSize } from '@/utils/image';
import { LRUCache } from '@/utils/lru';
import { getInitializedAppService } from './environment';

// Keep the last few rows of small covers for a scroll back. Keyed by the cover
// hash, so a replaced cover is read again while a status save reuses the read.
type CoverBook = Pick<Book, 'hash' | 'coverHash'>;
const covers = new LRUCache<string, Promise<File | null>>(96);

// Large scans alias when the browser samples them directly at shelf size.
// Decode one at a time and keep the original for the full cover viewer.
const resize = createSerialRunner();

// An animated PNG must declare acTL before the first image data chunk.
// Leave the original alone if the header does not fit in the sample.
function isStaticCover(bytes: Uint8Array) {
  const type = getImageMimeType(bytes);
  if (type === 'image/webp') {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    return chunk !== 'VP8X' || (bytes.length >= 30 && !(bytes[20]! & 2));
  }
  if (type !== 'image/png') return type === 'image/jpeg';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 8; i + 8 <= bytes.length; i += view.getUint32(i) + 12) {
    const chunk = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    if (chunk === 'acTL') return false;
    if (chunk === 'IDAT') return true;
  }
  return false;
}

async function comicThumbnail(file: File) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined')
    return file;
  const bytes = new Uint8Array(await file.slice(0, 16384).arrayBuffer());
  if (!isStaticCover(bytes)) return file;
  const size = getImageSize(bytes);
  if (!size || Math.max(size.width, size.height) <= 512) return file;
  return resize(async () => {
    const bitmap = await createImageBitmap(file, {
      ...(size.width > size.height ? { resizeWidth: 512 } : { resizeHeight: 512 }),
      resizeQuality: 'high',
    });
    try {
      if (Math.max(bitmap.width, bitmap.height) > 512) return file;
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('bitmaprenderer');
      if (!context) return file;
      context.transferFromImageBitmap(bitmap);
      return new File([await canvas.convertToBlob()], file.name, { type: 'image/png' });
    } finally {
      bitmap.close();
    }
  });
}

export function readWebCover(book: CoverBook, thumbnail = false) {
  const service = getInitializedAppService();
  if (!book.hash || service?.appPlatform !== 'web') return;
  const key = `${book.hash}:${book.coverHash ?? ''}${thumbnail ? ':thumb' : ''}`;
  const cached = covers.get(key);
  if (cached) return cached;
  const original = service.openFile(getCoverFilename(book), 'Books').catch(() => null);
  const request = thumbnail
    ? original.then((file) => file && comicThumbnail(file).catch(() => file))
    : original;
  covers.set(key, request);
  void request.then((file) => {
    // A missing file can arrive later during sync.
    if ((!file || file.size > 512 * 1024) && covers.get(key) === request) covers.delete(key);
  });
  return request;
}
