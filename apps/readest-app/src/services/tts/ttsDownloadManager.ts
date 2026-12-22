// Sequential per-book download queue for the podcast-style chapter downloads.
// Mirrors transferManager's shape: a singleton that owns queue processing,
// per-item cancellation and localStorage persistence; the store is pure state.
//
// One slot only — synthesis is inherently serial (the Edge client is shared
// with live playback), so items run one after another in priority order.
//
// Processing needs a controller from the reader or the library audio dialog.
// Items for unattached books stay pending and resume the next time the book
// is opened, or when the library reopens it (resumeLibraryDownloads), which
// is also what makes the persisted queue survive restarts.

import type { TTSDownloadItem } from '@/store/ttsDownloadStore';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';
import type { DownloadChapter } from './downloadChapters';
import { SpeechSynthesisFatalError } from './providers/types';
import type { TTSController } from './TTSController';
import type { SectionDownloadProgress } from './TTSDownloader';

const QUEUE_KEY = 'readest_tts_download_queue';
const QUEUE_SCHEMA_VERSION = 1;
// A failed run (offline, server hiccup) runs again on its own, after 10, 20
// and 30 s; each run only synthesizes what is still missing.
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 10_000;

interface PersistedQueueData {
  schemaVersion?: number;
  items: Record<string, TTSDownloadItem>;
}

export interface LibraryBook {
  controller: TTSController;
  speaker: Awaited<ReturnType<TTSController['initDownloads']>>;
  close: () => Promise<void>;
}

// Opens a book for the library to download, or null when it can't now.
type LibraryOpener = (bookHash: string) => (() => Promise<LibraryBook>) | null;

interface ActiveDownload {
  id: string;
  bookHash: string;
  abortController: AbortController;
  controller: TTSController;
  sections: number[];
  pinReady: Promise<void>;
  settled: Promise<void>;
  resolveSettled: () => void;
  finalizing?: Promise<void>;
  cleanup?: Promise<void>;
}

export class TTSDownloadManager {
  #controllers = new Map<string, () => TTSController | null>();
  #libraryBooks = new Map<
    string,
    { ready: Promise<LibraryBook>; users: number; book?: LibraryBook; chapters: Set<string> }
  >();
  #closingBooks = new Map<string, Promise<void>>();
  #purges = new Map<string, Promise<void>>();
  #activeDownloads = new Map<string, ActiveDownload>();
  #unsettledDownloads = new Map<string, Set<ActiveDownload>>();
  // Bumped by restartBook: a run that started reading statuses under an
  // older voice starts over instead of acting on them.
  #voiceGenerations = new Map<string, number>();
  // Items waiting out their retry delay.
  #retryWaits = new Map<string, ReturnType<typeof setTimeout>>();
  // Items that ran out of retries while the app was in the background, where
  // the OS can cut connections off. They run again when it comes back.
  #hiddenWaits = new Set<string>();
  #libraryOpener: LibraryOpener | null = null;
  #unopenable = new Set<string>();
  #isProcessing = false;
  #loaded = false;

  // Bind a book to the session that can download for it. `getController` is
  // re-read per item so a stale closure never outlives the session.
  attachController(bookHash: string, getController: () => TTSController | null): void {
    this.#controllers.set(bookHash, getController);
    this.#ensureLoaded();
    void this.processQueue();
  }

  detachController(bookHash: string): void {
    this.#controllers.delete(bookHash);
  }

  // Nothing else opens a book whose chapters are still queued after a
  // relaunch, or after its reader closed: the library opens them one at a
  // time and closes each when its chapters are done.
  resumeLibraryDownloads(opener: LibraryOpener | null): void {
    this.#libraryOpener = opener;
    this.#unopenable.clear();
    this.#ensureLoaded();
    void this.processQueue();
  }

  #openNextLibraryBook(): void {
    const opener = this.#libraryOpener;
    if (!opener || this.#libraryBooks.size) return;
    const item = Object.values(useTTSDownloadStore.getState().items)
      .filter(
        (item) =>
          item.status === 'pending' &&
          !this.#purges.has(item.bookHash) &&
          !this.#controllers.has(item.bookHash) &&
          !this.#unopenable.has(item.bookHash),
      )
      .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0];
    if (!item) return;
    const { bookHash } = item;
    const open = opener(bookHash);
    if (!open) {
      this.#unopenable.add(bookHash);
      this.#openNextLibraryBook();
      return;
    }
    this.openLibraryBook(bookHash, open).then(
      ({ release }) => release(),
      (error: unknown) => {
        this.#unopenable.add(bookHash);
        const store = useTTSDownloadStore.getState();
        for (const row of store.itemsForBook(bookHash)) {
          if (row.status !== 'pending') continue;
          this.#clearRetryWait(row.id);
          store.setFailed(row.id, error instanceof Error ? error.message : String(error));
        }
        this.persist();
        void this.processQueue();
      },
    );
  }

  // A library dialog can switch books or close before the last chapter
  // finishes. Reopening it reuses the same document and audio database.
  async openLibraryBook(bookHash: string, open: () => Promise<LibraryBook>) {
    if (this.#purges.has(bookHash)) throw new Error('Book is being deleted');
    let entry = this.#libraryBooks.get(bookHash);
    if (!entry) {
      const ready = this.#closingBooks.get(bookHash)?.then(open) ?? open();
      entry = { ready, users: 0, chapters: new Set() };
      this.#libraryBooks.set(bookHash, entry);
    }
    const release = this.retainLibraryBook(bookHash)!;
    try {
      entry.book = await entry.ready;
    } catch (error) {
      if (this.#libraryBooks.get(bookHash) === entry) this.#libraryBooks.delete(bookHash);
      throw error;
    }
    if (this.#libraryBooks.get(bookHash) !== entry) throw new Error('Book is being deleted');
    this.#ensureLoaded();
    void this.processQueue();
    return {
      controller: entry.book.controller,
      speaker: entry.book.speaker,
      release,
    };
  }

  // Clear all can outlive the dialog while it waits for synthesis to stop.
  retainLibraryBook(bookHash: string) {
    const entry = this.#libraryBooks.get(bookHash);
    if (!entry) return;
    entry.users++;
    return () => {
      entry.users--;
      this.#closeIdleBook(bookHash);
    };
  }

  #closeIdleBook(bookHash: string) {
    const entry = this.#libraryBooks.get(bookHash);
    if (!entry?.book || entry.users || this.#unsettledDownloads.has(bookHash)) return;
    if (
      useTTSDownloadStore
        .getState()
        .itemsForBook(bookHash)
        .some((item) => item.status !== 'failed')
    )
      return;
    this.#libraryBooks.delete(bookHash);
    const closing = entry.book
      .close()
      .catch((error) => console.warn('Failed to close audio book', error))
      .finally(() => {
        this.#closingBooks.delete(bookHash);
        void this.processQueue();
      });
    this.#closingBooks.set(bookHash, closing);
  }

  queueChapter(
    bookHash: string,
    chapter: DownloadChapter,
    controller?: TTSController | null,
  ): void {
    this.#ensureLoaded();
    if (!this.#enqueueChapter(bookHash, chapter, 10, controller)) return;
    this.persist();
    void this.processQueue();
  }

  #enqueueChapter(
    bookHash: string,
    chapter: DownloadChapter,
    priority: number,
    controller?: TTSController | null,
  ): boolean {
    if (this.#purges.has(bookHash)) return false;
    const store = useTTSDownloadStore.getState();
    const existing = store.itemForChapter(bookHash, chapter.key);
    if (existing?.status === 'pending' || existing?.status === 'in_progress') return false;
    if (existing?.status === 'failed') {
      // Retry: back to pending, progress starts over.
      store.removeItem(existing.id);
    }
    // A reader can attach mid-batch. Keep the library's speaker for its
    // chapters without taking over chapters queued from the reader.
    const entry = this.#libraryBooks.get(bookHash);
    if (entry?.book && entry.book.controller === controller) entry.chapters.add(chapter.key);
    else entry?.chapters.delete(chapter.key);
    store.enqueue(chapter, bookHash, priority);
    return true;
  }

  // The voice changed: audio is cached per voice, so a running download of
  // the book starts over with the new one. Cancelling the old run withdraws
  // what it still had pending (its jobs are cancelled).
  restartBook(bookHash: string): void {
    this.#ensureLoaded();
    this.#voiceGenerations.set(bookHash, (this.#voiceGenerations.get(bookHash) ?? 0) + 1);
    const store = useTTSDownloadStore.getState();
    for (const active of [...this.#activeDownloads.values()]) {
      if (active.bookHash !== bookHash) continue;
      if (active.controller === this.#libraryBooks.get(bookHash)?.book?.controller) continue;
      active.abortController.abort();
      this.#activeDownloads.delete(active.id);
      void this.#cancelActive(active);
      store.requeue(active.id);
    }
    this.persist();
    void this.processQueue();
  }

  queueAll(bookHash: string, chapters: DownloadChapter[], controller?: TTSController | null): void {
    this.#ensureLoaded();
    // 'Download all' batches run ahead of individually tapped chapters.
    let queued = false;
    for (const chapter of chapters) {
      queued = this.#enqueueChapter(bookHash, chapter, 1, controller) || queued;
    }
    if (!queued) return;
    this.persist();
    void this.processQueue();
  }

  // Cancel an active download or drop a queued row. Aborting does not kill
  // the sentence currently being synthesized (the provider ignores signals);
  // the downloader unwinds at the next sentence boundary.
  cancelItem(id: string): void {
    this.#ensureLoaded();
    const item = useTTSDownloadStore.getState().items[id];
    const active = this.#activeDownloads.get(id);
    active?.abortController.abort();
    // Removing the attempt before the row makes every late callback from that
    // attempt inert, even if the same deterministic row ID is queued again.
    this.#activeDownloads.delete(id);
    if (active) void this.#cancelActive(active);
    this.#clearRetryWait(id);
    useTTSDownloadStore.getState().removeItem(id);
    this.persist();
    if (item) this.#closeIdleBook(item.bookHash);
  }

  // Unlike Cancel all, a purge owns the book until the files are gone.
  // Take over any pending open so its dialog cannot resume the queue or
  // close the file underneath a download that is still winding down.
  purgeBook(bookHash: string, deleteFiles: () => Promise<void>): Promise<void> {
    const pending = this.#purges.get(bookHash);
    if (pending) return pending;
    const entry = this.#libraryBooks.get(bookHash);
    this.#libraryBooks.delete(bookHash);
    const purge = Promise.resolve()
      .then(async () => {
        await this.removeBook(bookHash);
        // An unsuccessful open already cleaned up its own file.
        const book = await entry?.ready.catch(() => undefined);
        await book?.close();
        await deleteFiles();
      })
      .finally(() => this.#purges.delete(bookHash));
    this.#purges.set(bookHash, purge);
    return purge;
  }

  // Empty a book's queue: aborts its active download and drops every row.
  // Used by the "Cancel all" toggle and on book deletion.
  async removeBook(bookHash: string): Promise<void> {
    this.#ensureLoaded();
    const store = useTTSDownloadStore.getState();
    const unsettledAttempts = [...(this.#unsettledDownloads.get(bookHash) ?? [])];
    for (const active of unsettledAttempts) {
      active.abortController.abort();
      if (this.#activeDownloads.get(active.id) === active) {
        this.#activeDownloads.delete(active.id);
      }
      void this.#cancelActive(active);
    }
    for (const item of store.itemsForBook(bookHash)) {
      this.#clearRetryWait(item.id);
      store.removeItem(item.id);
    }
    this.persist();
    // Storage clearing and book deletion must wait for the ignored in-flight
    // synthesis signal to reach a sentence boundary. Otherwise that late
    // sentence can repopulate audio immediately after Clear all removed it.
    await Promise.all(unsettledAttempts.map((active) => active.settled));
    this.#closeIdleBook(bookHash);
    // The last attempt or the dialog may already have started the close.
    await this.#closingBooks.get(bookHash);
  }

  private async processQueue(): Promise<void> {
    if (this.#isProcessing) return;
    this.#isProcessing = true;
    const parkedBooks = new Set<string>();
    try {
      for (;;) {
        const item = this.#nextPendingItem(parkedBooks);
        if (!item) break;
        const started = await this.#execute(item);
        if (!started) parkedBooks.add(item.bookHash);
      }
    } finally {
      this.#isProcessing = false;
    }
    this.#openNextLibraryBook();
  }

  #nextPendingItem(parkedBooks: Set<string>): TTSDownloadItem | undefined {
    const store = useTTSDownloadStore.getState();
    return Object.values(store.items)
      .filter(
        (item) =>
          item.status === 'pending' &&
          !this.#purges.has(item.bookHash) &&
          !this.#retryWaits.has(item.id) &&
          !this.#hiddenWaits.has(item.id) &&
          !parkedBooks.has(item.bookHash) &&
          (this.#controllers.has(item.bookHash) || this.#libraryBooks.get(item.bookHash)?.book),
      )
      .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0];
  }

  async #execute(item: TTSDownloadItem): Promise<boolean> {
    const getController = this.#controllers.get(item.bookHash);
    const entry = this.#libraryBooks.get(item.bookHash);
    const library = entry?.book?.controller;
    const controller = entry?.chapters.has(item.chapterKey)
      ? library
      : (getController?.() ?? library);
    const downloader = controller?.getTTSDownloader();
    if (!controller || !downloader) return false;

    const store = useTTSDownloadStore.getState();
    const current = store.items[item.id];
    if (!current || current.status !== 'pending') return true;
    let active: ActiveDownload | null = null;

    try {
      // Read section statuses fresh so restored rows and stale closures never
      // re-download a section that packed while the item sat in the queue.
      const generation = this.#voiceGenerations.get(item.bookHash) ?? 0;
      const statuses = await controller.getSectionCacheStatuses();
      // The voice changed meanwhile: these statuses (and this downloader)
      // are the old voice's. The item stays pending and runs again.
      if ((this.#voiceGenerations.get(item.bookHash) ?? 0) !== generation) return true;
      // Cancellation can land while SQLite is reading the statuses. The row
      // object is attempt identity until setInProgress replaces it; never
      // start synthesis for a row that disappeared or was requeued meanwhile.
      if (useTTSDownloadStore.getState().items[item.id] !== current) return true;
      const sections = Array.from(
        { length: item.endSection - item.startSection },
        (_, i) => item.startSection + i,
      ).filter((section) => {
        const status = statuses.get(section);
        return !status?.pinned || !status.packed;
      });
      if (sections.length === 0) {
        // Everything already packed while queued: nothing to download.
        if (useTTSDownloadStore.getState().items[item.id]?.status === 'pending') {
          store.removeItem(item.id);
          this.persist();
        }
        return true;
      }

      // The pin starts before synthesis and belongs to this exact execution
      // attempt. Cancellation chains behind it so an immediate same-ID retry
      // cannot be unpinned by the old attempt's late teardown.
      let resolveSettled: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });
      active = {
        id: item.id,
        bookHash: item.bookHash,
        abortController: new AbortController(),
        controller,
        sections,
        pinReady: controller.beginDownloadSections(sections),
        settled,
        resolveSettled,
      };
      const unsettled = this.#unsettledDownloads.get(item.bookHash) ?? new Set();
      unsettled.add(active);
      this.#unsettledDownloads.set(item.bookHash, unsettled);
      this.#activeDownloads.set(item.id, active);
      store.setInProgress(item.id);

      const isCurrent = () => this.#activeDownloads.get(item.id) === active;
      const finish = (error?: string) => {
        if (!isCurrent()) return;
        this.#activeDownloads.delete(item.id);
        if (error) this.#fail(item.id, error, true);
        else store.removeItem(item.id);
        this.persist();
      };

      await active.pinReady;
      if (!isCurrent()) {
        await this.#cancelActive(active);
        return true;
      }

      // Sentence totals are known per section only after it enumerates, so
      // accumulate across sections as progress lands.
      let baseDone = 0;
      let baseTotal = 0;
      let lastTotal = 0;
      let currentSection = -1;
      const onProgress = (progress: SectionDownloadProgress) => {
        if (!isCurrent()) return;
        if (progress.sectionIndex !== currentSection) {
          baseDone += lastTotal;
          baseTotal += lastTotal;
          currentSection = progress.sectionIndex;
        }
        lastTotal = progress.total;
        store.updateProgress(item.id, baseDone + progress.done, baseTotal + progress.total);
      };

      await downloader.download(sections, onProgress, active.abortController.signal);

      if (!isCurrent()) {
        await this.#cancelActive(active);
        return true;
      }

      // A resolved synthesis attempt is not necessarily a successful download:
      // enumeration can be skipped, and offline/permanent misses resolve false.
      // The packed cache is the source of truth for whether the chapter is done.
      const finalStatuses = await controller.getSectionCacheStatuses();
      if (!isCurrent()) {
        await this.#cancelActive(active);
        return true;
      }
      const incomplete = sections.some((section) => !finalStatuses.get(section)?.packed);
      if (incomplete) {
        console.warn(
          `[TTS] download FAIL item=${item.id}` +
            ` incompleteSections=[${sections.filter((s) => !finalStatuses.get(s)?.packed).join(',')}]`,
        );
        await this.#cancelActive(active);
        finish('Download incomplete');
      } else {
        active.finalizing = controller.completeDownloadSections(sections);
        await active.finalizing;
        if (!isCurrent()) {
          await this.#cancelActive(active);
          return true;
        }
        finish();
      }
    } catch (err) {
      if (active) {
        await this.#cancelActive(active);
        if (this.#activeDownloads.get(item.id) !== active) return true;
        this.#activeDownloads.delete(item.id);
        this.#failWith(item.id, err);
        this.persist();
      } else if (useTTSDownloadStore.getState().items[item.id] === current) {
        this.#failWith(item.id, err);
        this.persist();
      }
    } finally {
      if (active) {
        const unsettled = this.#unsettledDownloads.get(active.bookHash);
        unsettled?.delete(active);
        if (unsettled?.size === 0) this.#unsettledDownloads.delete(active.bookHash);
        active.resolveSettled();
      }
      this.#closeIdleBook(item.bookHash);
    }
    return true;
  }

  #failWith(id: string, err: unknown): void {
    // A fatal failure (quota) would only fail again.
    const retryable = !(err instanceof SpeechSynthesisFatalError);
    this.#fail(id, err instanceof Error ? err.message : String(err), retryable);
  }

  #fail(id: string, error: string, retryable: boolean): void {
    const store = useTTSDownloadStore.getState();
    const retries = store.items[id]?.retries ?? 0;
    if (retryable && retries >= MAX_RETRIES && document.visibilityState === 'hidden') {
      store.requeue(id);
      this.#hiddenWaits.add(id);
      return;
    }
    if (!retryable || retries >= MAX_RETRIES) {
      store.setFailed(id, error);
      return;
    }
    store.setRetrying(id);
    const wait = setTimeout(
      () => {
        this.#retryWaits.delete(id);
        void this.processQueue();
      },
      RETRY_DELAY_MS * (retries + 1),
    );
    this.#retryWaits.set(id, wait);
  }

  #clearRetryWait(id: string): void {
    clearTimeout(this.#retryWaits.get(id));
    this.#retryWaits.delete(id);
    this.#hiddenWaits.delete(id);
  }

  #cancelActive(active: ActiveDownload): Promise<void> {
    if (!active.cleanup) {
      const release = () => active.controller.cancelDownloadSections(active.sections);
      // Completion and cancellation each consume exactly one active refcount.
      // Once finalization succeeds, a late cancel must not consume it again;
      // only a failed finalization falls back to the cancellation release.
      const cleanup = active.finalizing
        ? active.finalizing.then(
            () => undefined,
            () => release(),
          )
        : active.pinReady.then(
            () => release(),
            () => undefined,
          );
      active.cleanup = cleanup.catch((err) => {
        console.warn('Failed to release TTS download pins', err);
      });
    }
    return active.cleanup;
  }

  #ensureLoaded(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !this.#hiddenWaits.size) return;
        this.#hiddenWaits.clear();
        void this.processQueue();
      });
    }
    try {
      if (typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(QUEUE_KEY);
      if (!stored) return;
      const data = JSON.parse(stored) as PersistedQueueData;
      useTTSDownloadStore.getState().restoreItems(data.items ?? {});
    } catch (err) {
      console.error('Failed to load TTS download queue', err);
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const data: PersistedQueueData = {
        schemaVersion: QUEUE_SCHEMA_VERSION,
        items: useTTSDownloadStore.getState().items,
      };
      localStorage.setItem(QUEUE_KEY, JSON.stringify(data));
    } catch (err) {
      console.error('Failed to persist TTS download queue', err);
    }
  }
}

export const ttsDownloadManager = new TTSDownloadManager();
