import { isWebAppPlatform, hasCli } from '@/services/environment';
import { isAniListOAuthRedirectUrl } from '@/services/anilist/anilistOAuth';
import { isGrimmoryOidcRedirectUrl } from '@/services/grimmory/grimmoryOidc';
import { AppService } from '@/types/system';
import { getCurrent } from '@tauri-apps/plugin-deep-link';

declare global {
  interface Window {
    OPEN_WITH_FILES?: string[] | null;
  }
}

interface CliArgument {
  value: string;
  occurrences: number;
}

const ignoredOpenWithProtocols = new Set([
  'http',
  'https',
  'data',
  'blob',
  'readest',
  'readest-onedrive',
]);

/**
 * Whether an open-with target is a file to import. App deep links
 * (`readest://book/.../annotation/...`) are routed as messages to the
 * launch-link handler, never imported as filenames; on a cold start the
 * OS hands the link over as an argv entry, which lands in
 * `window.OPEN_WITH_FILES` next to real files. Absolute Windows drive
 * paths (`C:\...`, scheme `c`) and `content://` / `file://` URLs still
 * reach the importer.
 */
export const isOpenWithFileTarget = (target: string): boolean => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase();
  return !scheme || !ignoredOpenWithProtocols.has(scheme);
};

const parseWindowOpenWithFiles = () => {
  const params = new URLSearchParams(window.location.search);
  const files = params.getAll('file');
  const targets = files.length > 0 ? files : window.OPEN_WITH_FILES;
  return targets?.filter(isOpenWithFileTarget);
};

const parseCLIOpenWithFiles = async () => {
  const { getMatches } = await import('@tauri-apps/plugin-cli');
  let matches;
  try {
    matches = await getMatches();
  } catch (err) {
    // getMatches() rejects when argv carries an option the file-only CLI schema
    // does not define — as sentry-minidump's `--crash-reporter-server` relaunch
    // used to (READEST-Y, before that handler was removed). Treat a parse failure
    // as "no CLI files" instead of leaking an unhandled rejection.
    console.warn('Failed to parse CLI open-with args', err);
    return [];
  }
  const args = matches?.args;
  const files: string[] = [];
  if (args) {
    for (const name of ['file1', 'file2', 'file3', 'file4']) {
      const arg = args[name] as CliArgument;
      if (arg && arg.occurrences > 0) {
        files.push(arg.value);
      }
    }
  }

  return files.filter(isOpenWithFileTarget);
};

/**
 * Turn a file:// URL the OS handed the app into a filesystem path.
 *
 * decodeURI leaves percent-encoded reserved characters (%3B for ;,
 * %23 for #, ...) untouched, so a file whose name contains one kept the
 * escape in its path and no longer named a real file: opening
 * Anne_Carson;.epub from Finder or Calibre fell through to the library
 * screen instead of the book (#7553). decodeURIComponent decodes them.
 * A malformed escape (a literal % in the name) falls back to the raw
 * string instead of throwing out of the whole open-with flow.
 */
export const decodeFileUrlPath = (url: string): string => {
  const path = url.startsWith('file://') ? url.slice('file://'.length) : url;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

const parseIntentOpenWithFiles = async (appService: AppService | null) => {
  let urls;
  try {
    urls = await getCurrent();
  } catch (err) {
    // A runtime without the deep-link plugin (Readest Lite) rejects here. Treat it
    // as "no intent files": the library init awaiting this would skip loading the
    // library and show it empty.
    console.warn('Failed to read open-with intent URLs', err);
    return null;
  }
  if (urls && urls.length > 0) {
    return urls
      .map((url) => {
        if (url.startsWith('file://')) {
          console.log('Intent Open with URL:', url);
          if (appService?.isIOSApp) {
            return url;
          } else {
            return decodeFileUrlPath(url);
          }
        } else if (url.startsWith('content://')) {
          console.log('Intent Open with URL:', url);
          return url;
        } else {
          // It can be a sign-in's answer, token included, and crash reports carry the log.
          console.info('Skip non-file URL:', url.split(':')[0]);
          return null;
        }
      })
      .filter((url) => url !== null) as string[];
  }
  return null;
};

/**
 * Decide whether an "Open with" file intent should open as a transient book
 * (straight to the reader, no library write) or be imported into the library.
 *
 * Only Android's `VIEW` intent (the system "Open with Readest" chooser) can be
 * transient, and only when the user has turned off "Auto Import on File Open".
 * Every other case — a share-sheet `SEND` capture, or `VIEW` with auto-import
 * on — imports the file so it persists in the library (and syncs to the cloud
 * on mobile).
 */
export const shouldOpenTransient = (
  action: 'VIEW' | 'SEND' | undefined,
  autoImportBooksOnOpen: boolean,
): boolean => {
  return action === 'VIEW' && !autoImportBooksOnOpen;
};

export const parseOpenWithFiles = async (appService: AppService | null) => {
  if (isWebAppPlatform()) return [];

  let files: string[] | null | undefined = parseWindowOpenWithFiles();
  if ((!files || files.length === 0) && hasCli()) {
    files = await parseCLIOpenWithFiles();
  }
  if (!files || files.length === 0) {
    files = await parseIntentOpenWithFiles(appService);
  }
  // Closed while the reader was signing in, the app is started by the answer.
  return (
    files &&
    files.filter((file) => !isAniListOAuthRedirectUrl(file) && !isGrimmoryOidcRedirectUrl(file))
  );
};
