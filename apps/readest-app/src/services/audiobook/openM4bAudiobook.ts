// Opens a playback session for an M4B imported into the library (#9153). The
// file is on the device, so like an OPDS audiobook, progress is kept on the
// book alone. The native player plays it on iOS, Android and Linux (whose
// WebView has no AAC decoder, #7240), a blob URL on the web, which has no file
// URL, and the WebView element elsewhere.
import { convertFileSrc } from '@tauri-apps/api/core';
import { AudiobookController, type AudiobookSource } from './AudiobookController';
import { BlobAudioClock, HtmlAudioClock } from './AudiobookClock';
import { NativeAudiobookClock } from './NativeAudiobookClock';
import { parseAudiobookFile } from './metadata';
import {
  makeProgressSaver,
  readLocalPosition,
  recordDuration,
} from '@/services/opds/openOpdsAudiobook';
import { isTauriAppPlatform } from '@/services/environment';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import type { TTSMediaBridgeMeta } from '@/services/tts/ttsMediaBridge';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { ClosableFile } from '@/utils/file';
import { getOSPlatform, uniqueId } from '@/utils/misc';

export const openM4bAudiobookSession = async (input: {
  appService: AppService;
  book: Book;
  // False once the listener has left this book's player: the open then drops
  // out instead of claiming the session (#9199).
  isCurrent?: () => boolean;
}): Promise<{ bookKey: string; controller: AudiobookController } | null> => {
  const { appService, book, isCurrent = () => true } = input;
  const existing = ttsSessionManager.getSessionByHash(book.hash);
  if (existing && existing.controller.kind === 'audiobook' && !existing.controller.terminated) {
    return { bookKey: existing.bookKey, controller: existing.controller as AudiobookController };
  }

  // The managed copy, or the user's own file for a book read in place.
  const withBookFile = async <T>(read: (file: File) => Promise<T>): Promise<T> => {
    const { file } = await appService.loadBookContent(book);
    try {
      return await read(file);
    } finally {
      // A native file holds its handle open until closed.
      await (file as Partial<ClosableFile>).close?.();
    }
  };
  const parsed = await withBookFile((file) => parseAudiobookFile(file, book.hash));

  const tauri = isTauriAppPlatform();
  const os = getOSPlatform();
  const nativeClock = appService.isIOSApp || (tauri && (os === 'android' || os === 'linux'));
  const blobClock = !tauri;
  const filePath = tauri ? await appService.resolveNativeBookFilePath(book) : book.hash;
  // An M4A is the same container as an M4B (#10219).
  const mimeType = book.format === 'MP3' ? 'audio/mpeg' : 'audio/mp4';
  if (!filePath) throw new Error('The M4B file is not on this device');
  // Nothing below waits, so the check holds at the claim.
  if (!isCurrent()) return null;

  const source: AudiobookSource = {
    itemId: book.hash,
    title: book.title,
    author: book.author,
    tracks: [
      {
        index: 1,
        startOffset: 0,
        duration: parsed.duration,
        contentUrl: filePath,
        mimeType,
      },
    ],
    chapters: parsed.chapters.map((chapter, index) => ({
      id: index,
      start: chapter.start,
      end: chapter.end,
      title: chapter.label,
    })),
    resolveUrl: (path) => (nativeClock || blobClock ? path : convertFileSrc(path)),
    startAt: readLocalPosition(book, parsed.duration),
  };

  recordDuration(appService, book.hash, parsed.duration);
  const saveProgress = makeProgressSaver(appService, book.hash, parsed.duration);
  const clock = nativeClock
    ? new NativeAudiobookClock({ queuesNext: appService.isIOSApp })
    : blobClock
      ? new BlobAudioClock(() => withBookFile(async (file) => new Blob([file], { type: mimeType })))
      : new HtmlAudioClock();
  const controller = new AudiobookController(source, clock, {
    onTick: (position) => saveProgress(position, false),
    onSeek: (position) => saveProgress(position, false),
    onPause: (position) => saveProgress(position, true),
    onEnd: (position, ended) => {
      if (position !== null) saveProgress(position, true, ended);
    },
  });

  const bookKey = `${book.hash}-${uniqueId()}`;
  const meta: TTSMediaBridgeMeta = {
    bookKey,
    title: source.title,
    author: source.author,
    coverImageUrl: book.coverImageUrl ?? null,
    metadataMode: 'chapter',
    // As in openAudiobook.ts: the WebView element requests audio focus itself.
    ownsAudioFocus: nativeClock,
    getSectionLabel: () => controller.getCurrentChapter()?.title,
  };
  ttsSessionManager.claim(bookKey, controller, meta);
  return { bookKey, controller };
};
