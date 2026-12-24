// Tracks only the native player of the Linux app can play. The WebView there
// (CEF) has no AAC decoder. The native player has one, but plays files only, so
// a streamed track is downloaded first (#9474, #9490).
import { isTauriAppPlatform } from '@/services/environment';
import type { ABSTrack } from '@/types/audiobookshelf';
import type { AppService } from '@/types/system';
import { md5 } from '@/utils/md5';
import { getOSPlatform } from '@/utils/misc';
import { INDETERMINATE_PROGRESS, toProgressPercent, type ProgressHandler } from '@/utils/transfer';

/** An M4B or M4A whose server doesn't name the codec is taken to hold AAC. */
export const needsNativePlayer = ({
  mimeType,
  codec = 'aac',
}: Pick<ABSTrack, 'mimeType' | 'codec'>): boolean =>
  isTauriAppPlatform() &&
  getOSPlatform() === 'linux' &&
  mimeType === 'audio/mp4' &&
  (codec === 'aac' || codec === 'alac') &&
  new Audio().canPlayType('audio/mp4; codecs="mp4a.40.2"') === '';

/** Listed in Manage Cache too (CacheManagerWindow.tsx). */
const AUDIO_DIR = 'opds-audio';

/** The download under way, if any. */
let running: {
  file: string;
  done: Promise<void>;
  onPercent: (percent: number | null) => void;
} | null = null;

/**
 * Download a track for the native player and return the file's path. The last
 * one is kept, so opening the book again doesn't fetch it again.
 */
export const downloadTrack = async (input: {
  appService: AppService;
  /** The track's address, without credentials: a new token is the same track. */
  url: string;
  /** Tells apart two recordings a server had at the same address. */
  duration: number;
  /** Fetches the track into the file, and returns the answer's headers. */
  download: (path: string, onProgress: ProgressHandler) => Promise<Record<string, string>>;
  /**
   * -1 while the size is unknown, null once it is over. Not called when the
   * file is already here.
   */
  onPercent: (percent: number | null) => void;
}): Promise<string> => {
  const { appService, url, duration, download, onPercent } = input;
  const file = `${AUDIO_DIR}/${md5(`${url} ${duration}`)}.m4b`;
  const path = await appService.resolveFilePath(file, 'Cache');
  if (await appService.exists(file, 'Cache')) return path;

  onPercent(INDETERMINATE_PROGRESS);
  if (running?.file === file) {
    // The book was stopped during its download, and opened again.
    running.onPercent = onPercent;
    await running.done;
    return path;
  }
  const current = { file, onPercent, done: Promise.resolve() };
  running = current;
  current.done = (async () => {
    try {
      // There is none before the first download.
      await appService.deleteDir(AUDIO_DIR, 'Cache', true).catch(() => {});
      await appService.createDir(AUDIO_DIR, 'Cache', true);
      const headers = await download(path, (progress) => {
        // The last of these can come after the download's own answer.
        if (running === current) current.onPercent(Math.round(toProgressPercent(progress)));
      });
      if (headers['content-type']?.startsWith('text/html')) {
        // A login page, say. Kept, it would be taken for the track every time.
        await appService.deleteFile(file, 'Cache');
        throw new Error('The server sent a web page for the track');
      }
    } finally {
      if (running === current) running = null;
      current.onPercent(null);
    }
  })();
  await current.done;
  return path;
};
