import {
  exists,
  mkdir,
  readTextFile,
  readFile,
  writeTextFile,
  writeFile,
  readDir,
  remove,
  copyFile,
  rename,
  stat,
  BaseDirectory,
  DirEntry,
} from '@tauri-apps/plugin-fs';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog, save as saveDialog, ask } from '@tauri-apps/plugin-dialog';
import {
  join,
  basename,
  appDataDir,
  appConfigDir,
  appCacheDir,
  appLogDir,
  tempDir,
} from '@tauri-apps/api/path';
import { type as osType } from '@tauri-apps/plugin-os';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { shareFile } from '@choochmeque/tauri-plugin-sharekit-api';

import {
  FileSystem,
  BaseDir,
  AppPlatform,
  ResolvedPath,
  FileItem,
  DistChannel,
} from '@/types/system';
import type { Book } from '@/types/book';
import { needsQueryRangeReads } from '@/utils/ua';
import { getOSPlatform, isContentURI, isFileURI, isValidURL } from '@/utils/misc';
import {
  getDirPath,
  getFileExtension,
  getFilename,
  getPathFilename,
  getURLFilename,
} from '@/utils/path';
import { appendToCacheFile, getFileWriterChannel } from '@/utils/pageFileWriter';
import { type ClosableFile, NativeFile, RemoteFile } from '@/utils/file';
import {
  copyURIToPath,
  getStorefrontRegionCode,
  hasAmbientLightSensor,
  saveImageToGallery,
} from '@/utils/bridge';
import { galleryFileName } from '@/utils/image';
import { copyFiles } from '@/utils/files';
import { detectViewTransitionGroup, detectViewTransitionsAPI } from '@/utils/viewTransition';
import { useLibraryStore } from '@/store/libraryStore';

import { BaseAppService } from './appService';
import {
  buildCoverThumbnailRequests,
  COVER_THUMBNAIL_CACHE_DIR,
  COVER_THUMBNAIL_READY_EVENT,
  getCoverThumbnailFilename,
  getCoverThumbnailHash,
  type CoverThumbnailRequest,
  type CoverThumbnailReadyPayload,
} from './coverThumbnailService';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import { SchemaType } from '@/services/database/migrate';
import {
  DATA_SUBDIR,
  LOCAL_BOOKS_SUBDIR,
  LOCAL_DICTIONARIES_SUBDIR,
  LOCAL_FONTS_SUBDIR,
  LOCAL_IMAGES_SUBDIR,
  SETTINGS_FILENAME,
} from './constants';

declare global {
  interface Window {
    __READEST_IS_EINK?: boolean;
    __READEST_IS_APPIMAGE?: boolean;
    __READEST_SINGLE_WINDOW?: boolean;
    __READEST_NO_BROWSER?: boolean;
    __READEST_NO_KEYBOARD?: boolean;
    __READEST_COVER_THUMBNAILS_ONLY?: boolean;
    __READEST_SLEEP_COVER?: boolean;
    __READEST_UPDATER_DISABLED?: boolean;
    /** On an e-reader (Readest Lite): its package's key in the update manifests, as "kobo". */
    __READEST_PACKAGE?: string;
  }
}

const OS_TYPE = osType();

// Temp folder the iOS file picks are copied into (see `stagePickedFiles`).
const PICKED_FILES_DIR = 'picked-files';
// Removes the copies an earlier launch left there. Callers that ask for the
// app service while it starts each run `init` on an instance of their own, so
// it runs once per launch, and picks are copied only after it.
let stalePicksRemoval: Promise<void> | undefined;

// The names `openFile` gives its copies of picked files in the cache. A `.part`
// is a file `writeThroughChannel` may still be writing.
const PICKED_COPY_NAME = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}(?!\.part$)(\..*)?$/;
// Removes those an earlier launch left there, once per launch as above.
let staleCopiesRemoval: Promise<void> | undefined;
const removeStaleCopies = async (cacheDir: string) => {
  const files = await invoke<{ path: string }[]>('read_dir', {
    path: cacheDir,
    recursive: false,
    extensions: ['*'],
  });
  const copies = files.filter(({ path }) => PICKED_COPY_NAME.test(getFilename(path)));
  await Promise.allSettled(copies.map(({ path }) => remove(path)));
};

const safeDecodePath = (input: string) => {
  try {
    return decodeURI(input);
  } catch {
    return input;
  }
};

/**
 * A directory lookup on every autosave doubled IPC time on Android. Cache
 * directories the app creates or verifies until removal or a root change.
 * Changes outside the app are not tracked. The first lookup belongs inside
 * the destination lock so a later write cannot overtake it.
 */
const knownExistingDirs = new Set<string>();
const dirCacheKey = (base: BaseDir, dir: string) => `${base}:${dir}`;
const markDirKnown = (base: BaseDir, dir: string) => {
  // Empty string is a valid path: it represents the BaseDir itself, which
  // is the parent dir for root-level files like `settings.json`. We must
  // cache it too, otherwise every root-level write would re-probe the
  // BaseDir via `exists()`.
  knownExistingDirs.add(dirCacheKey(base, dir));
};
const forgetDirKnown = (base: BaseDir, dir: string) => {
  knownExistingDirs.delete(dirCacheKey(base, dir));
};

// An empty directory means the base itself, which may still need creating on first use.
async function ensureDirExists(self: FileSystem, dir: string, base: BaseDir) {
  const key = dirCacheKey(base, dir);
  if (knownExistingDirs.has(key)) return;
  if (!(await self.exists(dir, base))) {
    await self.createDir(dir, base, true);
  }
  knownExistingDirs.add(key);
}

// Helper function to create a path resolver based on custom root directory and portable mode
// 0. If no custom root dir and not portable mode, use default Tauri BaseDirectory
// 1. If custom root dir is set, use it as base dir (baseDir = 0)
// 2. If portable mode is detected (Settings.json in executable dir), use executable dir as base dir (baseDir = 0)
// 3. If both custom root dir and portable mode are set, use custom root dir as base dir (baseDir = 0)
// Path Resolver Usage:
//  - appService.resolvePath and use returned baseDir + fp, when baseDir is 0, fp will be absolute path
//  - fileSystem.getPrefix and use prefix + path
const getPathResolver = ({
  customRootDir,
  isPortable,
  execDir,
}: {
  customRootDir?: string;
  isPortable?: boolean;
  execDir?: string;
} = {}) => {
  const customBaseDir = customRootDir ? 0 : undefined;
  const isCustomBaseDir = Boolean(customRootDir);
  const getCustomBasePrefixSync = isCustomBaseDir
    ? (baseDir: BaseDir) => {
        return () => {
          const dataDirs = ['Settings', 'Data', 'Books', 'Fonts', 'Images', 'Dictionaries'];
          const leafDir = dataDirs.includes(baseDir) ? '' : baseDir;
          return leafDir ? `${customRootDir}/${leafDir}` : customRootDir!;
        };
      }
    : undefined;

  const getCustomBasePrefix = getCustomBasePrefixSync
    ? (baseDir: BaseDir) => async () => getCustomBasePrefixSync(baseDir)()
    : undefined;

  return (path: string, base: BaseDir): ResolvedPath => {
    const customBasePrefixSync = getCustomBasePrefixSync?.(base);
    const customBasePrefix = getCustomBasePrefix?.(base);
    switch (base) {
      case 'Settings':
        return {
          baseDir: isPortable ? 0 : BaseDirectory.AppConfig,
          basePrefix: isPortable && execDir ? async () => execDir : appConfigDir,
          fp: isPortable && execDir ? `${execDir}${path ? `/${path}` : ''}` : path,
          base,
        };
      case 'Cache':
        return {
          baseDir: BaseDirectory.AppCache,
          basePrefix: appCacheDir,
          fp: path,
          base,
        };
      case 'Log':
        return {
          baseDir: isCustomBaseDir ? 0 : BaseDirectory.AppLog,
          basePrefix: customBasePrefix ?? appLogDir,
          fp: customBasePrefixSync ? `${customBasePrefixSync()}${path ? `/${path}` : ''}` : path,
          base,
        };
      case 'Data':
        return {
          baseDir: customBaseDir ?? BaseDirectory.AppData,
          basePrefix: customBasePrefix ?? appDataDir,
          fp: customBasePrefixSync
            ? `${customBasePrefixSync()}/${DATA_SUBDIR}${path ? `/${path}` : ''}`
            : `${DATA_SUBDIR}${path ? `/${path}` : ''}`,
          base,
        };
      case 'Books':
        return {
          baseDir: customBaseDir ?? BaseDirectory.AppData,
          basePrefix: customBasePrefix || appDataDir,
          fp: customBasePrefixSync
            ? `${customBasePrefixSync()}/${LOCAL_BOOKS_SUBDIR}${path ? `/${path}` : ''}`
            : `${LOCAL_BOOKS_SUBDIR}${path ? `/${path}` : ''}`,
          base,
        };
      case 'Fonts':
        return {
          baseDir: customBaseDir ?? BaseDirectory.AppData,
          basePrefix: customBasePrefix || appDataDir,
          fp: customBasePrefixSync
            ? `${customBasePrefixSync()}/${LOCAL_FONTS_SUBDIR}${path ? `/${path}` : ''}`
            : `${LOCAL_FONTS_SUBDIR}${path ? `/${path}` : ''}`,
          base,
        };
      case 'Images':
        return {
          baseDir: customBaseDir ?? BaseDirectory.AppData,
          basePrefix: customBasePrefix || appDataDir,
          fp: customBasePrefixSync
            ? `${customBasePrefixSync()}/${LOCAL_IMAGES_SUBDIR}${path ? `/${path}` : ''}`
            : `${LOCAL_IMAGES_SUBDIR}${path ? `/${path}` : ''}`,
          base,
        };
      case 'Dictionaries':
        return {
          baseDir: customBaseDir ?? BaseDirectory.AppData,
          basePrefix: customBasePrefix || appDataDir,
          fp: customBasePrefixSync
            ? `${customBasePrefixSync()}/${LOCAL_DICTIONARIES_SUBDIR}${path ? `/${path}` : ''}`
            : `${LOCAL_DICTIONARIES_SUBDIR}${path ? `/${path}` : ''}`,
          base,
        };
      case 'None':
        return {
          baseDir: 0,
          basePrefix: async () => '',
          fp: path,
          base,
        };
      case 'Temp':
      default:
        // Older Android versions resolve Temp to the unwritable /data/local/tmp;
        // newer ones resolve it to the app cache, so use the app cache everywhere.
        if (OS_TYPE === 'android') {
          return {
            baseDir: BaseDirectory.AppCache,
            basePrefix: appCacheDir,
            fp: path,
            base,
          };
        }
        return {
          baseDir: BaseDirectory.Temp,
          basePrefix: tempDir,
          fp: path,
          base,
        };
    }
  };
};

// Older WebViews can still serialize writes to the same file within this window.
const pendingWrites = new Map<string, Promise<void>>();
function withFileWrite({ fp, baseDir }: ResolvedPath, write: () => Promise<void>) {
  const key = `file:${baseDir}:${fp}`;
  if (globalThis.navigator?.locks) return navigator.locks.request(key, write);
  const next = (pendingWrites.get(key) ?? Promise.resolve()).then(write, write);
  pendingWrites.set(key, next);
  return next.finally(() => {
    if (pendingWrites.get(key) === next) pendingWrites.delete(key);
  });
}

function copyNativeFile(src: string, from: number | null, dst: ResolvedPath) {
  return copyFile(src, dst.fp, {
    fromPathBaseDir: from || undefined,
    toPathBaseDir: dst.baseDir || undefined,
  });
}

// Rust holds each number of the JSON list below in about 24 bytes: sent whole, a
// CJK font ran a 1 GB device out of memory (#9565).
const ANDROID_PIECE_BYTES = 1024 * 1024;

// Android's IPC carries the fs plugin's bytes as a JSON list of numbers, at about
// 1 MB/s. The channel takes them as they are but writes only to the cache, so the
// fs plugin still checks where the file goes.
async function writeThroughChannel(
  channel: NonNullable<ReturnType<typeof getFileWriterChannel>>,
  content: ArrayBuffer | File,
  dst: ResolvedPath,
) {
  const id = crypto.randomUUID();
  const part = `${id}.part`;
  const write = (bytes: Uint8Array) => appendToCacheFile(channel, id, bytes);
  try {
    await write(content instanceof File ? new Uint8Array() : new Uint8Array(content));
    if (content instanceof File) await content.stream().pipeTo(new WritableStream({ write }));
    await rename(part, dst.fp, {
      oldPathBaseDir: BaseDirectory.AppCache,
      newPathBaseDir: dst.baseDir || undefined,
      // A library on shared storage is another filesystem, which a rename can't reach.
    }).catch(() => copyNativeFile(part, BaseDirectory.AppCache, dst));
  } finally {
    await remove(part, { baseDir: BaseDirectory.AppCache }).catch(() => {});
  }
}

// Android opens picked files in place. The filesystem plugin rejects content URIs (#8307).
async function copyContentURI(uri: string, prefix: string, path: string) {
  if (!prefix) throw new Error('Invalid base directory');
  const res = await copyURIToPath({ uri, dst: await join(prefix, path) });
  if (!res.success) {
    console.error('Failed to copy file:', res);
    throw new Error(res.error || 'Failed to copy file');
  }
}

// A resolver's base directories don't move, and each lookup is a round trip to
// the native side.
const prefixes = new WeakMap<FileSystem['resolvePath'], Map<BaseDir, Promise<string>>>();

export const nativeFileSystem: FileSystem = {
  resolvePath: getPathResolver(),

  getPrefix(base: BaseDir) {
    const cache = prefixes.get(this.resolvePath) ?? new Map<BaseDir, Promise<string>>();
    prefixes.set(this.resolvePath, cache);
    let prefix = cache.get(base);
    if (!prefix) {
      const { basePrefix, fp, baseDir } = this.resolvePath('', base);
      prefix = basePrefix().then((dir) => {
        const basePath = dir.replace(/\/+$/, '');
        return fp ? (baseDir === 0 ? fp : join(basePath, fp)) : basePath;
      });
      cache.set(base, prefix);
      prefix.catch(() => cache.delete(base));
    }
    return prefix;
  },
  getURL(path: string) {
    return isValidURL(path) ? path : convertFileSrc(path);
  },
  async getBlobURL(path: string, base: BaseDir) {
    const content = await this.readFile(path, base, 'binary');
    return URL.createObjectURL(new Blob([content]));
  },
  async getImageURL(path: string) {
    return this.getURL(path);
  },
  async openFile(path: string, base: BaseDir, name?: string, fetcher?: typeof fetch) {
    const normalizedPath = OS_TYPE === 'ios' ? safeDecodePath(path) : path;
    const { fp, baseDir } = this.resolvePath(normalizedPath, base);
    if (isValidURL(path)) {
      const fname = name || getURLFilename(path);
      return await new RemoteFile(path, fname, '', Date.now(), fetcher ?? tauriFetch).open();
    }
    if (isContentURI(path) || (isFileURI(path) && OS_TYPE === 'ios')) {
      const isIOSFileURI = isFileURI(path) && OS_TYPE === 'ios';
      const fname = isIOSFileURI ? getURLFilename(path) : safeDecodePath(await basename(path));
      if (path.includes('com.android.externalstorage')) {
        // If the URI is from shared internal storage (like /storage/emulated/0),
        // we can access it directly using the path — no need to copy.
        return await new NativeFile(fp, fname, baseDir ? baseDir : null).open();
      } else {
        // Otherwise, for content:// URIs (e.g. from MediaStore, Drive, or third-party apps),
        // or file:// URIs is security scoped resource in iOS (e.g. from Files app),
        // we cannot access the file directly — so we copy it to a temporary cache location.
        // Name the copy by UUID, not by the display name: an Anna's Archive
        // name (~230 bytes) plus the UUID passed the 255-byte filename limit
        // and the copy failed (#8349). The book keeps `fname`; the copy keeps
        // the extension, which audiobook previews take their MIME type from.
        await staleCopiesRemoval;
        const prefix = await this.getPrefix('Cache');
        const ext = getFileExtension(fname);
        const dst = await join(prefix, `${crypto.randomUUID()}${ext ? `.${ext}` : ''}`);
        const res = await copyURIToPath({ uri: path, dst });
        if (!res.success) {
          console.error('Failed to open file:', res);
          throw new Error('Failed to open file');
        }
        const picked: ClosableFile = new NativeFile(dst, fname, baseDir || null);
        picked.discardTemporaryCopy = () => remove(dst);
        try {
          return await picked.open();
        } catch (error) {
          await picked.discardTemporaryCopy?.().catch(console.warn);
          throw error;
        }
      }
    }
    const localPath = OS_TYPE === 'windows' ? fp.replace(/\\/g, '/') : fp;
    const fname = name || (isFileURI(path) ? getURLFilename(path) : getPathFilename(localPath));
    if (isFileURI(path)) {
      return await new NativeFile(fp, fname, baseDir ? baseDir : null).open();
    } else if (needsQueryRangeReads(OS_TYPE)) {
      // Android and Linux can't use the asset protocol for ranged reads —
      // Chromium re-applies a `Range` header's offset to intercepted bodies
      // and fails non-zero-start reads (Chromium 40739128).
      // Instead route reads through the `rangefile` custom scheme, which
      // carries the range in the URL query (no `Range` header) so the WebView
      // delivers the bytes verbatim, still over the network stack rather than
      // the slow Tauri IPC bridge.
      // Falls back to NativeFile if the path is outside the asset scope.
      try {
        const prefix = await this.getPrefix(base);
        const absolutePath = prefix ? await join(prefix, path) : path;
        return await RemoteFile.fromNativePath(absolutePath, fname).open();
      } catch {
        return await new NativeFile(fp, fname, baseDir ? baseDir : null).open();
      }
    } else if (OS_TYPE === 'ios') {
      // On iOS, importing picker Inbox files should use NativeFile to avoid
      // fetch/HEAD issues.
      return await new NativeFile(fp, fname, baseDir ? baseDir : null).open();
    } else {
      // NOTE: RemoteFile currently performs about 2× faster than NativeFile
      // due to an unresolved performance issue in Tauri (see tauri-apps/tauri#9190).
      // Once the bug is resolved, we should switch back to using NativeFile.
      try {
        const prefix = await this.getPrefix(base);
        const absolutePath = prefix ? await join(prefix, path) : path;
        return await new RemoteFile(this.getURL(absolutePath), fname).open();
      } catch {
        return await new NativeFile(fp, fname, baseDir ? baseDir : null).open();
      }
    }
  },
  async copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir) {
    const dst = this.resolvePath(dstPath, dstBase);
    return withFileWrite(dst, async () => {
      try {
        await ensureDirExists(this, getDirPath(dstPath), dstBase);
      } catch (error) {
        console.log('Failed to create directory for copying file:', error);
      }
      if (isContentURI(srcPath))
        return copyContentURI(srcPath, await this.getPrefix(dstBase), dstPath);
      const src = this.resolvePath(srcPath, srcBase);
      return copyNativeFile(src.fp, src.baseDir, dst);
    });
  },
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const { fp, baseDir } = this.resolvePath(path, base);

    return mode === 'text'
      ? (readTextFile(fp, baseDir ? { baseDir } : undefined) as Promise<string>)
      : ((await readFile(fp, baseDir ? { baseDir } : undefined)).buffer as ArrayBuffer);
  },
  async writeFile(
    path: string,
    base: BaseDir,
    content: string | ArrayBuffer | File,
    options?: { atomic?: boolean; remakeDir?: boolean },
  ) {
    const dst = this.resolvePath(path, base);
    const fileOptions = dst.baseDir ? { baseDir: dst.baseDir } : undefined;
    return withFileWrite(dst, async () => {
      await ensureDirExists(this, getDirPath(path), base);
      if (typeof content === 'string') {
        if (options?.atomic) {
          // The plugin truncates the file in place, which a power cut can leave
          // empty; the command writes a synced temp file and renames it over.
          const target = await join(await this.getPrefix(base), path);
          const write = () =>
            invoke<void>('write_file_atomic', { path: target, contents: content });
          if (!options.remakeDir) return write();
          try {
            return await write();
          } catch {
            // Importing a newer version of a book in another window removes the
            // folder, which this window still takes for there. Only the folder
            // itself: those above it are missing when its drive is unplugged.
            await this.createDir(getDirPath(path), base).catch(() => {});
            return write();
          }
        }
        return writeTextFile(dst.fp, content, fileOptions);
      }
      // Keep native copies and their stream fallback in the same write.
      if (content instanceof NativeFile) {
        const src = content.getNativeLocation();
        // Streaming would read the same URI, so it has no fallback.
        if (isContentURI(src.path))
          return copyContentURI(src.path, await this.getPrefix(base), path);
        try {
          return await copyNativeFile(src.path, src.baseDir, dst);
        } catch (error) {
          console.warn('Native copy failed, falling back to stream copy:', error);
        }
      }

      const channel = getFileWriterChannel();
      if (channel) return writeThroughChannel(channel, content, dst);
      if (!(content instanceof File)) {
        const bytes = new Uint8Array(content);
        const size = OS_TYPE === 'android' ? ANDROID_PIECE_BYTES : bytes.length;
        await writeFile(dst.fp, bytes.subarray(0, size), fileOptions);
        for (let at = size; at < bytes.length; at += size) {
          await writeFile(dst.fp, bytes.subarray(at, at + size), { ...fileOptions, append: true });
        }
        return;
      }

      // The stream overload preserves the old tail and serializes each byte as JSON.
      let append = false;
      await content.stream().pipeTo(
        new WritableStream<Uint8Array>({
          async write(chunk) {
            await writeFile(dst.fp, chunk, { ...fileOptions, append });
            append = true;
          },
        }),
      );
      if (!append) await writeFile(dst.fp, new Uint8Array(), fileOptions);
    });
  },
  async removeFile(path: string, base: BaseDir) {
    const { fp, baseDir } = this.resolvePath(path, base);

    await remove(fp, baseDir ? { baseDir } : undefined);
  },
  async createDir(path: string, base: BaseDir, recursive = false) {
    const { fp, baseDir } = this.resolvePath(path, base);

    await mkdir(fp, { baseDir: baseDir ? baseDir : undefined, recursive });
    // Now that the dir is on disk, record it so subsequent writes can
    // skip the `exists` probe.
    markDirKnown(base, path);
  },
  async removeDir(path: string, base: BaseDir, recursive = false) {
    const { fp, baseDir } = this.resolvePath(path, base);

    await remove(fp, { baseDir: baseDir ? baseDir : undefined, recursive });
    // The cached entry for this dir is now stale, and a recursive remove
    // also tears down everything beneath it. Drop every cached entry that
    // points at this dir or any of its descendants so the next write
    // here goes through the slow `exists`+`createDir` path again.
    const prefix = dirCacheKey(base, path);
    forgetDirKnown(base, path);
    if (recursive) {
      // Iterate a snapshot — Set forbids mutation during iteration.
      for (const key of Array.from(knownExistingDirs)) {
        if (key === prefix || key.startsWith(prefix + '/')) {
          knownExistingDirs.delete(key);
        }
      }
    }
  },
  async readDir(path: string, base: BaseDir, extensions?: string[], followLinks?: boolean) {
    const { fp, baseDir } = this.resolvePath(path, base);

    const getRelativePath = (filePath: string, basePath: string): string => {
      let relativePath = filePath;
      if (filePath.toLowerCase().startsWith(basePath.toLowerCase())) {
        relativePath = filePath.substring(basePath.length);
      }
      if (relativePath.startsWith('\\') || relativePath.startsWith('/')) {
        relativePath = relativePath.substring(1);
      }
      return relativePath;
    };

    // One Rust WalkDir call for the whole folder. The JS fallback below stats
    // each file through the fs plugin, which runs on the main thread on iOS
    // and re-resolves every permission rule each time (#9862).
    // `extensions` filters inside the walk, so non-matching files (e.g. the
    // covers and metadata sidecars of a Calibre-style folder) are neither
    // stat'ed nor serialized over IPC. The JS fallback below ignores the
    // filter — callers that pass it must still tolerate extra entries.
    try {
      const dir = baseDir ? [await this.getPrefix(base), path].filter(Boolean).join('/') : fp;
      const files = await invoke<FileItem[]>('read_dir', {
        path: dir,
        recursive: true,
        extensions: extensions?.length ? extensions : ['*'],
        followLinks,
      });

      return files.map((file) => ({ ...file, path: getRelativePath(file.path, dir) }));
    } catch (e) {
      console.error('Rust read_dir failed, falling back to JS recursion', e);
    }

    const entries = await readDir(fp, baseDir ? { baseDir } : undefined);
    const fileList: FileItem[] = [];
    const readDirRecursively = async (
      parent: string,
      relative: string,
      entries: DirEntry[],
      fileList: FileItem[],
    ) => {
      for (const entry of entries) {
        if (entry.isDirectory) {
          const dir = await join(parent, entry.name);
          const relativeDir = relative ? await join(relative, entry.name) : entry.name;
          try {
            const entries = await readDir(dir, baseDir ? { baseDir } : undefined);
            await readDirRecursively(dir, relativeDir, entries, fileList);
          } catch {
            console.warn(`Skipping unreadable dir: ${dir}`);
          }
        } else {
          const filePath = await join(parent, entry.name);
          const relativePath = relative ? await join(relative, entry.name) : entry.name;
          const opts = baseDir ? { baseDir } : undefined;
          const fileSize = await stat(filePath, opts)
            .then((info) => info.size)
            .catch(() => 0);
          fileList.push({
            path: relativePath,
            size: fileSize,
          });
        }
      }
    };
    await readDirRecursively(fp, '', entries, fileList);
    return fileList;
  },
  async exists(path: string, base: BaseDir) {
    const { fp, baseDir } = this.resolvePath(path, base);

    try {
      const res = await exists(fp, baseDir ? { baseDir } : undefined);
      return res;
    } catch {
      return false;
    }
  },
  async stats(path: string, base: BaseDir) {
    const { fp, baseDir } = this.resolvePath(path, base);

    return await stat(fp, baseDir ? { baseDir } : undefined);
  },
};

const DIST_CHANNEL = (process.env['NEXT_PUBLIC_DIST_CHANNEL'] || 'readest') as DistChannel;

export class NativeAppService extends BaseAppService {
  fs = nativeFileSystem;
  override appPlatform = 'tauri' as AppPlatform;
  override isAppDataSandbox = ['android', 'ios'].includes(OS_TYPE);
  override isMobile = ['android', 'ios'].includes(OS_TYPE);
  override isAndroidApp = OS_TYPE === 'android';
  override isIOSApp = OS_TYPE === 'ios';
  override isMacOSApp = OS_TYPE === 'macos';
  override isLinuxApp = OS_TYPE === 'linux';
  override isWindowsApp = OS_TYPE === 'windows';
  override isMobileApp = ['android', 'ios'].includes(OS_TYPE);
  override isDesktopApp = ['macos', 'windows', 'linux'].includes(OS_TYPE);
  override isAppImage = Boolean(window.__READEST_IS_APPIMAGE);
  override isEink = Boolean(window.__READEST_IS_EINK);
  override hasTrafficLight = OS_TYPE === 'macos';
  // Readest Lite (one window, no second webview) sets __READEST_SINGLE_WINDOW: books open in
  // that window, as on mobile.
  override hasWindow =
    !(OS_TYPE === 'ios' || OS_TYPE === 'android') && !window.__READEST_SINGLE_WINDOW;
  override hasWindowBar = !(OS_TYPE === 'ios' || OS_TYPE === 'android');
  override hasContextMenu = !(OS_TYPE === 'ios' || OS_TYPE === 'android');
  // No desktop platform draws a rounded, transparent window anymore: the Linux
  // window is opaque with square corners to avoid the WebKitGTK "turns
  // invisible while busy" bug (#3682).
  override hasRoundedWindow = false;
  override hasSafeAreaInset = OS_TYPE === 'ios' || OS_TYPE === 'android';
  override hasHaptics = OS_TYPE === 'ios' || OS_TYPE === 'android';
  override hasUpdater =
    OS_TYPE !== 'ios' &&
    !process.env['NEXT_PUBLIC_DISABLE_UPDATER'] &&
    !window.__READEST_UPDATER_DISABLED;
  // orientation lock is not supported on iPad
  override hasOrientationLock =
    (OS_TYPE === 'ios' && getOSPlatform() === 'ios') || OS_TYPE === 'android';
  override hasScreenBrightness = OS_TYPE === 'ios' || OS_TYPE === 'android';
  // Set by Readest Lite on a Kobo.
  override hasSleepCover = Boolean(window.__READEST_SLEEP_COVER);
  override hasAmbientLightSensor = false;
  override hasIAP = OS_TYPE === 'ios' || (OS_TYPE === 'android' && DIST_CHANNEL === 'playstore');
  // CustomizeRootDir has a blocker on macOS App Store builds due to Security Scoped Resource restrictions.
  // See: https://github.com/tauri-apps/tauri/issues/3716
  override canCustomizeRootDir = DIST_CHANNEL !== 'appstore';
  // iOS grants access to user-selected folders through the native document
  // picker; the bridge persists security-scoped bookmarks across launches.
  // Keep the macOS App Store restriction separate from that iOS path.
  override canReadExternalDir = OS_TYPE === 'ios' || DIST_CHANNEL !== 'appstore';
  override supportsCoverThumbnailOptimization = true;
  // Readest Lite's engine keeps every image it decodes at full size, and a library of synced
  // covers ran a Kindle out of memory: there covers wait for their thumbnails.
  override coverThumbnailsOnly = Boolean(window.__READEST_COVER_THUMBNAILS_ONLY);
  // WKWebView ignores `CanvasRenderingContext2D.filter`, so the Apple
  // platforms stay gated; Windows, Android and Linux are all Chromium.
  override supportsCanvasContext2DFilter = OS_TYPE !== 'ios' && OS_TYPE !== 'macos';
  override supportsViewTransitionsAPI = detectViewTransitionsAPI();
  override supportsViewTransitionGroup = detectViewTransitionGroup();
  override distChannel = DIST_CHANNEL;
  override storefrontRegionCode: string | null = null;
  override isOnlineCatalogsAccessible = true;
  // Readest Lite on a Kindle has no browser to open (`__READEST_NO_BROWSER`).
  override isBrowserSupported = !window.__READEST_NO_BROWSER;
  // Set by Readest Lite's Kindle build.
  override hasKeyboard = !window.__READEST_NO_KEYBOARD;

  private execDir?: string = undefined;
  private customRootDir?: string = undefined;
  private coverThumbnailListenerReady?: Promise<void>;
  private coverThumbnailDir?: string;
  private pendingCoverThumbnailRequests = new Map<string, CoverThumbnailRequest>();
  private coverThumbnailFlushScheduled = false;

  constructor(customRootDir?: string) {
    super();
    if (customRootDir) {
      this.customRootDir = customRootDir;
    }
  }

  override async init() {
    // Listener setup is allowed to overlap the rest of startup. The worker
    // waits for it before emitting cached or newly-generated thumbnails.
    void this.startCoverThumbnailListener().catch(() => {});
    const execDir = await invoke<string>('get_executable_dir');
    this.execDir = execDir;
    // Report the WebView User-Agent so Sentry can tag crashes with the
    // engine/version (the injected browser SDK's UA context isn't forwarded).
    try {
      await invoke('set_webview_info', { userAgent: navigator.userAgent });
    } catch (err) {
      console.warn('[nativeAppService] set_webview_info failed:', err);
    }
    // Ask Rust whether the in-app updater must stay hidden (READEST_DISABLE_UPDATER,
    // Flatpak, or a Linux deb/rpm/pacman install that Tauri can't self-update). The
    // command is the reliable source of truth; the `__READEST_UPDATER_DISABLED`
    // init-script global isn't dependable on every Linux/WebKitGTK setup (#4874).
    if (this.isDesktopApp) {
      try {
        const updaterDisabled = await invoke<boolean>('is_updater_disabled');
        this.hasUpdater = this.hasUpdater && !updaterDisabled;
      } catch (err) {
        console.warn('[nativeAppService] is_updater_disabled failed:', err);
      }
    }
    if (
      process.env['NEXT_PUBLIC_PORTABLE_APP'] ||
      (await this.fs.exists(`${execDir}/${SETTINGS_FILENAME}`, 'None'))
    ) {
      this.isPortableApp = true;
      this.fs.resolvePath = getPathResolver({
        customRootDir: execDir,
        isPortable: this.isPortableApp,
        execDir,
      });
    }
    const settings = await this.loadSettings();
    const customRootDir = this.customRootDir || settings.customRootDir;
    if (customRootDir) {
      this.fs.resolvePath = getPathResolver({
        customRootDir,
        isPortable: this.isPortableApp,
        execDir,
      });
      // Validate the root before anything depends on it. We deliberately keep
      // the custom resolver installed when it fails: silently falling back to
      // the default location would scatter imports into a second library and
      // make the real books look lost once the root comes back. Recording it
      // here lets the library page name the folder instead of dying on an
      // unhandled rejection (blank App Store window, sandbox-denied root).
      if (!(await this.isRootDirUsable())) {
        this.unavailableRootDir = customRootDir;
        console.error('[nativeAppService] library root is not usable:', customRootDir);
      }
    }
    if (this.isMobile) {
      staleCopiesRemoval ??= this.fs
        .getPrefix('Cache')
        .then(removeStaleCopies)
        .catch((error) => console.warn('Failed to remove old copies of picked files:', error));
    }
    if (this.isIOSApp) {
      // No import from an earlier launch is still reading these. The launch
      // doesn't wait for the removal; `stagePickedFiles` does.
      stalePicksRemoval ??= this.fs.removeDir(PICKED_FILES_DIR, 'Temp', true).catch(() => {});
      this.isOnlineCatalogsAccessible = this.distChannel !== 'appstore';
      try {
        const res = await getStorefrontRegionCode();
        if (res?.regionCode) {
          this.storefrontRegionCode = res.regionCode;
        }
      } catch (err) {
        // Storefront.current is nil on simulators without a signed-in
        // App Store account, and may also fail on real devices with no
        // StoreKit configuration. Treat as "unknown region" — we leave
        // storefrontRegionCode as null and let downstream features that
        // depend on region degrade gracefully.
        console.warn('[nativeAppService] getStorefrontRegionCode failed:', err);
      }
    }
    if (this.isAndroidApp) {
      try {
        const res = await hasAmbientLightSensor();
        this.hasAmbientLightSensor = !!res.available;
      } catch (err) {
        console.warn('[nativeAppService] hasAmbientLightSensor failed:', err);
        this.hasAmbientLightSensor = false;
      }
    }
    await this.prepareBooksDir();
    await this.runMigrations();
  }

  private startCoverThumbnailListener(): Promise<void> {
    if (this.coverThumbnailListenerReady) return this.coverThumbnailListenerReady;

    const listenerReady = listen<CoverThumbnailReadyPayload>(
      COVER_THUMBNAIL_READY_EVENT,
      ({ payload }) => {
        if (!payload.bookHash || !payload.thumbnailPath) return;
        useLibraryStore
          .getState()
          .setBookCoverThumbnail(
            payload.bookHash,
            payload.coverHash,
            convertFileSrc(payload.thumbnailPath),
          );
      },
    ).then(() => undefined);
    this.coverThumbnailListenerReady = listenerReady;
    void listenerReady.catch((error) => {
      if (this.coverThumbnailListenerReady === listenerReady) {
        this.coverThumbnailListenerReady = undefined;
      }
      console.warn('[covers] failed to register thumbnail listener:', error);
    });
    return listenerReady;
  }

  override requestCoverThumbnail(book: Book): void {
    const request = buildCoverThumbnailRequests([book])[0];
    if (!request) return;
    const key = `${request.bookHash}:${request.coverHash ?? 'legacy'}`;
    this.pendingCoverThumbnailRequests.set(key, request);
    if (this.coverThumbnailFlushScheduled) return;

    this.coverThumbnailFlushScheduled = true;
    queueMicrotask(() => {
      this.coverThumbnailFlushScheduled = false;
      const covers = Array.from(this.pendingCoverThumbnailRequests.values());
      this.pendingCoverThumbnailRequests.clear();
      void this.submitCoverThumbnailRequests(covers);
    });
  }

  override async loadLibraryBooks(): Promise<Book[]> {
    const [books, cacheDir] = await Promise.all([
      super.loadLibraryBooks(),
      this.fs.getPrefix('Cache'),
    ]);
    this.coverThumbnailDir = `${cacheDir}/${COVER_THUMBNAIL_CACHE_DIR}`;
    return books;
  }

  // Where the worker writes this cover's thumbnail. Covers try it first, so a
  // thumbnail from an earlier session shows from the first render without
  // listing the cache (#8223); a missing one fails to load and is requested.
  override getCoverThumbnailUrl(book: Book): string | null {
    if (!this.coverThumbnailDir || !book.coverImageUrl || book.coverImageUrl === '_blank') {
      return null;
    }
    return convertFileSrc(`${this.coverThumbnailDir}/${getCoverThumbnailFilename(book)}`);
  }

  // Shelves show a cover's thumbnail, so a removed cover takes it along, and one
  // made before the book had a cover hash: a removal can clear the hash (#10260).
  override async updateCoverImage(book: Book, imageUrl?: string, imageFile?: string) {
    try {
      await super.updateCoverImage(book, imageUrl, imageFile);
    } finally {
      if (imageUrl === '_blank') {
        for (const named of [book, { ...book, coverHash: null }]) {
          const thumbnail = `${COVER_THUMBNAIL_CACHE_DIR}/${getCoverThumbnailFilename(named)}`;
          await this.fs.removeFile(thumbnail, 'Cache').catch(() => {});
        }
        useLibraryStore
          .getState()
          .setBookCoverThumbnail(book.hash, getCoverThumbnailHash(book), null);
      }
    }
  }

  private async submitCoverThumbnailRequests(covers: CoverThumbnailRequest[]) {
    if (covers.length === 0) return;

    try {
      await this.startCoverThumbnailListener();
      const cacheDir = await this.fs.getPrefix('Cache');
      await invoke('optimize_cover_thumbnails', {
        booksDir: this.localBooksDir,
        cacheDir,
        covers,
      });
    } catch (error) {
      // A later visibility request submits the same content-addressed job
      // again, so interruption or a transient IPC error remains retryable.
      console.warn('[covers] background thumbnail optimization failed:', error);
    }
  }

  override async runMigrations() {
    try {
      const settings = await this.loadSettings();
      const lastMigrationVersion = settings.migrationVersion || 0;

      await super.runMigrations(lastMigrationVersion, settings);

      if (lastMigrationVersion < 20251029) {
        try {
          await this.migrate20251029();
        } catch (error) {
          console.error('Error migrating to version 20251029:', error);
        }
      }

      if (lastMigrationVersion < this.CURRENT_MIGRATION_VERSION) {
        await this.saveSettings({
          ...settings,
          migrationVersion: this.CURRENT_MIGRATION_VERSION,
        });
      }
    } catch (error) {
      console.error('Failed to run migrations:', error);
    }
  }

  override resolvePath(fp: string, base: BaseDir): ResolvedPath {
    return this.fs.resolvePath(fp, base);
  }

  async setCustomRootDir(customRootDir: string) {
    // The cache is keyed by base, not root: what existed under the old root
    // says nothing about the new one.
    knownExistingDirs.clear();
    this.fs.resolvePath = getPathResolver({
      customRootDir,
      isPortable: this.isPortableApp,
      execDir: this.execDir,
    });
    await this.prepareBooksDir();
  }

  async selectDirectory(): Promise<string> {
    // On mobile, Tauri's dialog plugin rejects folder picks with
    // "FolderPickerNotImplemented" — neither iOS nor Android ship a
    // folder picker via that surface. Route through the native-bridge
    // plugin instead, where each platform has a native implementation
    // (Android: ACTION_OPEN_DOCUMENT_TREE, iOS:
    // UIDocumentPickerViewController with `.folder`). The bridge
    // returns `{ path, uri, cancelled }`; we surface the path string
    // so the rest of the app can treat it like any local directory.
    if (this.isIOSApp || this.isAndroidApp) {
      const { selectDirectory } = await import('@/utils/bridge');
      const result = await selectDirectory();
      const path = result.path ?? '';
      if (path) {
        // Match the desktop branch — make sure both fs_scope and the
        // asset-protocol scope can read from the chosen directory.
        await this.allowPathsInScopes([path], true);
      }
      return path;
    }

    const selected = await openDialog({
      directory: true,
      multiple: false,
      recursive: true,
    });
    if (selected) {
      // Tauri's dialog plugin only auto-grants fs_scope; the asset
      // protocol scope still needs an explicit allow before
      // RemoteFile / convertFileSrc-based reads can succeed against
      // arbitrary user paths. Persisted-scope plugin makes this
      // sticky across restarts.
      await this.allowPathsInScopes([selected as string], true);
    }
    return selected as string;
  }

  async selectFiles(name: string, extensions: string[]): Promise<string[]> {
    const selected = await openDialog({
      multiple: true,
      filters: [{ name, extensions }],
    });
    const files = Array.isArray(selected) ? selected : selected ? [selected] : [];
    const decoded = OS_TYPE === 'ios' ? files.map((f) => safeDecodePath(f)) : files;
    if (decoded.length > 0) {
      // See the note in selectDirectory above.
      await this.allowPathsInScopes(decoded, false);
    }
    if (OS_TYPE !== 'ios' || files.length === 0) return files;
    // The iOS native copy decodes security-scoped file URLs itself. Returning
    // the scoped path here would decode literal percent escapes twice.
    return this.stagePickedFiles(files.map((file, i) => (isFileURI(file) ? file : decoded[i]!)));
  }

  /**
   * iOS hands the picks over as copies in the app's Inbox and deletes each one
   * about a minute after copying it, so an import of a few hundred books failed
   * on every book it hadn't opened by then (#6297). Copy them into a folder of
   * the app's own while they are all still there (on APFS the copy is a clone).
   * A pick that can't be copied is handed on as it was.
   */
  private async stagePickedFiles(uris: string[]): Promise<string[]> {
    await stalePicksRemoval;
    let dirPath: string;
    try {
      const dir = `${PICKED_FILES_DIR}/${crypto.randomUUID()}`;
      await this.fs.createDir(dir, 'Temp', true);
      dirPath = await join(await this.fs.getPrefix('Temp'), dir);
    } catch (error) {
      console.warn('Failed to create the folder for picked files:', error);
      return uris;
    }
    const dirURI = `file://${dirPath.split('/').map(encodeURIComponent).join('/')}`;
    return Promise.all(
      uris.map(async (uri) => {
        if (!isFileURI(uri)) return uri;
        try {
          const name = new URL(uri).pathname.split('/').pop()!;
          await copyFile(uri, `${dirPath}/${decodeURIComponent(name)}`);
          return `${dirURI}/${name}`;
        } catch (error) {
          console.warn('Failed to copy the picked file:', uri, error);
          return uri;
        }
      }),
    );
  }

  /**
   * Best-effort: ask the Rust side to extend `fs_scope` and
   * `asset_protocol_scope` to cover the given paths. Errors are logged
   * and swallowed because the import path can still succeed via the
   * NativeFile fallback even when scope extension fails.
   */
  async allowPathsInScopes(paths: string[], isDirectory: boolean): Promise<void> {
    try {
      await invoke('allow_paths_in_scopes', { paths, isDirectory });
    } catch (e) {
      console.warn('allow_paths_in_scopes failed:', e);
    }
  }

  async saveFile(
    filename: string,
    content: string | ArrayBuffer | null,
    options?: {
      filePath?: string;
      mimeType?: string;
      share?: boolean;
      sharePosition?: { x: number; y: number; preferredEdge?: 'top' | 'bottom' | 'left' | 'right' };
    },
  ): Promise<boolean> {
    try {
      const ext = filename.split('.').pop() || '';
      // Linux desktop has no system share sheet; Windows WebView2's native
      // share UI (via tauri-plugin-sharekit) blocks the main thread waiting
      // on complete/cancel callbacks that may never fire when the user
      // dismisses the picker, freezing the app (issue #4343). Both fall
      // through to saveDialog instead.
      const wantShare = !this.isLinuxApp && !this.isWindowsApp && (this.isIOSApp || options?.share);
      if (wantShare) {
        let shareablePath = options?.filePath;
        if (!shareablePath) {
          // Write into a Temp SUBDIRECTORY, never the Temp root. On Android the
          // sharekit plugin copies the shared file to `<cacheDir>/<name>` before
          // sharing, and Tauri's Temp dir IS `<cacheDir>` — writing to the root
          // makes that a copy onto itself, whose output stream truncates the
          // source to 0 bytes (the shared image came out 0 KB). A subdirectory
          // gives the plugin's copy a distinct source path. (#4680)
          const shareDir = await this.resolveFilePath('shared', 'Temp');
          await mkdir(shareDir, { recursive: true });
          shareablePath = await this.resolveFilePath(`shared/${filename}`, 'Temp');
          if (typeof content === 'string') {
            await writeTextFile(shareablePath, content);
          } else if (content) {
            await this.writeFile(`shared/${filename}`, 'Temp', content);
          }
        }
        if (this.isIOSApp) {
          // An "Open with" book keeps its already-decoded `file://` URI as its path.
          shareablePath = shareablePath.replace(/^file:\/\//, '');
          // The iOS plugin copies the file to `<tmp>/<name>` and keeps any copy
          // already there, which would share a previous export of the same name.
          const pluginCopy = await this.resolveFilePath(getFilename(shareablePath), 'Temp');
          if (pluginCopy !== shareablePath) await remove(pluginCopy).catch(() => {});
          // It also parses the path with `URL(string:)`, which on iOS 16 fails
          // on a space or non-ASCII character, so hand it an encoded file URL.
          shareablePath = `file://${shareablePath.split('/').map(encodeURIComponent).join('/')}`;
        }
        try {
          await shareFile(shareablePath, {
            mimeType: options?.mimeType || 'application/octet-stream',
            // Anchor the macOS NSSharingServicePicker / iPad popover to
            // the trigger button. Without this, the picker pops at the
            // WebView's top-left corner.
            ...(options?.sharePosition ? { position: options.sharePosition } : {}),
          });
        } catch (error) {
          // The plugin throws on user cancellation (e.g. dismissing the
          // Android share sheet returns "Share cancelled"). That's not a
          // failure — the user explicitly chose not to share, so we must
          // NOT fall back to saveDialog and pop a "Save As..." prompt.
          // Same goes for any other share error: the caller asked for a
          // share sheet, fulfilled or not, the saveDialog flow is a
          // completely different user intent.
          console.warn('shareFile did not complete:', error);
        }
        return true;
      }

      const filePath = await saveDialog({
        defaultPath: filename,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!filePath) return false;

      if (typeof content === 'string') {
        await writeTextFile(filePath, content);
      } else if (content) {
        await writeFile(filePath, new Uint8Array(content));
      }
      return true;
    } catch (error) {
      console.error('Failed to save file:', error);
      return false;
    }
  }

  async saveImageToGallery(
    filename: string,
    content: ArrayBuffer,
    mimeType: string,
  ): Promise<boolean> {
    // MediaStore is Android-only; other platforms keep the saveFile/share path.
    if (!this.isAndroidApp) return false;
    // Every image reaching here is called `image.<ext>`, which left the insert at
    // the mercy of the OEM's duplicate handling. Name each save uniquely instead.
    const galleryName = galleryFileName(filename);
    // Write the bytes to a Temp subdirectory (not the Temp root, mirroring the
    // share path), then hand the path to the native MediaStore insert.
    const shareDir = await this.resolveFilePath('shared', 'Temp');
    await mkdir(shareDir, { recursive: true });
    const srcPath = await this.resolveFilePath(`shared/${galleryName}`, 'Temp');
    try {
      await this.writeFile(`shared/${galleryName}`, 'Temp', content);
      const res = await saveImageToGallery({
        srcPath,
        fileName: galleryName,
        mimeType,
        albumName: 'Readest',
      });
      if (!res.success) {
        // The plugin returns the MediaStore exception here. Dropping it left an
        // OEM-specific insert failure showing up as nothing but a toast.
        console.error('Failed to save image to gallery:', res.error);
      }
      return res.success;
    } catch (error) {
      console.error('Failed to save image to gallery:', error);
      return false;
    } finally {
      // Best-effort cleanup of the staged file.
      await remove(srcPath).catch(() => {});
    }
  }

  async ask(message: string): Promise<boolean> {
    return await ask(message);
  }

  async openDatabase(
    schema: SchemaType,
    path: string,
    base: BaseDir,
    opts?: DatabaseOpts,
  ): Promise<DatabaseService> {
    // Turso doesn't create the parent folder (#7068).
    await ensureDirExists(this.fs, getDirPath(path), base);
    const fullPath = await this.resolveFilePath(path, base);
    const { NativeDatabaseService } = await import('./database/nativeDatabaseService');
    const db = await NativeDatabaseService.open(`sqlite:${fullPath}`, opts);
    const { migrate } = await import('./database/migrate');
    const { getMigrations } = await import('./database/migrations');
    await migrate(db, getMigrations(schema), { key: fullPath });
    return db;
  }

  override async installDatabase(path: string, base: BaseDir, source: File): Promise<void> {
    await this.writeFile(path, base, source);
  }

  async migrate20251029() {
    console.log('Running migration 20251029 to update paths in Images dir...');
    const rootPath = await this.resolveFilePath('..', 'Data');
    const newDir = await this.fs.getPrefix('Images');
    const oldDir = await join(rootPath, 'Images', 'Readest', 'Images');
    const dirToDelete = await join(rootPath, 'Images', 'Readest');

    // Skip silently on fresh installs that never had the legacy layout.
    // copyFiles / deleteDir would otherwise throw `os error 2` when the
    // old directory does not exist, which is harmless but noisy.
    if (!(await this.fs.exists(oldDir, 'None'))) {
      console.log('Migration 20251029: legacy Images/Readest/Images not found, skipping.');
      return;
    }

    await copyFiles(this, oldDir, newDir);

    if (await this.fs.exists(dirToDelete, 'None')) {
      await this.deleteDir(dirToDelete, 'None', true);
    }
  }
}
