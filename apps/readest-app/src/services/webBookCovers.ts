import type { Book } from '@/types/book';
import { getCoverFilename } from '@/utils/book';
import { createSerialRunner } from '@/utils/concurrency';
import { getImageMimeType } from '@/utils/image';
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
// Skip large metadata chunks without loading their contents.
async function isStaticCover(file: File) {
  const header = async (offset: number) =>
    new Uint8Array(await file.slice(offset, offset + 1024).arrayBuffer());
  let bytes = await header(0);
  const type = getImageMimeType(bytes);
  if (type === 'image/webp') {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    return chunk !== 'VP8X' || (bytes.length >= 30 && !(bytes[20]! & 2));
  }
  if (type !== 'image/png') return type === 'image/jpeg';
  let start = 0;
  for (let offset = 8; offset + 8 <= file.size; ) {
    if (offset + 8 > start + bytes.length) {
      start = offset;
      bytes = await header(start);
    }
    const i = offset - start;
    const chunk = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    if (chunk === 'acTL') return false;
    if (chunk === 'IDAT') return true;
    offset += new DataView(bytes.buffer).getUint32(i) + 12;
  }
  return false;
}

async function comicThumbnail(file: File) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined')
    return file;
  if (!(await isStaticCover(file))) return file;
  return resize(async () => {
    // The browser accounts for EXIF rotation and metadata before the JPEG dimensions.
    const image = new Image();
    const url = URL.createObjectURL(file);
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = reject;
        image.src = url;
      });
      const { naturalWidth: width, naturalHeight: height } = image;
      if (Math.max(width, height) <= 512) return file;
      const bitmap = await createImageBitmap(image, {
        ...(width > height ? { resizeWidth: 512 } : { resizeHeight: 512 }),
        resizeQuality: 'high',
      });
      try {
        if (Math.max(bitmap.width, bitmap.height) > 512) return file;
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        if (!context) return file;
        context.drawImage(bitmap, 0, 0);
        return new File([await canvas.convertToBlob()], file.name, { type: 'image/png' });
      } finally {
        bitmap.close();
      }
    } finally {
      URL.revokeObjectURL(url);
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
