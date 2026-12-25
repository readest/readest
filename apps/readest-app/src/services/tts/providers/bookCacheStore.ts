// Per-book persistent TTS cache binding (see the design doc
// .agents/plans/2026-07-13-tts-cache-sqlite-packs.md): each book gets its
// own database under Cache/tts-cache/<book_hash>/, opened lazily on the
// first synthesize of a TTS session and closed when the client shuts down.
// Every failure path degrades to "no cache": playback must never depend on
// the cache working.
//
// The store also gets a pack filesystem so fully cached sections compact
// into one MP3 pack file each: plugin-fs under AppCache on Tauri platforms,
// OPFS in the browser (where supported). Compaction runs debounced after
// manifest updates and once more at session close.

import { isTauriAppPlatform } from '@/services/environment';
import type { BookDataListings } from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import type { DatabaseService } from '@/types/database';
import type { AppService } from '@/types/system';
import type { SectionMark, TTSCacheEntry, TTSCacheStore } from './cache';
import { sweepTTSCaches, touchTTSCacheMeta } from './cacheSweep';
import { createOpfsPackFs } from './opfsPackFs';
import { SqliteTTSCacheStore, TTSPackFs } from './sqliteCacheStore';

const CONFIG_KEY = 'readest-tts-cache';
const DEFAULT_BUDGET_MB = 200;
const COMPACT_DEBOUNCE_MS = 30_000;
const DOWNLOADS_MARKER = 'downloads.json';

// The sync round in flight per book, shared by every store of that book.
const syncRounds = new Map<string, Promise<void>>();
// A saved pack record stays pending until its cloud publication succeeds.
const pendingPackPublications = new Set<string>();
// What a book's rounds share between opens: the destinations, so a folder is
// prepared once, and their listings, so a push round lists nothing new. An
// open starts a new session; a download's push rounds (one per finished
// section) reuse it.
const syncSessions = new Map<
  string,
  { destinations: Map<string, BookDataDestination>; listings: BookDataListings }
>();

export interface TTSCacheConfig {
  enabled: boolean;
  budgetMB: number;
}

// localStorage-backed like the other TTS preferences (TTSUtils); a settings
// UI can edit the same key later.
export const getTTSCacheConfig = (): TTSCacheConfig => {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<TTSCacheConfig>) : {};
    return {
      enabled: parsed.enabled !== false,
      budgetMB: typeof parsed.budgetMB === 'number' ? parsed.budgetMB : DEFAULT_BUDGET_MB,
    };
  } catch {
    return { enabled: true, budgetMB: DEFAULT_BUDGET_MB };
  }
};

// Applies to TTS sessions started after the change (the client reads the
// config when it is constructed).
export const setTTSCacheConfig = (config: TTSCacheConfig): void => {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Storage full or unavailable; the default config keeps applying.
  }
};

// Bytes per plugin-fs call. On Android a binary IPC payload travels as a JSON
// array with one number per byte, so a whole pack in one call (a long chapter
// is 100+ MB) froze the page for minutes and took the app process to several
// GB before the OS killed it. Small slices keep each message a few MB.
export const PACK_IO_CHUNK_BYTES = 256 * 1024;

// Pack file IO under AppCache via plugin-fs (native platforms only). The
// plugin modules load lazily so the web bundle never pulls them in.
export const createNativePackFs = (dir: string, bookHash: string): TTSPackFs => ({
  // Compaction: Rust writes the pack from the book's cache.db and packs, so
  // the audio never crosses the bridge. write() stays for synced packs.
  async writeParts(name, parts) {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<number[]>('tts_write_pack', { bookHash, name, parts });
  },
  async write(name, data) {
    const { writeFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    // writeFile, not a FileHandle: FileHandle.write sends its bytes as JSON
    // numbers on every platform, writeFile as a raw body on desktop and iOS.
    // The first slice replaces the file, the rest append. They never create
    // it: if pack GC removed it meanwhile, fail rather than write a short pack.
    const path = `${dir}/${name}`;
    const baseDir = BaseDirectory.AppCache;
    await writeFile(path, data.subarray(0, PACK_IO_CHUNK_BYTES), { baseDir });
    for (let start = PACK_IO_CHUNK_BYTES; start < data.length; start += PACK_IO_CHUNK_BYTES) {
      await writeFile(path, data.subarray(start, start + PACK_IO_CHUNK_BYTES), {
        append: true,
        create: false,
        baseDir,
      });
    }
  },
  async rename(from, to) {
    const { rename, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    await rename(`${dir}/${from}`, `${dir}/${to}`, {
      oldPathBaseDir: BaseDirectory.AppCache,
      newPathBaseDir: BaseDirectory.AppCache,
    });
  },
  async readRange(name, offset, length) {
    const { open, BaseDirectory, SeekMode } = await import('@tauri-apps/plugin-fs');
    const file = await open(`${dir}/${name}`, { read: true, baseDir: BaseDirectory.AppCache });
    try {
      await file.seek(offset, SeekMode.Start);
      const buffer = new Uint8Array(length);
      let read = 0;
      while (read < length) {
        const n = await file.read(
          buffer.subarray(read, Math.min(read + PACK_IO_CHUNK_BYTES, length)),
        );
        if (!n) break;
        read += n;
      }
      if (read !== length) throw new Error(`short pack read: ${read}/${length}`);
      return buffer.buffer as ArrayBuffer;
    } finally {
      await file.close();
    }
  },
  async readSidecar(name) {
    try {
      const { readTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
      const text = await readTextFile(`${dir}/${name}`, { baseDir: BaseDirectory.AppCache });
      const parsed = JSON.parse(text);
      return parsed && Array.isArray(parsed.entries) ? parsed : null;
    } catch {
      return null;
    }
  },
  async remove(name) {
    const { remove, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    await remove(`${dir}/${name}`, { baseDir: BaseDirectory.AppCache });
  },
  async list() {
    const { readDir, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const entries = await readDir(dir, { baseDir: BaseDirectory.AppCache });
    return entries.filter((entry) => entry.isFile).map((entry) => entry.name);
  },
});

// The per-book store every synthetic engine of one reader shares: each opens
// the same `cache.db`, and OPFS sync access handles are exclusive, so two
// stores on one book would fight. Entries are namespaced by provider id.
// Null when there is no app context or the user turned the cache off.
export const createBookTTSCacheStore = (
  appService: AppService | null | undefined,
  getBookHash: () => string | null,
): BookTTSCacheStore | null => {
  const cacheConfig = getTTSCacheConfig();
  if (!appService || !cacheConfig.enabled) return null;
  return new BookTTSCacheStore(appService, getBookHash, cacheConfig.budgetMB * 1024 * 1024);
};

type OpenCache = { db: DatabaseService; store: SqliteTTSCacheStore; canPack: boolean };

// The reader and a library download can overlap. OPFS gives them one
// exclusive handle, so only the last user can checkpoint and close it.
type SharedCache = {
  opening: Promise<OpenCache | null>;
  users: Set<BookTTSCacheStore>;
  closing?: Promise<void>;
};
const openCaches = new WeakMap<AppService, Map<string, SharedCache>>();

export class BookTTSCacheStore implements TTSCacheStore {
  #appService: AppService;
  // The book key lands on the controller after construction (init()), so the
  // hash resolves lazily at first use.
  #getBookHash: () => string | null;
  #budgetBytes: number;
  #opening: Promise<OpenCache | null> | null = null;
  #openedHash: string | null = null;
  #closing: Promise<void> | null = null;
  #compactTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #importListeners = new Set<(keys: string[]) => void>();

  constructor(appService: AppService, getBookHash: () => string | null, budgetBytes: number) {
    this.#appService = appService;
    this.#getBookHash = getBookHash;
    this.#budgetBytes = budgetBytes;
  }

  #open() {
    if (this.#closing) return this.#closing.then(() => null);
    if (this.#opening) return this.#opening;
    const bookHash = this.#getBookHash();
    if (!bookHash) {
      // No book hash yet (the key binds to the controller on view attach):
      // the cache cannot open, so every op silently no-ops. Surfacing this
      // makes "downloads never persist" diagnosable instead of invisible.
      console.warn('TTS cache not opened: no book hash available yet');
      return Promise.resolve(null);
    }
    this.#openedHash = bookHash;
    const caches = openCaches.get(this.#appService) ?? new Map<string, SharedCache>();
    openCaches.set(this.#appService, caches);
    const cached = caches.get(bookHash);
    if (cached && !cached.closing) {
      cached.users.add(this);
      this.#opening = cached.opening;
      return this.#opening;
    }
    const users = new Set<BookTTSCacheStore>([this]);
    this.#opening = (async () => {
      try {
        await cached?.closing;
        const dir = `tts-cache/${bookHash}`;
        await this.#appService.createDir(dir, 'Cache', true);
        let packFs: TTSPackFs | undefined;
        if (isTauriAppPlatform()) {
          const packsDir = `${dir}/packs`;
          await this.#appService.createDir(packsDir, 'Cache', true);
          packFs = createNativePackFs(packsDir, bookHash);
        } else {
          packFs = await createOpfsPackFs(`${dir}/packs`);
        }
        // 'tts-cache' has no registered migrations; the store owns its DDL.
        const db = await this.#appService.openDatabase('tts-cache', `${dir}/cache.db`, 'Cache');
        const store = new SqliteTTSCacheStore(db, { budgetBytes: this.#budgetBytes, packFs });
        // Before the pull below, so its imports reach the listeners.
        store.onImported((keys) => {
          for (const user of users) {
            for (const listener of user.#importListeners) listener(keys);
          }
        });
        // Reconcile the durable marker before a cross-book sweep. A crash can
        // occur between pinning SQLite rows and writing the marker; the next
        // open repairs that gap before eviction is allowed to inspect it.
        await this.#syncDownloadMarker(bookHash, store);
        // Sweep tmp files from crashed compactions and packs whose rows were
        // evicted before the file delete landed. Concurrent-safe: only files
        // unknown to the database are touched.
        void store.gcPackFiles().catch(() => {});
        // Stamp this book as in use, then enforce the cross-book budget by
        // deleting whole least-recently-used book caches (this book exempt).
        void touchTTSCacheMeta(this.#appService, bookHash).then(() =>
          sweepTTSCaches(this.#appService, bookHash, this.#budgetBytes),
        );
        // Adopt packs other devices produced (existence-checked, validated
        // on import), then upload local packs the remote lacks, such as ones
        // compacted before sync was turned on. Fire-and-forget like all cache
        // housekeeping.
        this.#syncPacks(bookHash, store, 'both');
        return { db, store, canPack: !!packFs };
      } catch (err) {
        if (caches.get(bookHash)?.users === users) caches.delete(bookHash);
        console.warn('TTS cache unavailable for this session', err);
        return null;
      }
    })();
    caches.set(bookHash, { opening: this.#opening, users });
    return this.#opening;
  }

  onImported(listener: (keys: string[]) => void): void {
    this.#importListeners.add(listener);
  }

  async open(): Promise<void> {
    await this.#open();
  }

  // Playback can continue without a cache. A requested download needs
  // both the database and storage for the completed chapter.
  async canStoreDownloads(): Promise<boolean> {
    return !!(await this.#open())?.canPack;
  }

  async get(key: string): Promise<TTSCacheEntry | null> {
    const opened = await this.#open();
    return opened ? opened.store.get(key) : null;
  }

  async cachedKeys(keys: string[]): Promise<Set<string>> {
    const opened = await this.#open();
    return opened ? opened.store.cachedKeys(keys) : new Set();
  }

  async put(
    key: string,
    entry: TTSCacheEntry,
    meta?: { provider?: string; voice?: string },
  ): Promise<void> {
    const opened = await this.#open();
    await opened?.store.put(key, entry, meta);
  }

  async registerSectionMarks(section: number, marks: SectionMark[]): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    await opened.store.registerSectionMarks(section, marks);
    this.#scheduleCompact();
  }

  async recordMarkKey(
    section: number,
    ordinal: number,
    key: string,
    leadKeys?: string[],
  ): Promise<void> {
    const opened = await this.#open();
    await opened?.store.recordMarkKey(section, ordinal, key, leadKeys);
  }

  async recordMarkKeys(
    section: number,
    marks: { ordinal: number; key: string; leadKeys?: string[] }[],
  ): Promise<void> {
    const opened = await this.#open();
    await opened?.store.recordMarkKeys(section, marks);
  }

  async beginDownloadSections(sections: number[]): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    const bookHash = this.#getBookHash();
    if (!bookHash) return;
    // Write the eviction guard first. A crash may leave a harmless stale
    // marker, but must never leave pinned SQLite rows exposed to another
    // book's concurrent cross-cache sweep.
    await this.#appService.writeFile(
      `tts-cache/${bookHash}/${DOWNLOADS_MARKER}`,
      'Cache',
      JSON.stringify({ pinned: true }),
    );
    try {
      await opened.store.beginDownloadSections(sections);
    } catch (err) {
      await this.#syncDownloadMarker(bookHash, opened.store);
      throw err;
    }
  }

  async completeDownloadSections(sections: number[]): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    await opened.store.completeDownloadSections(sections);
    const bookHash = this.#getBookHash();
    if (!bookHash) return;
    await this.#syncDownloadMarker(bookHash, opened.store);
    // A section packed earlier by listening becomes eligible only now, with
    // no new pack for compaction to push.
    this.#syncPacks(bookHash, opened.store, 'push');
  }

  async cancelDownloadSections(sections: number[]): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    await opened.store.cancelDownloadSections(sections);
    const bookHash = this.#getBookHash();
    if (bookHash) await this.#syncDownloadMarker(bookHash, opened.store);
  }

  async clearDownloads(): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    await opened.store.clearDownloads();
    const bookHash = this.#getBookHash();
    if (bookHash) await this.#syncDownloadMarker(bookHash, opened.store);
  }

  // Immediate compaction for downloads (bypasses the debounced timer), then a
  // push if any packs were created and sync is on.
  async compact(): Promise<void> {
    const opened = await this.#open();
    if (!opened) return;
    const created = await opened.store.compact();
    const bookHash = this.#getBookHash();
    if (created > 0 && bookHash) this.#syncPacks(bookHash, opened.store, 'push');
  }

  async getSectionStatuses(): Promise<
    Map<
      number,
      { total: number; recorded: number; packed: boolean; pinned: boolean; active: boolean }
    >
  > {
    const opened = await this.#open();
    return opened ? opened.store.getSectionStatuses() : new Map();
  }

  async getSectionDurations(section: number, ...voices: string[]): Promise<Map<number, number>> {
    const opened = await this.#open();
    return opened ? opened.store.getSectionDurations(section, ...voices) : new Map();
  }

  async totalCacheBytes(): Promise<number> {
    const opened = await this.#open();
    return opened ? opened.store.totalCacheBytes() : 0;
  }

  async #syncDownloadMarker(bookHash: string, store: SqliteTTSCacheStore): Promise<void> {
    const path = `tts-cache/${bookHash}/${DOWNLOADS_MARKER}`;
    try {
      if (await store.hasDownloads()) {
        await this.#appService.writeFile(path, 'Cache', JSON.stringify({ pinned: true }));
      } else {
        await this.#appService.deleteFile(path, 'Cache');
      }
    } catch {
      // Marker repair is best-effort. SQLite remains authoritative and the
      // next store open will retry before launching the sweep.
    }
  }

  // Compaction is idle work: debounce it behind manifest updates so it never
  // competes with the synthesis burst at section start.
  #scheduleCompact(): void {
    if (this.#compactTimer) clearTimeout(this.#compactTimer);
    this.#compactTimer = setTimeout(() => {
      this.#compactTimer = null;
      void this.#compactNow();
    }, COMPACT_DEBOUNCE_MS);
  }

  async #compactNow(): Promise<void> {
    try {
      const opened = await this.#opening;
      if (!opened) return;
      const created = await opened.store.compact();
      const bookHash = this.#getBookHash();
      if (created > 0 && bookHash) this.#syncPacks(bookHash, opened.store, 'push');
    } catch (err) {
      console.warn('TTS cache compaction failed', err);
    }
  }

  // Push/pull downloaded section packs through every book-data destination
  // (Book Data sync). The sync modules are imported lazily: they must stay
  // out of the TTS module graph (settingsStore -> constants -> EdgeTTSClient
  // would cycle).
  // Rounds for one book run one after another: overlapping rounds would both
  // see a pack missing and upload it twice, through the same Cache file.
  #syncPacks(bookHash: string, store: SqliteTTSCacheStore, direction: 'push' | 'both'): void {
    const round = async () => {
      const [
        { getBookDataDestinations },
        { pullBookData, pushBookData },
        { createTTSBookDataKind },
        { useBookDataStore },
        { useLibraryStore },
        { useSettingsStore },
      ] = await Promise.all([
        import('@/services/sync/bookData/destinationsFor'),
        import('@/services/sync/bookData/engine'),
        import('@/services/sync/bookData/ttsKind'),
        import('@/store/bookDataStore'),
        import('@/store/libraryStore'),
        import('@/store/settingsStore'),
      ]);
      const current = await getBookDataDestinations(this.#appService, bookHash);
      let session = syncSessions.get(bookHash);
      if (direction === 'both' || !session) {
        session = { destinations: new Map(), listings: new Map() };
        syncSessions.set(bookHash, session);
      }
      const { destinations: kept, listings } = session;
      const destinations = current.map((dest) => {
        if (!kept.has(dest.id)) kept.set(dest.id, dest);
        return kept.get(dest.id)!;
      });
      if (!destinations.length) return;
      const packsDir = isTauriAppPlatform()
        ? await this.#appService.resolveFilePath(`tts-cache/${bookHash}/packs`, 'Cache')
        : undefined;
      const kind = createTTSBookDataKind(store, packsDir);
      // What each destination holds, synced in the book's config: an open
      // pulls only when it names a pack this device lacks, or a destination it
      // has never recorded. A book without audio then makes no request. The
      // push never trusts it: it only grows by merging, so it still names
      // packs purged with the book from a destination; a device with audio
      // lists before pushing, which also corrects the record.
      const books = useBookDataStore.getState();
      const recorded = books.getConfig(bookHash)?.ttsPacks;
      const needsPull = async () => {
        if (destinations.some((dest) => !recorded?.[dest.id])) return true;
        for (const dest of destinations) {
          for (const unit of recorded![dest.id]!) {
            if (!(await kind.hasLocal(unit))) return true;
          }
        }
        return false;
      };
      if (direction === 'both' && (await needsPull())) {
        await pullBookData(kind, bookHash, destinations, listings);
      }
      await pushBookData(kind, bookHash, destinations, listings);

      // Record what each listed destination holds; one that declined the
      // book holds nothing. Start from the config as it is now: the reader's
      // pull may have merged a peer's record while this round awaited.
      const latest = books.getConfig(bookHash);
      if (!latest) return;
      const next = { ...latest.ttsPacks };
      for (const dest of destinations) {
        if (!listings.has(dest.id)) continue;
        const files = listings.get(dest.id) ?? new Set<string>();
        const units = new Set<string>();
        for (const file of files) {
          const unit = kind.unitOf(file);
          if (unit && kind.filesOf(unit).every((f) => files.has(f))) units.add(unit);
        }
        // Keep what a peer added after the listing began; the listing only
        // supersedes what this round started with.
        for (const unit of latest.ttsPacks?.[dest.id] ?? []) {
          if (!recorded?.[dest.id]?.includes(unit)) units.add(unit);
        }
        next[dest.id] = [...units];
      }
      if (JSON.stringify(next) !== JSON.stringify(latest.ttsPacks ?? {})) {
        // No updatedAt bump: recording audio must not move reading progress.
        // Saved at once, so a quit before the next page turn keeps it.
        books.setConfig(bookHash, { ttsPacks: next });
        const book = useLibraryStore.getState().getBookByHash(bookHash);
        const config = books.getConfig(bookHash);
        if (book && config) {
          const settings = useSettingsStore.getState().settings;
          await this.#appService.saveBookConfig(book, config, settings);
          pendingPackPublications.add(bookHash);
        }
      }
    };
    const previous = syncRounds.get(bookHash) ?? Promise.resolve();
    const next = previous
      .then(round)
      .then(async () => {
        if (!pendingPackPublications.has(bookHash)) return;
        const [
          { useBookDataStore },
          { useLibraryStore },
          { SyncClient },
          { isSyncCategoryEnabled },
          { getUserID },
        ] = await Promise.all([
          import('@/store/bookDataStore'),
          import('@/store/libraryStore'),
          import('@/libs/sync'),
          import('@/services/sync/syncCategories'),
          import('@/utils/access'),
        ]);
        const book = useLibraryStore.getState().getBookByHash(bookHash);
        const config = useBookDataStore.getState().getConfig(bookHash);
        // Retry saved records even when Book Data has no destinations now.
        // Publish only the pack record, at the oldest timestamp: the server
        // unions it into its row without replacing reading progress. The
        // reader publishes its position separately, with a fresh XPointer.
        if (book && config && isSyncCategoryEnabled('progress') && (await getUserID())) {
          await new SyncClient().pushChanges({
            configs: [
              { bookHash, metaHash: book.metaHash, ttsPacks: config.ttsPacks, updatedAt: 0 },
            ],
          });
          pendingPackPublications.delete(bookHash);
        }
      })
      .catch((err) => {
        console.warn('TTS pack sync failed', err);
      });
    syncRounds.set(bookHash, next);
    void next.then(() => {
      if (syncRounds.get(bookHash) === next) syncRounds.delete(bookHash);
    });
  }

  close(): Promise<void> {
    if (!this.#closing) this.#closing = this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.#compactTimer) {
      clearTimeout(this.#compactTimer);
      this.#compactTimer = null;
    }
    this.#opening = null;
    const bookHash = this.#openedHash;
    if (!bookHash) return;
    const caches = openCaches.get(this.#appService);
    const cached = caches?.get(bookHash);
    if (!cached?.users.delete(this) || cached.users.size) return;
    cached.closing = this.#finishClose(bookHash, cached.opening);
    try {
      await cached.closing;
    } finally {
      if (caches?.get(bookHash) === cached) caches.delete(bookHash);
    }
  }

  async #finishClose(bookHash: string, opening: Promise<OpenCache | null>) {
    const opened = await opening;
    if (!opened) return;
    try {
      // Session end is the natural compaction point: sections finished
      // during this session merge into packs before the database closes.
      const created = await opened.store.compact();
      if (created > 0) this.#syncPacks(bookHash, opened.store, 'push');
      await opened.store.flush();
    } catch (err) {
      console.warn('TTS cache close housekeeping failed', err);
    } finally {
      await opened.db.close();
      await touchTTSCacheMeta(this.#appService, bookHash);
    }
  }
}

// Delete pinned offline audio when a book leaves the local library, including
// deletion paths that run without a live reader/controller (sync and purge).
// Open the existing database directly so cleanup does not trigger normal
// cache-open side effects such as pack sync or a cross-book sweep.
export const clearBookTTSDownloads = async (
  appService: AppService,
  bookHash: string,
): Promise<void> => {
  const dir = `tts-cache/${bookHash}`;
  const dbPath = `${dir}/cache.db`;
  if (!(await appService.databaseExists(dbPath, 'Cache'))) {
    await appService.deleteFile(`${dir}/${DOWNLOADS_MARKER}`, 'Cache').catch(() => {});
    return;
  }

  let packFs: TTSPackFs | undefined;
  if (isTauriAppPlatform()) {
    packFs = createNativePackFs(`${dir}/packs`, bookHash);
  } else {
    packFs = await createOpfsPackFs(`${dir}/packs`);
  }
  const db = await appService.openDatabase('tts-cache', dbPath, 'Cache');
  const budgetBytes = Math.max(1, getTTSCacheConfig().budgetMB * 1024 * 1024);
  const store = new SqliteTTSCacheStore(db, { budgetBytes, packFs });
  try {
    await store.clearDownloads();
    await store.flush();
  } finally {
    await db.close();
  }
  await appService.deleteFile(`${dir}/${DOWNLOADS_MARKER}`, 'Cache').catch(() => {});
};
