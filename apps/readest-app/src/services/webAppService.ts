import { FileSystem, BaseDir, AppPlatform, ResolvedPath, FileItem } from '@/types/system';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import type { Book } from '@/types/book';
import { SchemaType } from '@/services/database/migrate';
import { getOSPlatform, isValidURL } from '@/utils/misc';
import { isSafariBrowser } from '@/utils/ua';
import { getPathFilename, getURLFilename } from '@/utils/path';
import { RemoteFile } from '@/utils/file';
import { removeEntryWhenUnlocked } from '@/utils/opfs';
import { detectViewTransitionGroup, detectViewTransitionsAPI } from '@/utils/viewTransition';
import { isPWA } from './environment';
import { openBookExport } from './bookService';
import { BaseAppService, type SaveFileOptions } from './appService';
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

// Share the pending open too: a shelf requests many covers in the same turn.
let connection: Promise<IDBDatabase> | undefined;

function openIndexedDB() {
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
      const release = () => {
        if (connection === opening) connection = undefined;
      };
      db.onclose = release;
      db.onversionchange = () => {
        release();
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  connection = opening;
  opening.catch(() => {
    connection = undefined;
  });
  return opening;
}

async function readFiles<T>(read: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openIndexedDB();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('files');
    const request = read(tx.objectStore('files'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

async function readStoredContent(fp: string): Promise<unknown> {
  const file = await readFiles((store) => store.get(fp));
  if (!file) throw new Error(`File not found: ${fp}`);
  return file.content;
}

function storedFolder(fp: string) {
  const dir = fp.replace(/\/$/, '');
  const prefix = `${dir}/`;
  return { prefix, range: IDBKeyRange.bound(prefix, `${dir}0`, false, true) };
}

function storedSize(content: unknown) {
  if (content instanceof Blob) return content.size;
  if (content instanceof ArrayBuffer) return content.byteLength;
  return typeof content === 'string' ? content.length : 0;
}

async function updateStoredFiles(write: (store: IDBObjectStore) => void) {
  const db = await openIndexedDB();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('files', 'readwrite');
    write(transaction.objectStore('files'));
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

function deleteStoredFiles(...keys: (string | IDBKeyRange)[]) {
  return updateStoredFiles((store) => {
    for (const key of keys) store.delete(key);
  });
}

const indexedDBFileSystem: Omit<FileSystem, 'copyFile'> = {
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
      const content = await this.readFile(path, base, 'binary');
      return URL.createObjectURL(new Blob([content]));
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
      const content = await this.readFile(path, base, 'binary');
      return new File([content], filename || getPathFilename(path));
    }
  },
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const { fp } = this.resolvePath(path, base);
    const content = await readStoredContent(fp);
    if (content instanceof Blob) return mode === 'text' ? content.text() : content.arrayBuffer();
    if (content instanceof ArrayBuffer) {
      return mode === 'text' ? new TextDecoder().decode(content) : content;
    }
    if (typeof content === 'string') {
      return mode === 'text' ? content : new TextEncoder().encode(content).buffer;
    }
    throw new Error('Unsupported content type in IndexedDB');
  },
  async writeFile(path: string, base: BaseDir, content: string | ArrayBuffer | File) {
    const { fp } = this.resolvePath(path, base);
    const data = content instanceof File ? await content.arrayBuffer() : content;
    return updateStoredFiles((store) => store.put({ path: fp, content: data }));
  },
  removeFile(path: string, base: BaseDir) {
    return deleteStoredFiles(this.resolvePath(path, base).fp);
  },
  async createDir(path: string, base: BaseDir) {
    return await this.writeFile(path, base, '');
  },
  removeDir(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    if (!fp) return deleteStoredFiles(IDBKeyRange.lowerBound(''));
    const dir = fp.replace(/\/$/, '');
    // Delete the marker and its descendants without reading any book bytes.
    // '0' immediately follows '/' in key order, so a sibling like book0 survives.
    return deleteStoredFiles(fp, IDBKeyRange.bound(`${dir}/`, `${dir}0`, false, true));
  },
  async readDir(path: string, base: BaseDir) {
    const { prefix, range } = storedFolder(this.resolvePath(path, base).fp);
    const files = await readFiles((store) => store.getAll(range));
    return files.map((file) => ({
      path: file.path.slice(prefix.length),
      size: storedSize(file.content),
    }));
  },
  async exists(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    return (await readFiles((store) => store.getKey(fp))) !== undefined;
  },
  async stats(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const size = storedSize(await readStoredContent(fp));
    return { isFile: true, isDirectory: false, size, mtime: null, atime: null, birthtime: null };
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
    const existing = await dir.getFileHandle(name).catch((error) => {
      if (error.name !== 'NotFoundError') throw error;
    });
    const handle = existing ?? (await dir.getFileHandle(name, { create: true }));
    try {
      // Chromium copies a local File faster in one write. Firefox streams faster,
      // and a RemoteFile has its bytes only in stream(). The writable replaces the
      // old file only once it closes, and a failed write lets go of the file.
      const localFile = content instanceof File && content.stream === File.prototype.stream;
      if (localFile && navigator.userAgent.includes('Chrome/')) {
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
      } else {
        const source = content instanceof File ? content.stream() : new Blob([content]).stream();
        await source.pipeTo(await handle.createWritable());
      }
    } catch (error) {
      // An empty new file would pass exists() and hide a copy in IndexedDB.
      if (!existing) await removeEntryWhenUnlocked(dir, name);
      throw error;
    }
  });
  // A copy saved before OPFS would otherwise linger in IndexedDB.
  await indexedDBFileSystem.removeFile(path, base);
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
    const { fp } = this.resolvePath(path, base);
    const entry = await getOpfsEntry(fp);
    if (entry?.kind === 'file') {
      // Writes wait for the read: Chromium fails the read of a file replaced
      // after getFile(), and a book's config then opened as an empty one.
      return navigator.locks.request(`opfs:${fp}`, { mode: 'shared' }, async () => {
        const file = await entry.getFile();
        return mode === 'text' ? file.text() : file.arrayBuffer();
      });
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
  async findFileByExtension(path, base, extension) {
    const { fp } = this.resolvePath(path, base);
    const entry = await getOpfsEntry(fp);
    if (entry?.kind === 'directory') {
      const match = (await listOpfsFiles(entry)).find((file) => file.path.endsWith(extension));
      if (match) return match.path;
    }
    // A legacy book can be stored under a different title. Only read its name.
    const { prefix, range } = storedFolder(fp);
    const keys = await readFiles((store) => store.getAllKeys(range));
    const key = keys.find(
      (path): path is string => typeof path === 'string' && path.endsWith(extension),
    );
    return key?.slice(prefix.length);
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

  override async exportBook(book: Book) {
    const { source, file, filename, mimeType } = await openBookExport(this.fs, book);
    // RemoteFile fetches its contents on demand. A local File is already a Blob.
    const content = source.kind === 'url' ? await file.arrayBuffer() : file;
    return this.saveFile(filename, content, { mimeType });
  }

  async saveFile(
    filename: string,
    content: string | ArrayBuffer | File | null,
    options?: SaveFileOptions,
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
    // Tabs restored together open a database together: one at a time upgrades it.
    await navigator.locks.request(`migrate:${opfsName}`, () => migrate(db, getMigrations(schema)));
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
