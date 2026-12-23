import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getCoverFilename } from '@/utils/book';
import { LRUCache } from '@/utils/lru';
import { partialMD5 } from '@/utils/md5';
import { getInitializedAppService } from './environment';

// Keep the last few rows of small covers for a scroll back. Keyed by the cover
// hash, so a replaced cover is read again while a status save reuses the read.
type CoverBook = Pick<Book, 'hash' | 'coverHash' | 'coverImageUrl'>;
const covers = new LRUCache<string, Promise<File | null>>(96);

// The short side of a comic's shelf cover: sharp in a wide tile on a dense
// screen, and a webtoon strip still fills a cropped one.
const THUMBNAIL_SIDE = 768;

/** A large cover scaled down, since Chromium draws a full scan jagged at shelf size. */
async function comicThumbnail(file: File) {
  // Decoding the file, not an <img>, stays off the main thread and applies the
  // EXIF rotation.
  const cover = await createImageBitmap(file);
  const scale = THUMBNAIL_SIDE / Math.min(cover.width, cover.height);
  if (scale >= 1) return file;
  const thumbnail = await createImageBitmap(cover, {
    resizeWidth: Math.round(cover.width * scale),
    resizeHeight: Math.round(cover.height * scale),
    resizeQuality: 'high',
  });
  cover.close();
  const canvas = new OffscreenCanvas(thumbnail.width, thumbnail.height);
  canvas.getContext('2d')!.drawImage(thumbnail, 0, 0);
  thumbnail.close();
  return new File([await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })], file.name);
}

/** The scaled cover an earlier visit saved, or a new one, saved for the next. */
async function savedThumbnail(service: AppService, hash: string, cover: File) {
  // Firefox scales a full scan well by itself, and its resistFingerprinting
  // setting hands back noise from a canvas.
  if (navigator.userAgent.includes('Firefox/')) return cover;
  // Named by the cover's content: while a sync or an edit replaces the file, the
  // book's cover hash can belong to the other one. The hash only samples the
  // file, and two covers can differ in between: the size tells those apart.
  const folder = `cover-thumbnails/${hash}`;
  const path = `${folder}/${await partialMD5(cover)}-${cover.size}.jpg`;
  const saved = await service.openFile(path, 'Cache').catch(() => null);
  if (saved) return saved;
  const thumbnail = await comicThumbnail(cover);
  if (thumbnail !== cover) {
    void service
      .deleteDir(folder, 'Cache')
      .then(() => service.writeFile(path, 'Cache', thumbnail))
      .catch((error) => console.warn('Failed to save a cover thumbnail:', error));
  }
  return thumbnail;
}

export function readWebCover(book: CoverBook, thumbnail = false) {
  const service = getInitializedAppService();
  if (!book.hash || service?.appPlatform !== 'web') return;
  const cover = `${book.hash}:${book.coverHash ?? ''}`;
  // An edited cover has a new blob URL before its hash is saved.
  const key = thumbnail ? `${cover}:${book.coverImageUrl ?? ''}:thumbnail` : cover;
  const cached = covers.get(key);
  if (cached) return cached;
  const file = service.openFile(getCoverFilename(book), 'Books');
  const request = (
    thumbnail
      ? file.then((cover) => savedThumbnail(service, book.hash, cover).catch(() => cover))
      : file
  ).catch(() => null);
  covers.set(key, request);
  void request.then((file) => {
    // A missing file can arrive later during sync.
    if ((!file || file.size > 512 * 1024) && covers.get(key) === request) covers.delete(key);
  });
  return request;
}
