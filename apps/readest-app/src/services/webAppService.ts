import { FileSystem, BaseDir, AppPlatform, ResolvedPath, FileItem } from '@/types/system';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import { SchemaType } from '@/services/database/migrate';
import { getOSPlatform, isValidURL } from '@/utils/misc';
import { isSafariBrowser } from '@/utils/ua';
import { getPathFilename, getURLFilename } from '@/utils/path';
import { RemoteFile } from '@/utils/file';
import { removeEntryWhenUnlocked } from '@/utils/opfs';
import { detectViewTransitionGroup, detectViewTransitionsAPI } from '@/utils/viewTransition';
import { isPWA } from './environment';
import { BaseAppService } from './appService';
import { invalidateWebBookCoverPath } from './webBookCovers';
import {
  DATA_SUBDIR,
  LOCAL_BOOKS_SUBDIR,
  LOCAL_DICTIONARIES_SUBDIR,
  LOCAL_FONTS_SUBDIR,
  LOCAL_IMAGES_SUBDIR,
} from './constants';

const basePrefix = async () => '';

const resolvePath = (path: string, base: BaseDir): ResolvedPath => {
  switch (base) {
    case 'Data':
      return { baseDir: 0, basePrefix, fp: `${DATA_SUBDIR}/${path}`, base };
    case 'Books':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_BOOKS_SUBDIR}/${path}`, base };
    case 'Fonts':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_FONTS_SUBDIR}/${path}`, base };
    case 'Images':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_IMAGES_SUBDIR}/${path}`, base };
    case 'Dictionaries':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_DICTIONARIES_SUBDIR}/${path}`, base };
    case 'None':
      return { baseDir: 0, basePrefix, fp: path, base };
    default:
      return { baseDir: 0, basePrefix, fp: `${base}/${path}`, base };
  }
};

const dbName = 'AppFileSystem';
const dbVersion = 1;

// One connection serves every file operation; opening one per call costs a
// round trip each time. It is dropped when the browser closes it or another
// tab asks to upgrade or delete the database.
let connection: Promise<IDBDatabase> | null = null;

function openIndexedDB(): Promise<IDBDatabase> {
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, dbVersion);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) {
        db.createObjectStore('files', { keyPath: 'path' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      const forget = () => {
        if (connection === opening) connection = null;
      };
      db.onversionchange = () => {
        forget();
        db.close();
      };
      db.onclose = forget;
      resolve(db);
    };
    request.onerror = () => {
      if (connection === opening) connection = null;
      reject(request.error);
    };
  });
  connection = opening;
  return opening;
}

async function readStoredContent(path: string): Promise<unknown> {
  const db = await openIndexedDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction('files', 'readonly').objectStore('files').get(path);
    request.onsuccess = () => {
      if (request.result) resolve(request.result.content);
      else reject(new Error(`File not found: ${path}`));
    };
    request.onerror = () => reject(request.error);
  });
}

const indexedDBFileSystem: FileSystem = {
  resolvePath,
  async getPrefix(base: BaseDir) {
    const { basePrefix, fp } = this.resolvePath('', base);
    const basePath = await basePrefix();
    const prefix = fp ? (basePath ? `${basePath}/${fp}` : fp) : basePath;
    return prefix.replace(/\/+$/, '');
  },
  getURL(path: string) {
    if (isValidURL(path)) {
      return path;
    } else {
      return URL.createObjectURL(new Blob([path]));
    }
  },
  async getBlobURL(path: string, base: BaseDir) {
    try {
      const content = await readStoredContent(this.resolvePath(path, base).fp);
      return URL.createObjectURL(
        content instanceof Blob ? content : new Blob([content as BlobPart]),
      );
    } catch {
      return path;
    }
  },
  async getImageURL(path: string) {
    return await this.getBlobURL(path, 'None');
  },
  async openFile(path: string, base: BaseDir, filename?: string, fetcher?: typeof fetch) {
    if (isValidURL(path)) {
      return await new RemoteFile(
        path,
        filename || getURLFilename(path),
        '',
        Date.now(),
        fetcher,
      ).open();
    } else {
      // A stored Blob is handed over as is, so the bytes stay on disk until read.
      const content = await readStoredContent(this.resolvePath(path, base).fp);
      return new File([content as BlobPart], filename || getPathFilename(path));
    }
  },
  async copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir) {
    const { fp: srcFp } = this.resolvePath(srcPath, srcBase);
    const { fp: dstFp } = this.resolvePath(dstPath, dstBase);
    const db = await openIndexedDB();

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');
      const getRequest = store.get(srcFp);

      getRequest.onsuccess = () => {
        const data = getRequest.result;
        if (data) {
          store.put({ path: dstFp, content: data.content });
          resolve();
        } else {
          reject(new Error(`File not found: ${srcFp}`));
        }
      };

      getRequest.onerror = () => reject(getRequest.error);
    });
  },
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB();

    return new Promise<string | ArrayBuffer>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.get(fp);

      request.onsuccess = () => {
        if (request.result) {
          const content = request.result.content;
          // Files are stored as Blobs, whose read can fail (a stored file the
          // browser can no longer read): reject rather than never settle.
          if (mode === 'text') {
            if (content instanceof Blob) {
              content.text().then(resolve, reject);
            } else if (content instanceof ArrayBuffer) {
              resolve(new TextDecoder().decode(content));
            } else {
              resolve(content);
            }
          } else {
            if (content instanceof Blob) {
              content.arrayBuffer().then(resolve, reject);
            } else if (content instanceof ArrayBuffer) {
              resolve(content);
            } else if (typeof content === 'string') {
              resolve(new TextEncoder().encode(content).buffer as ArrayBuffer);
            } else {
              reject(new Error('Unsupported content type in IndexedDB'));
            }
          }
        } else {
          reject(new Error(`File not found: ${fp}`));
        }
      };

      request.onerror = () => reject(request.error);
    });
  },
  async writeFile(path: string, base: BaseDir, content: string | ArrayBuffer | File) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB();

    // IndexedDB can return a Blob handle for size lookups without copying its bytes.
    // A browser File is stored as a slice, which IndexedDB copies without reading
    // it into memory; File subclasses supply their contents through arrayBuffer().
    const storedContent =
      typeof content === 'string'
        ? content
        : content instanceof File && content.constructor === File
          ? content.slice()
          : new Blob([content instanceof File ? await content.arrayBuffer() : content]);
    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');

      store.put({ path: fp, content: storedContent });

      transaction.oncomplete = () => {
        invalidateWebBookCoverPath(fp);
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async removeFile(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB();

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');

      store.delete(fp);

      transaction.oncomplete = () => {
        invalidateWebBookCoverPath(fp);
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async createDir(path: string, base: BaseDir) {
    return await this.writeFile(path, base, '');
  },
  async removeDir(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB();

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');
      // Stop at the first nonmatching key, including when the prefix has a
      // trailing slash or a suffix begins with U+FFFF.
      const request = store.openKeyCursor(IDBKeyRange.lowerBound(fp));

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || typeof cursor.key !== 'string' || !cursor.key.startsWith(fp)) return;
        store.delete(cursor.key);
        cursor.continue();
      };

      transaction.oncomplete = () => {
        invalidateWebBookCoverPath(fp, true);
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async readDir(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const prefix = fp.endsWith('/') ? fp : `${fp}/`;
    const db = await openIndexedDB();

    return new Promise<FileItem[]>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      // Keys are file paths: constrain to the directory prefix instead of
      // materializing the whole store (every book blob) per listing — an
      // unbounded getAll() here cost seconds per call on large libraries.
      const request = store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`, false, true));

      request.onsuccess = () => {
        const files = request.result as { path: string; content: string | ArrayBuffer | Blob }[];
        resolve(
          files
            .filter((file) => file.path.startsWith(prefix))
            .map((file) => ({
              path: file.path.slice(prefix.length),
              size:
                file.content instanceof Blob
                  ? file.content.size
                  : typeof file.content === 'string'
                    ? file.content.length
                    : file.content instanceof ArrayBuffer
                      ? file.content.byteLength
                      : 0,
            })),
        );
      };

      request.onerror = () => reject(request.error);
    });
  },
  async exists(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB();

    return new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.getKey(fp);

      request.onsuccess = () => resolve(request.result !== undefined);
      request.onerror = () => reject(request.error);
    });
  },
  async stats(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const content = await readStoredContent(fp);
    const size =
      content instanceof Blob
        ? content.size
        : typeof content === 'string'
          ? content.length
          : content instanceof ArrayBuffer
            ? content.byteLength
            : 0;
    return {
      isFile: true,
      isDirectory: false,
      size,
      mtime: null,
      atime: null,
      birthtime: null,
    };
  },
};

// The Books folder lives in the origin private file system when the browser can
// write to it (no createWritable before Safari 26, no OPFS in Firefox private
// windows). IndexedDB refuses a record over about 1 GiB in Firefox (#8367) and
// hands a whole book back in memory to open it. Books saved in IndexedDB before
// stay readable there, and the other folders stay in IndexedDB.
let opfsRoot: Promise<FileSystemDirectoryHandle | null> | undefined;
const getOpfsRoot = () =>
  (opfsRoot ??= (async () => {
    try {
      if (!('createWritable' in FileSystemFileHandle.prototype)) return null;
      return await navigator.storage.getDirectory();
    } catch {
      return null;
    }
  })());

const isBooksPath = (fp: string) =>
  fp === LOCAL_BOOKS_SUBDIR || fp.startsWith(`${LOCAL_BOOKS_SUBDIR}/`);

/** The OPFS root for a path in Books, or null when the path stays in IndexedDB. */
const getBooksOpfsRoot = async (fp: string) => (isBooksPath(fp) ? await getOpfsRoot() : null);

const getOpfsDir = async (root: FileSystemDirectoryHandle, segments: string[], create = false) => {
  let dir = root;
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment, { create });
  return dir;
};

const splitPath = (fp: string) => {
  const segments = fp.split('/').filter(Boolean);
  return { segments, name: segments.pop() };
};

const getOpfsEntry = async (fp: string) => {
  const root = await getBooksOpfsRoot(fp);
  const { segments, name } = splitPath(fp);
  if (!root || !name) return null;
  try {
    const dir = await getOpfsDir(root, segments);
    return await dir.getFileHandle(name).catch(() => dir.getDirectoryHandle(name));
  } catch {
    return null;
  }
};

const removeOpfsEntry = async (fp: string) => {
  const root = await getBooksOpfsRoot(fp);
  const { segments, name } = splitPath(fp);
  if (!root || !name) return;
  try {
    await (await getOpfsDir(root, segments)).removeEntry(name, { recursive: true });
  } catch (error) {
    if ((error as DOMException).name !== 'NotFoundError') throw error;
  }
};

const listOpfsFiles = async (dir: FileSystemDirectoryHandle, prefix = ''): Promise<FileItem[]> => {
  // The async-iteration members are missing from the DOM lib typings.
  const entries = (
    dir as unknown as {
      values(): AsyncIterable<FileSystemFileHandle | FileSystemDirectoryHandle>;
    }
  ).values();
  const items: FileItem[] = [];
  for await (const entry of entries) {
    const path = `${prefix}${entry.name}`;
    if (entry.kind === 'file') items.push({ path, size: (await entry.getFile()).size });
    else items.push(...(await listOpfsFiles(entry, `${path}/`)));
  }
  return items;
};

const writeWebFile = async (path: string, base: BaseDir, content: string | ArrayBuffer | File) => {
  const { fp } = resolvePath(path, base);
  const root = await getBooksOpfsRoot(fp);
  const { segments, name } = splitPath(fp);
  if (!root || !name) return indexedDBFileSystem.writeFile(path, base, content);
  // Writes to one path take turns, across tabs too: a failed write's cleanup
  // would otherwise delete the file another write just saved there.
  await navigator.locks.request(`opfs:${fp}`, async () => {
    const dir = await getOpfsDir(root, segments, true);
    const existed = await dir.getFileHandle(name).then(
      () => true,
      () => false,
    );
    const handle = await dir.getFileHandle(name, { create: true });
    try {
      // File subclasses such as RemoteFile supply their bytes through their own stream.
      if (content instanceof File && content.constructor !== File) {
        await content.stream().pipeTo(await handle.createWritable());
      } else {
        // The browser can copy a local File directly without piping chunks through JS.
        const writable = await handle.createWritable();
        try {
          await writable.write(content);
          await writable.close();
        } catch (error) {
          await writable.abort().catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      // An empty new file would pass exists() and hide a copy in IndexedDB.
      if (!existed) await removeEntryWhenUnlocked(dir, name);
      throw error;
    }
  });
  // A failed cleanup must not report a failed save once the OPFS copy is readable.
  await indexedDBFileSystem.removeFile(path, base).catch(() => {});
};

// Imports save several books at once: a request already open is shared.
let persistRequest: Promise<boolean> | null = null;
/** Whether the site has persistent storage, asking for it when it has not. */
const requestPersistence = async () => {
  if (await navigator.storage.persisted()) return true;
  persistRequest ??= navigator.storage
    .persist()
    .catch(() => false)
    .finally(() => {
      persistRequest = null;
    });
  return persistRequest;
};

const webFileSystem: FileSystem = {
  ...indexedDBFileSystem,
  async getBlobURL(path: string, base: BaseDir) {
    const entry = await getOpfsEntry(this.resolvePath(path, base).fp);
    // The file is handed over as is, so its bytes stay on disk until shown.
    if (entry?.kind === 'file') return URL.createObjectURL(await entry.getFile());
    return indexedDBFileSystem.getBlobURL.call(this, path, base);
  },
  async openFile(path: string, base: BaseDir, filename?: string, fetcher?: typeof fetch) {
    const entry = isValidURL(path) ? null : await getOpfsEntry(this.resolvePath(path, base).fp);
    if (entry?.kind === 'file') {
      // Backed by the file on disk: a large book is never read into memory whole.
      const file = await entry.getFile();
      return new File([file], filename || file.name);
    }
    return indexedDBFileSystem.openFile.call(this, path, base, filename, fetcher);
  },
  async copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir) {
    await this.writeFile(dstPath, dstBase, await this.openFile(srcPath, srcBase));
  },
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const entry = await getOpfsEntry(this.resolvePath(path, base).fp);
    if (entry?.kind === 'file') {
      const file = await entry.getFile();
      return mode === 'text' ? file.text() : file.arrayBuffer();
    }
    return indexedDBFileSystem.readFile(path, base, mode);
  },
  async writeFile(path: string, base: BaseDir, content: string | ArrayBuffer | File) {
    try {
      await writeWebFile(path, base, content);
    } catch (error) {
      // Firefox holds a site to 10 GB until it has persistent storage: ask for
      // it when a write runs out of room, and write once more if it is granted.
      if ((error as DOMException | null)?.name !== 'QuotaExceededError') throw error;
      if (!(await requestPersistence())) throw error;
      await writeWebFile(path, base, content);
    }
  },
  async removeFile(path: string, base: BaseDir) {
    await removeOpfsEntry(this.resolvePath(path, base).fp);
    await indexedDBFileSystem.removeFile(path, base);
  },
  async createDir(path: string, base: BaseDir, recursive?: boolean) {
    const { fp } = this.resolvePath(path, base);
    const root = await getBooksOpfsRoot(fp);
    if (!root) return indexedDBFileSystem.createDir(path, base, recursive);
    await getOpfsDir(root, fp.split('/').filter(Boolean), true);
  },
  async removeDir(path: string, base: BaseDir, recursive?: boolean) {
    await removeOpfsEntry(this.resolvePath(path, base).fp);
    await indexedDBFileSystem.removeDir(path, base, recursive);
  },
  async readDir(path: string, base: BaseDir, extensions?: string[]) {
    const entry = await getOpfsEntry(this.resolvePath(path, base).fp);
    const saved = await indexedDBFileSystem.readDir(path, base, extensions);
    if (entry?.kind !== 'directory') return saved;
    const files = await listOpfsFiles(entry);
    const paths = new Set(files.map((file) => file.path));
    return files.concat(saved.filter((file) => !paths.has(file.path)));
  },
  async exists(path: string, base: BaseDir) {
    return (
      !!(await getOpfsEntry(this.resolvePath(path, base).fp)) ||
      indexedDBFileSystem.exists(path, base)
    );
  },
  async stats(path: string, base: BaseDir) {
    const entry = await getOpfsEntry(this.resolvePath(path, base).fp);
    if (!entry) return indexedDBFileSystem.stats(path, base);
    const isFile = entry.kind === 'file';
    const size = isFile ? (await entry.getFile()).size : 0;
    return { isFile, isDirectory: !isFile, size, mtime: null, atime: null, birthtime: null };
  },
};

/**
 * Blob URLs for several books' covers: those in OPFS straight from their files,
 * the rest read in one IndexedDB transaction. A cover that can't be read gives
 * its path, as getBlobURL does.
 */
export async function readWebBookCovers(hashes: string[]): Promise<string[]> {
  const paths = hashes.map((hash) => `${LOCAL_BOOKS_SUBDIR}/${hash}/cover.png`);
  const urls = [...paths];
  const root = await getOpfsRoot();
  const books = root
    ? await getOpfsDir(root, splitPath(`${LOCAL_BOOKS_SUBDIR}/x`).segments).catch(() => null)
    : null;
  const missing: number[] = [];
  await Promise.all(
    hashes.map(async (hash, index) => {
      try {
        if (!books) throw new Error('No OPFS');
        const dir = await books.getDirectoryHandle(hash);
        urls[index] = URL.createObjectURL(await (await dir.getFileHandle('cover.png')).getFile());
      } catch {
        missing.push(index);
      }
    }),
  );
  if (!missing.length) return urls;
  let db: IDBDatabase;
  try {
    db = await openIndexedDB();
  } catch {
    return urls;
  }
  return new Promise((resolve) => {
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction('files', 'readonly');
    } catch {
      resolve(urls);
      return;
    }
    const store = transaction.objectStore('files');
    for (const index of missing) {
      const request = store.get(paths[index]!);
      request.onsuccess = () => {
        const content = request.result?.content;
        if (request.result) {
          urls[index] = URL.createObjectURL(
            content instanceof Blob ? content : new Blob([content as BlobPart]),
          );
        }
      };
      request.onerror = (event) => event.preventDefault();
    }
    transaction.oncomplete = () => resolve(urls);
    transaction.onabort = () => resolve(urls);
  });
}

export class WebAppService extends BaseAppService {
  fs = webFileSystem;
  override isMobile = ['android', 'ios'].includes(getOSPlatform());
  override appPlatform = 'web' as AppPlatform;
  override supportsCanvasContext2DFilter = !isSafariBrowser();
  override supportsViewTransitionsAPI = detectViewTransitionsAPI();
  override supportsViewTransitionGroup = detectViewTransitionGroup();
  override hasSafeAreaInset = isPWA();

  override async init() {
    const settings = await this.loadSettings();
    await this.prepareBooksDir();
    try {
      const lastMigrationVersion = settings.migrationVersion || 0;

      await super.runMigrations(lastMigrationVersion, settings);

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

  async setCustomRootDir() {
    // No-op in web environment
  }

  async selectDirectory(): Promise<string> {
    throw new Error('selectDirectory is not supported in browser');
  }

  async selectFiles(): Promise<string[]> {
    throw new Error('selectFiles is not supported in browser');
  }

  async saveFile(
    filename: string,
    content: string | ArrayBuffer | null,
    options?: {
      filePath?: string;
      mimeType?: string;
      share?: boolean;
      // Web ignores `sharePosition` — `navigator.share()` anchors itself
      // natively to the calling element on Safari / iOS.
      sharePosition?: { x: number; y: number; preferredEdge?: 'top' | 'bottom' | 'left' | 'right' };
    },
  ): Promise<boolean> {
    const mimeType = options?.mimeType || 'application/octet-stream';
    // Web has no filesystem path to read from, so `null` content (only the
    // native-only "Send" flow passes it) degrades to an empty body.
    const body = content ?? '';
    if (
      options?.share &&
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function'
    ) {
      let shareData: ShareData | null = null;
      try {
        const file = new File([body], filename, { type: mimeType });
        const candidate: ShareData = { files: [file], title: filename };
        if (typeof navigator.canShare !== 'function' || navigator.canShare(candidate)) {
          shareData = candidate;
        }
      } catch (error) {
        // File constructor unavailable or rejected the input; fall through to download.
        console.warn('Failed to build share file; falling back to download:', error);
      }
      if (shareData) {
        try {
          await navigator.share(shareData);
          return true;
        } catch (error) {
          // AbortError = user dismissed the sheet; respect that as an explicit
          // "don't share" choice. Any other error (e.g., NotAllowedError on
          // desktop Chrome where canShare lies about file support) means the
          // share never happened — fall through to the download fallback.
          if ((error as DOMException)?.name === 'AbortError') {
            return true;
          }
          console.warn('navigator.share failed; falling back to download:', error);
        }
      }
    }
    try {
      const blob = new Blob([body], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return true;
    } catch (error) {
      console.error('Failed to save file:', error);
      return false;
    }
  }

  // No system photo gallery on the web; callers fall back to the saveFile flow.
  async saveImageToGallery(): Promise<boolean> {
    return false;
  }

  async ask(message: string): Promise<boolean> {
    return window.confirm(message);
  }

  async openDatabase(
    schema: SchemaType,
    path: string,
    base: BaseDir,
    opts?: DatabaseOpts,
  ): Promise<DatabaseService> {
    const fullPath = await this.resolveFilePath(path, base);
    // OPFS `getFileHandle` rejects names containing path separators, and the
    // Turso WASM connector passes the whole string as a single OPFS handle
    // name without traversing directories. Flatten to a safe single segment.
    const opfsName = fullPath.replace(/[/\\]+/g, '_').replace(/^_+/, '');
    const { WebDatabaseService } = await import('./database/webDatabaseService');
    const db = await WebDatabaseService.open(opfsName, opts);
    const { migrate } = await import('./database/migrate');
    const { getMigrations } = await import('./database/migrations');
    await migrate(db, getMigrations(schema));
    return db;
  }

  override async installDatabase(path: string, base: BaseDir, source: File): Promise<void> {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(await this.opfsDatabaseName(path, base), {
      create: true,
    });
    const writable = await handle.createWritable();
    await source.stream().pipeTo(writable);
  }

  private async opfsDatabaseName(path: string, base: BaseDir): Promise<string> {
    const fullPath = await this.resolveFilePath(path, base);
    return fullPath.replace(/[/\\]+/g, '_').replace(/^_+/, '');
  }

  override async databaseExists(path: string, base: BaseDir): Promise<boolean> {
    try {
      const root = await navigator.storage.getDirectory();
      await root.getFileHandle(await this.opfsDatabaseName(path, base));
      return true;
    } catch {
      return false;
    }
  }

  override async deleteDatabase(path: string, base: BaseDir): Promise<void> {
    const name = await this.opfsDatabaseName(path, base);
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(name).catch(() => {});
    await root.removeEntry(`${name}-wal`).catch(() => {});
  }
}
